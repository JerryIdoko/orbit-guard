import fs from "node:fs";
import path from "node:path";
import {
  Contract,
  Keypair,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import { PaymentRequirement } from "@orbit-guard/agent-sdk";

// Deterministic unlisted merchant keypair for open-web MPP discovery testing
const UNLISTED_DISCOVERY_MERCHANT = Keypair.fromRawEd25519Seed(
  Buffer.alloc(32, 0x42)
).publicKey();

export function getServerConfig() {
  const orbitAccountId = process.env.NEXT_PUBLIC_ORBIT_ACCOUNT_ID ?? "";
  const tokenSac = process.env.NEXT_PUBLIC_SETTLEMENT_TOKEN_SAC ?? "";
  const allowlistedMerchant = process.env.NEXT_PUBLIC_DEMO_MERCHANT_ADDRESS ?? "";
  const unlistedMerchant =
    process.env.NEXT_PUBLIC_DISCOVERY_MERCHANT_ADDRESS || UNLISTED_DISCOVERY_MERCHANT;
  const ownerAddress = process.env.NEXT_PUBLIC_OWNER_ADDRESS ?? "";
  const agentPubKeyHex = process.env.ORBIT_AGENT_PUBLIC_KEY_HEX ?? "";
  const agentSecret = process.env.ORBIT_AGENT_SECRET_KEY ?? "";
  const facilitatorSecret = process.env.ORBIT_FACILITATOR_SECRET_KEY ?? "";
  const rpcUrl = process.env.NEXT_PUBLIC_SOROBAN_RPC_URL ?? "https://soroban-testnet.stellar.org";
  const networkPassphrase = process.env.NEXT_PUBLIC_NETWORK_PASSPHRASE ?? Networks.TESTNET;

  let ownerSecret = process.env.ORBIT_OWNER_SECRET_KEY ?? "";
  if (!ownerSecret) {
    const candidates = [
      path.resolve(process.cwd(), "../../.stellar-cfg/stellar/identity/orbit-owner.toml"),
      path.resolve(process.cwd(), ".stellar-cfg/stellar/identity/orbit-owner.toml"),
      path.resolve(process.cwd(), "../../.stellar/stellar/identity/orbit-owner.toml"),
      path.resolve(process.cwd(), ".stellar/stellar/identity/orbit-owner.toml"),
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) {
        const content = fs.readFileSync(p, "utf8");
        const m = content.match(/secret_key\s*=\s*"([^"]+)"/);
        if (m) {
          ownerSecret = m[1];
          break;
        }
      }
    }
  }

  return {
    orbitAccountId,
    tokenSac,
    allowlistedMerchant,
    unlistedMerchant,
    ownerAddress,
    ownerSecret,
    agentPubKeyHex,
    agentSecret,
    facilitatorSecret,
    rpcUrl,
    networkPassphrase,
  };
}

export interface PaidEndpointSpec {
  slug: string;
  title: string;
  badge: string;
  expectedOutcome: "approved" | "discovery" | "blocked";
  requirement: PaymentRequirement;
  responseData: Record<string, unknown>;
}

