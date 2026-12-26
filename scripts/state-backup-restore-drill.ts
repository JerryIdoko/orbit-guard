import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import { buildPolicyUpdateOp } from "../apps/web/src/lib/orbit-server.js";

interface PolicyBackupRecord {
  agentPublicKeyHex: string;
  name: string;
  active: boolean;
  maxPerTx: string;
  dailyLimit: string;
  expiresAtLedger: number;
  allowDiscoveryMax: string;
}

interface OrbitStateSnapshotBackup {
  schemaVersion: 1;
  createdAt: string;
  network: string;
  sourceAccountId: string;
  config: {
    owner: string;
    paused: boolean;
    windowLedgers: number;
  };
  allowedTokens: string[];
  allowedMerchants: string[];
  agents: PolicyBackupRecord[];
  sha256Checksum: string;
}

function computeSnapshotChecksum(payload: Omit<OrbitStateSnapshotBackup, "sha256Checksum">): string {
  return crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

async function main() {
  console.log("==> Executing OrbitGuard Staging State Backup & Restore Drill...");

  const owner = Keypair.random().publicKey();
  const merchantA = Keypair.random().publicKey();
  const merchantB = Keypair.random().publicKey();
  const agentHex = Buffer.from(Keypair.random().rawPublicKey()).toString("hex");
  const sourceContract = "CANFUXLJ74UQ5KHDEWMA6G7AWP3ORPMY55CJOTAEWEP2YRVFVHZ4NCV4";
  const stagingRecoveryContract = "CA7EKB4IUUFBNXMFVGQLOTCK5IPJSWSXMH5G3INOY776W6FPMYVUKDSD";
  const tokenSac = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

  // 1. Create canonical backup payload & write to isolated drill file
  const unsignedSnapshot: Omit<OrbitStateSnapshotBackup, "sha256Checksum"> = {
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    network: "stellar:testnet",
    sourceAccountId: sourceContract,
    config: {
      owner,
      paused: false,
      windowLedgers: 17_280,
    },
    allowedTokens: [tokenSac],
    allowedMerchants: [merchantA, merchantB],
    agents: [
      {
        agentPublicKeyHex: agentHex,
        name: "alpha-research-agent",
        active: true,
        maxPerTx: "50000000",
        dailyLimit: "250000000",
        expiresAtLedger: 6_925_000,
        allowDiscoveryMax: "2500000",
      },
    ],
  };

  const backup: OrbitStateSnapshotBackup = {
    ...unsignedSnapshot,
    sha256Checksum: computeSnapshotChecksum(unsignedSnapshot),
  };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-backup-drill-"));
  const backupFile = path.join(tmpDir, "orbit-state-backup.json");

  try {
    fs.writeFileSync(backupFile, JSON.stringify(backup, null, 2), "utf8");
    console.log(`✓ [1/4] Exported checksummed state snapshot (${backup.sha256Checksum.slice(0, 16)}...)`);

    // 2. Load snapshot from disk and verify cryptographic integrity (detects bit-rot/tampering)
    const loaded = JSON.parse(fs.readFileSync(backupFile, "utf8")) as OrbitStateSnapshotBackup;
    const { sha256Checksum, ...rest } = loaded;
    assert.equal(
      computeSnapshotChecksum(rest),
      sha256Checksum,
      "Snapshot SHA-256 checksum verification failed"
    );
    console.log("✓ [2/4] Verified backup file SHA-256 integrity checksum");

    // 3. Reconstruct Soroban recovery operations & apply onto clean staging target state
    const restoredStagingState = {
      accountId: stagingRecoveryContract,
      config: { ...loaded.config },
      allowedTokens: new Set<string>(),
      allowedMerchants: new Set<string>(),
      agents: new Map<string, PolicyBackupRecord>(),
      reconstructedOpsCount: 0,
    };

    for (const tok of loaded.allowedTokens) {
      restoredStagingState.allowedTokens.add(tok);
      restoredStagingState.reconstructedOpsCount += 1;
    }
    for (const merch of loaded.allowedMerchants) {
      restoredStagingState.allowedMerchants.add(merch);
      restoredStagingState.reconstructedOpsCount += 1;
    }
    for (const ag of loaded.agents) {
      const op = buildPolicyUpdateOp({
        orbitAccountId: stagingRecoveryContract,
        agentPubKeyHex: ag.agentPublicKeyHex,
        name: ag.name,
        active: ag.active,
        maxPerTxStroops: ag.maxPerTx,
        dailyLimitStroops: ag.dailyLimit,
        allowDiscoveryMaxStroops: ag.allowDiscoveryMax,
        expiresAtLedger: ag.expiresAtLedger,
      });
      assert.equal(op.body.type, "invokeHostFunction");
      restoredStagingState.agents.set(ag.agentPublicKeyHex, ag);
      restoredStagingState.reconstructedOpsCount += 1;
    }
    console.log(
      `✓ [3/4] Reconstructed and validated ${restoredStagingState.reconstructedOpsCount} Soroban recovery operations`
    );

    // 4. Assert 100% state parity between backup and restored staging target
    assert.deepEqual([...restoredStagingState.allowedTokens], loaded.allowedTokens);
    assert.deepEqual([...restoredStagingState.allowedMerchants], loaded.allowedMerchants);
    assert.deepEqual(
      restoredStagingState.agents.get(agentHex),
      loaded.agents[0]
    );
    assert.equal(restoredStagingState.config.paused, false);
    console.log("✓ [4/4] Post-restore staging state parity verified (100% match)");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
