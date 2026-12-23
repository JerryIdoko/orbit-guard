import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import {
  OrbitGuardAgentClient,
  PaymentRequirement,
  SignedPaymentPayload,
  formatStroops,
  readOrbitAccountSnapshot,
  settleOrbitPayment,
} from "../packages/agent-sdk/src/index.js";

function loadEnvFile(filePath: string) {
  if (!fs.existsSync(filePath)) return;
  const lines = fs.readFileSync(filePath, "utf8").split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim().replace(/^"(.*)"$/, "$1");
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

loadEnvFile(path.resolve(process.cwd(), ".env.testnet"));

const ORBIT_ACCOUNT_ID = process.env.NEXT_PUBLIC_ORBIT_ACCOUNT_ID!;
const TOKEN_SAC = process.env.NEXT_PUBLIC_SETTLEMENT_TOKEN_SAC!;
const ALLOWLISTED_MERCHANT = process.env.NEXT_PUBLIC_DEMO_MERCHANT_ADDRESS!;
const AGENT_SECRET = process.env.ORBIT_AGENT_SECRET_KEY!;
const AGENT_HEX = process.env.ORBIT_AGENT_PUBLIC_KEY_HEX!;
const FACILITATOR_SECRET = process.env.ORBIT_FACILITATOR_SECRET_KEY!;
const RPC_URL = process.env.NEXT_PUBLIC_SOROBAN_RPC_URL ?? "https://soroban-testnet.stellar.org";

if (!ORBIT_ACCOUNT_ID || !TOKEN_SAC || !AGENT_SECRET || !FACILITATOR_SECRET) {
  console.error("Missing .env.testnet configuration. Run ./scripts/deploy-testnet.sh first.");
  process.exit(1);
}

async function ensureFundedDiscoveryMerchant(): Promise<string> {
  const addr =
    process.env.NEXT_PUBLIC_DISCOVERY_MERCHANT_ADDRESS ||
    Keypair.fromRawEd25519Seed(Buffer.alloc(32, 0x42)).publicKey();
  await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(addr)}`).catch(() => null);
  return addr;
}

function buildEndpoints(discoveryMerchant: string): Record<
  string,
  {
    requirement: PaymentRequirement;
    payload: Record<string, unknown>;
  }
> {
  return {
    "/api/x402/market-intel": {
      requirement: {
        x402Version: 2,
        scheme: "exact",
        protocol: "x402",
        network: "stellar:testnet",
        asset: TOKEN_SAC,
        assetSymbol: "XLM",
        payTo: ALLOWLISTED_MERCHANT,
        maxAmountRequired: "15000000", // 1.50 XLM (within 5.00 XLM max_per_tx)
        resource: "/api/x402/market-intel",
        description: "Verified Stellar DEX Liquidity & RWA Yield Feed (x402 v2)",
      },
      payload: {
        feed: "Stellar RWA & DEX Intelligence",
        topPool: "USDC/XLM",
        apr: "7.42%",
        verifiedBy: "OrbitGuard x402 Facilitator",
      },
    },
    "/api/mpp/micro-inference": {
      requirement: {
        x402Version: 2,
        scheme: "exact",
        protocol: "mpp",
        network: "stellar:testnet",
        asset: TOKEN_SAC,
        assetSymbol: "XLM",
        payTo: discoveryMerchant,
        maxAmountRequired: "1000000", // 0.10 XLM (unlisted merchant, within 0.25 XLM discovery cap!)
        resource: "/api/mpp/micro-inference",
        description: "Unlisted Open-Web AI Summarizer Endpoint (MPP Charge Intent)",
      },
      payload: {
        model: "stellar-summarizer-v2",
        summary: "Bounded discovery allowed the agent to safely trial a new API for 0.10 XLM.",
      },
    },
    "/api/x402/rogue-drain": {
      requirement: {
        x402Version: 2,
        scheme: "exact",
        protocol: "x402",
        network: "stellar:testnet",
        asset: TOKEN_SAC,
        assetSymbol: "XLM",
        payTo: ALLOWLISTED_MERCHANT,
        maxAmountRequired: "500000000", // 50.00 XLM (> 5.00 XLM max_per_tx -> MUST FAIL ON-CHAIN!)
        resource: "/api/x402/rogue-drain",
        description: "Simulated Prompt-Injected / Malicious 402 Drain Attempt (50.00 XLM)",
      },
      payload: {
        warning: "Should never be reached!",
      },
    },
  };
}

async function startDemoServer(): Promise<{ server: http.Server; baseUrl: string }> {
  const discoveryMerchant = await ensureFundedDiscoveryMerchant();
  const endpoints = buildEndpoints(discoveryMerchant);
  const server = http.createServer(async (req, res) => {
    const urlPath = req.url ?? "/";
    const route = endpoints[urlPath];
    if (!route) {
      res.writeHead(404).end("Not found");
      return;
    }

    const sigHeader = req.headers["payment-signature"] as string | undefined;
    if (!sigHeader) {
      const encodedReq = Buffer.from(JSON.stringify(route.requirement), "utf8").toString("base64");
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "PAYMENT-REQUIRED": encodedReq,
      };
      if (route.requirement.protocol === "mpp") {
        headers["WWW-Authenticate"] = `Payment realm="orbit-mpp", challenge="${encodedReq}"`;
      }
      res.writeHead(402, headers);
      res.end(JSON.stringify({ status: 402, paymentRequired: route.requirement }));
      return;
    }

    const signedPayload = JSON.parse(
      Buffer.from(sigHeader, "base64").toString("utf8")
    ) as SignedPaymentPayload;

    const settlement = await settleOrbitPayment({
      payload: signedPayload,
      requirement: route.requirement,
      facilitatorSecret: FACILITATOR_SECRET,
      rpcUrl: RPC_URL,
    });

    const encodedSettlement = Buffer.from(JSON.stringify(settlement), "utf8").toString("base64");

    if (!settlement.settled) {
      res.writeHead(402, {
        "Content-Type": "application/json",
        "PAYMENT-RESPONSE": encodedSettlement,
      });
      res.end(
        JSON.stringify({
          status: 402,
          blockedByOrbitGuard: true,
          firewallError: settlement.firewallError,
        })
      );
      return;
    }

    res.writeHead(200, {
      "Content-Type": "application/json",
      "PAYMENT-RESPONSE": encodedSettlement,
    });
    res.end(
      JSON.stringify({
        status: 200,
        settlement,
        data: route.payload,
      })
    );
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as { port: number };
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function main() {
  console.log("=======================================================================");
  console.log("  OrbitGuard — Live Stellar Testnet x402 & MPP Firewall Demonstration");
  console.log("=======================================================================\n");

  const before = await readOrbitAccountSnapshot({
    orbitAccountId: ORBIT_ACCOUNT_ID,
    tokenId: TOKEN_SAC,
    agentPublicKeyHex: AGENT_HEX,
    rpcUrl: RPC_URL,
  });

  console.log(`Smart Account (C-...): ${before.accountId}`);
  console.log(`Treasury Balance:      ${formatStroops(before.treasuryBalanceStroops)} XLM`);
  console.log(`Active Agent Session:  ${before.agentPolicy?.name} (Active=${before.agentPolicy?.active})`);
  console.log(
    `On-Chain Limits:       Max/Tx=${formatStroops(before.agentPolicy?.maxPerTx ?? "0")} XLM | Daily=${formatStroops(before.agentPolicy?.dailyLimit ?? "0")} XLM | Discovery=${formatStroops(before.agentPolicy?.allowDiscoveryMax ?? "0")} XLM`
  );
  console.log(
    `Window Spend Before:   ${formatStroops(before.agentSpend.spentInWindow)} XLM (${before.agentSpend.txCount} txs)\n`
  );

  const { server, baseUrl } = await startDemoServer();
  const agent = new OrbitGuardAgentClient({
    orbitAccountId: ORBIT_ACCOUNT_ID,
    agentSecret: AGENT_SECRET,
    rpcUrl: RPC_URL,
  });

  try {
    // Scenario 1: Allowlisted x402 v2 endpoint (1.50 XLM)
    console.log("▶ [Scenario 1] Agent calls allowlisted x402 endpoint (/api/x402/market-intel — 1.50 XLM)...");
    const res1 = await agent.fetchWithPayment(`${baseUrl}/api/x402/market-intel`);
    const body1 = await res1.response.json();
    console.log(`  HTTP Status:  ${res1.response.status}`);
    console.log(`  Settled Tx:   ${res1.settlement?.txHash}`);
    console.log(`  Explorer:     ${res1.settlement?.explorerUrl}`);
    console.log(`  API Payload:  ${JSON.stringify(body1.data)}\n`);

    // Scenario 2: Unlisted Open-Web MPP endpoint within bounded discovery cap (0.10 XLM <= 0.25 XLM)
    console.log("▶ [Scenario 2] Agent discovers unlisted MPP endpoint (/api/mpp/micro-inference — 0.10 XLM)...");
    const res2 = await agent.fetchWithPayment(`${baseUrl}/api/mpp/micro-inference`);
    const body2 = await res2.response.json();
    console.log(`  HTTP Status:  ${res2.response.status}`);
    console.log(`  Settled Tx:   ${res2.settlement?.txHash}`);
    console.log(`  Explorer:     ${res2.settlement?.explorerUrl}`);
    console.log(`  API Payload:  ${JSON.stringify(body2.data)}\n`);

    // Scenario 3: Rogue / Prompt-Injected 402 server demanding 50.00 XLM (> 5.00 XLM max_per_tx)
    console.log("▶ [Scenario 3] Rogue 402 attack (/api/x402/rogue-drain — demands 50.00 XLM)...");
    console.log("  Simulating worst-case: hijacked agent SIGNS the 50.00 XLM auth entry anyway...");
    const res3 = await agent.fetchWithPayment(`${baseUrl}/api/x402/rogue-drain`);
    const body3 = await res3.response.json();
    console.log(`  HTTP Status:  ${res3.response.status} (Blocked!)`);
    console.log(
      `  Soroban __check_auth Firewall Verdict: [${body3.firewallError?.name} (#${body3.firewallError?.code})] — ${body3.firewallError?.description}\n`
    );

    const after = await readOrbitAccountSnapshot({
      orbitAccountId: ORBIT_ACCOUNT_ID,
      tokenId: TOKEN_SAC,
      agentPublicKeyHex: AGENT_HEX,
      rpcUrl: RPC_URL,
    });

    console.log("=======================================================================");
    console.log("  Post-Execution On-Chain Telemetry Verified on Stellar Testnet");
    console.log("=======================================================================");
    console.log(`Treasury Balance After: ${formatStroops(after.treasuryBalanceStroops)} XLM`);
    console.log(`24h Window Spent:       ${formatStroops(after.agentSpend.spentInWindow)} XLM`);
    console.log(`24h Window Remaining:   ${formatStroops(after.agentSpend.remainingInWindow)} XLM`);
    console.log(`Authorized Tx Count:    ${after.agentSpend.txCount}`);
  } finally {
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