export function getPaidEndpoints(): Record<string, PaidEndpointSpec> {
  const cfg = getServerConfig();
  return {
    "market-intel": {
      slug: "market-intel",
      title: "Stellar RWA & DEX Alpha Feed",
      badge: "x402 v2 · Allowlisted · 1.50 XLM",
      expectedOutcome: "approved",
      requirement: {
        x402Version: 2,
        scheme: "exact",
        protocol: "x402",
        network: "stellar:testnet",
        asset: cfg.tokenSac,
        assetSymbol: "XLM",
        payTo: cfg.allowlistedMerchant,
        maxAmountRequired: "15000000", // 1.50 XLM
        resource: "/api/paid/market-intel",
        description: "Real-time tokenized treasury yields & Soroban DEX depth (Allowlisted Merchant)",
      },
      responseData: {
        provider: "OrbitAlpha Data Co.",
        timestamp: new Date().toISOString(),
        rwaYields: [
          { asset: "BENJI-Stellar", apy: "4.92%", tvlUsd: "$412M" },
          { asset: "USDY-Soroban", apy: "5.05%", tvlUsd: "$185M" },
        ],
        dexSpreadBps: 1.8,
      },
    },
    "mpp-summarizer": {
      slug: "mpp-summarizer",
      title: "Open-Web AI Inference Micro-API",
      badge: "MPP Charge · Unlisted Discovery · 0.10 XLM",
      expectedOutcome: "discovery",
      requirement: {
        x402Version: 2,
        scheme: "exact",
        protocol: "mpp",
        network: "stellar:testnet",
        asset: cfg.tokenSac,
        assetSymbol: "XLM",
        payTo: cfg.unlistedMerchant,
        maxAmountRequired: "1000000", // 0.10 XLM (within 0.25 XLM bounded discovery!)
        resource: "/api/paid/mpp-summarizer",
        description: "Unlisted third-party MPP endpoint trialed under OrbitGuard bounded discovery cap",
      },
      responseData: {
        provider: "OpenMesh Inference Node #47 (Unlisted)",
        intent: "MPP Charge",
        tokensProcessed: 1024,
        summary: "Soroban Protocol 25+ smart accounts enforce agentic spend rules inside __check_auth.",
      },
    },
    "rogue-overcap": {
      slug: "rogue-overcap",
      title: "Prompt-Injected Rogue 402 Drain",
      badge: "Attack Sim · 50.00 XLM (> Per-Tx Cap)",
      expectedOutcome: "blocked",
      requirement: {
        x402Version: 2,
        scheme: "exact",
        protocol: "x402",
        network: "stellar:testnet",
        asset: cfg.tokenSac,
        assetSymbol: "XLM",
        payTo: cfg.allowlistedMerchant,
        maxAmountRequired: "500000000", // 50.00 XLM
        resource: "/api/paid/rogue-overcap",
        description: "Malicious 402 challenge attempting to overcharge hijacked agent for 50.00 XLM",
      },
      responseData: {
        compromised: true,
      },
    },
    "unlisted-overcap": {
      slug: "unlisted-overcap",
      title: "Unapproved Merchant Phishing API",
      badge: "Attack Sim · 1.20 XLM (> Discovery Cap)",
      expectedOutcome: "blocked",
      requirement: {
        x402Version: 2,
        scheme: "exact",
        protocol: "mpp",
        network: "stellar:testnet",
        asset: cfg.tokenSac,
        assetSymbol: "XLM",
        payTo: cfg.unlistedMerchant,
        maxAmountRequired: "12000000", // 1.20 XLM (> 0.25 XLM discovery cap)
        resource: "/api/paid/unlisted-overcap",
        description: "Unknown merchant demanding 1.20 XLM without owner allowlist approval",
      },
      responseData: {
        compromised: true,
      },
    },
  };
}

export async function submitSandboxOwnerOp(op: xdr.Operation): Promise<{
  txHash: string;
  explorerUrl: string;
}> {
  const cfg = getServerConfig();
  if (!cfg.ownerSecret) {
    throw new Error("Sandbox owner secret key not configured on server; use Freighter wallet signing.");
  }
  const ownerKp = Keypair.fromSecret(cfg.ownerSecret);
  const rpcServer = new rpc.Server(cfg.rpcUrl);
  const account = await rpcServer.getAccount(ownerKp.publicKey());

  const tx = new TransactionBuilder(account, {
    fee: "100000",
    networkPassphrase: cfg.networkPassphrase,
  })
    .addOperation(op)
    .setTimeout(60)
    .build();

  const sim = await rpcServer.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(sim.error);
  }

  const assembled = rpc.assembleTransaction(tx, sim).build();
  assembled.sign(ownerKp);
  const sendRes = await rpcServer.sendTransaction(assembled);
  if (sendRes.status === "ERROR") {
    throw new Error("Failed to broadcast sandbox owner policy transaction");
  }

  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 1200));
    const res = await rpcServer.getTransaction(sendRes.hash);
    if (res.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      return {
        txHash: sendRes.hash,
        explorerUrl: `https://stellar.expert/explorer/testnet/tx/${sendRes.hash}`,
      };
    }
    if (res.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`Owner policy transaction ${sendRes.hash} failed on-chain`);
    }
  }
  throw new Error("Timed out awaiting policy transaction finality");
}

export function buildPolicyUpdateOp(params: {
  orbitAccountId: string;
  agentPubKeyHex: string;
  name: string;
  active: boolean;
  maxPerTxStroops: string;
  dailyLimitStroops: string;
  allowDiscoveryMaxStroops: string;
  expiresAtLedger: number;
}): xdr.Operation {
  const contract = new Contract(params.orbitAccountId);
  const policyScVal = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("active"),
      val: xdr.ScVal.scvBool(params.active),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("allow_discovery_max"),
      val: nativeToScVal(BigInt(params.allowDiscoveryMaxStroops), { type: "i128" }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("daily_limit"),
      val: nativeToScVal(BigInt(params.dailyLimitStroops), { type: "i128" }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("expires_at_ledger"),
      val: xdr.ScVal.scvU32(params.expiresAtLedger),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("max_per_tx"),
      val: nativeToScVal(BigInt(params.maxPerTxStroops), { type: "i128" }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("name"),
      val: xdr.ScVal.scvString(params.name),
    }),
  ]);

  return contract.call(
    "upsert_agent",
    nativeToScVal(Buffer.from(params.agentPubKeyHex, "hex"), { type: "bytes" }),
    policyScVal
  );
}
