#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import {
  OrbitGuardAgentClient,
  PaymentRequirement,
  formatStroops,
  readOrbitAccountSnapshot,
} from "@orbit-guard/agent-sdk";
import {
  DEFAULT_MAX_INPUT_TOKENS,
  DEFAULT_MAX_OUTPUT_TOKENS,
  checkInputTokenLimit,
  delimitUntrustedExternalData,
  executeWithFallbackAndRetry,
  redactSecrets,
  validateExternalPaidUrl,
} from "./guardrails.js";
import {
  exaDiscoverPaidApis,
  exaVerifyMerchantDomain,
} from "./exa-discovery.js";

function loadFallbackEnv() {
  const candidates = [
    path.resolve(process.cwd(), ".env.testnet"),
    path.resolve(process.cwd(), "../../.env.testnet"),
  ];
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const idx = trimmed.indexOf("=");
      if (idx === -1) continue;
      const key = trimmed.slice(0, idx).trim();
      const val = trimmed.slice(idx + 1).trim().replace(/^"(.*)"$/, "$1");
      if (!process.env[key]) process.env[key] = val;
    }
  }
}

loadFallbackEnv();

function getEnvConfig() {
  const orbitAccountId =
    process.env.ORBIT_ACCOUNT_ID ?? process.env.NEXT_PUBLIC_ORBIT_ACCOUNT_ID ?? "";
  const tokenSac =
    process.env.ORBIT_TOKEN_SAC ?? process.env.NEXT_PUBLIC_SETTLEMENT_TOKEN_SAC ?? "";
  const agentSecret = process.env.ORBIT_AGENT_SECRET_KEY ?? "";
  const rpcUrl =
    process.env.SOROBAN_RPC_URL ??
    process.env.NEXT_PUBLIC_SOROBAN_RPC_URL ??
    "https://soroban-testnet.stellar.org";
  const fallbackRpcUrl =
    process.env.SOROBAN_FALLBACK_RPC_URL ?? "https://rpc-testnet.stellar.org";

  if (!orbitAccountId || !agentSecret) {
    throw new Error(
      "Missing ORBIT_ACCOUNT_ID (or NEXT_PUBLIC_ORBIT_ACCOUNT_ID) and ORBIT_AGENT_SECRET_KEY environment variables."
    );
  }
  return { orbitAccountId, tokenSac, agentSecret, rpcUrl, fallbackRpcUrl };
}

const TOOLS = [
  {
    name: "orbit_get_budget_status",
    description:
      "Read live on-chain OrbitGuard Smart Account treasury balance, rolling 24h spend quota, per-transaction cap, open-web discovery cap, and allowlisted x402/MPP merchants on Stellar.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "orbit_preflight_payment",
    description:
      "Simulate OrbitAccount.check_spend_preflight via Soroban RPC to check whether a proposed x402 or MPP payment will pass on-chain __check_auth policy rules before signing.",
    inputSchema: {
      type: "object",
      properties: {
        payTo: {
          type: "string",
          description: "Recipient Stellar merchant address (G-... or C-...)",
        },
        amountTokens: {
          type: "string",
          description: "Human-readable token amount (7 decimals, e.g. '1.50')",
        },
        assetContractId: {
          type: "string",
          description: "Optional SEP-41 token SAC contract address; defaults to configured settlement token.",
        },
      },
      required: ["payTo", "amountTokens"],
      additionalProperties: false,
    },
  },
  {
    name: "orbit_fetch_paid_resource",
    description:
      "Fetch an HTTP 402 (x402 v2 or MPP Charge) paid API URL using the agent's scoped Ed25519 session key while enforcing OrbitGuard Smart Account on-chain spend guardrails.",
    inputSchema: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "Target HTTP/HTTPS URL protected by x402 or MPP 402 Payment Required",
        },
        method: {
          type: "string",
          enum: ["GET", "POST"],
          description: "HTTP method (defaults to GET)",
        },
        bodyJson: {
          type: "string",
          description: "Optional JSON string request body for POST requests",
        },
      },
      required: ["url"],
      additionalProperties: false,
    },
  },
  {
    name: "orbit_discover_paid_apis",
    description:
      "Discover x402 and MPP machine-payable APIs, merchant endpoints, and technical documentation on the open web using Exa Search (OrbitGuard's default web search provider), with SSRF filtering and untrusted-content prompt-injection sandboxing.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Natural-language search query for an API capability, dataset, or x402/MPP service",
        },
        numResults: {
          type: "number",
          description: "Number of results to return (1-10, defaults to 5)",
        },
        protocolFocus: {
          type: "string",
          enum: ["x402-mpp", "general"],
          description: "Bias discovery query toward HTTP 402 (x402/MPP) APIs or run a general Exa web search (defaults to 'x402-mpp')",
        },
        includeDomains: {
          type: "array",
          items: { type: "string" },
          description: "Optional domain allowlist to scope Exa search results",
        },
        excludeDomains: {
          type: "array",
          items: { type: "string" },
          description: "Optional domain blocklist to exclude from Exa search results",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "orbit_verify_merchant_domain",
    description:
      "Screen an un-allowlisted x402 or MPP merchant URL via Exa Contents & Search for TLS hygiene, documentation footprint, and phishing/drainer signals before spending OrbitGuard's Bounded Open-Web Discovery (allow_discovery_max) budget.",
    inputSchema: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "Target HTTPS merchant endpoint URL to verify before signing a 402 payment",
        },
      },
      required: ["url"],
      additionalProperties: false,
    },
  },
];

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

function sendJsonRpc(msg: Record<string, unknown>) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function handleToolCall(name: string, args: Record<string, unknown>) {
  if (name === "orbit_discover_paid_apis") {
    return exaDiscoverPaidApis({
      query: String(args.query ?? ""),
      numResults: typeof args.numResults === "number" ? args.numResults : undefined,
      protocolFocus:
        args.protocolFocus === "general" ? "general" : "x402-mpp",
      includeDomains: Array.isArray(args.includeDomains)
        ? args.includeDomains.map(String)
        : undefined,
      excludeDomains: Array.isArray(args.excludeDomains)
        ? args.excludeDomains.map(String)
        : undefined,
    });
  }

  if (name === "orbit_verify_merchant_domain") {
    return exaVerifyMerchantDomain({
      url: String(args.url ?? ""),
    });
  }

  const cfg = getEnvConfig();
  const client = new OrbitGuardAgentClient({
    orbitAccountId: cfg.orbitAccountId,
    agentSecret: cfg.agentSecret,
    rpcUrl: cfg.rpcUrl,
  });

  if (name === "orbit_get_budget_status") {
    const { value: snap, usedFallback } = await executeWithFallbackAndRetry({
      primary: () =>
        readOrbitAccountSnapshot({
          orbitAccountId: cfg.orbitAccountId,
          tokenId: cfg.tokenSac,
          agentPublicKeyHex: client.agentPublicKeyHex,
          rpcUrl: cfg.rpcUrl,
        }),
      fallback: () =>
        readOrbitAccountSnapshot({
          orbitAccountId: cfg.orbitAccountId,
          tokenId: cfg.tokenSac,
          agentPublicKeyHex: client.agentPublicKeyHex,
          rpcUrl: cfg.fallbackRpcUrl,
        }),
      timeoutMs: 12_000,
      maxRetries: 2,
    });
    return {
      smartAccount: snap.accountId,
      settlementTokenSac: snap.tokenId,
      rpcFailoverUsed: usedFallback,
      paused: snap.config.paused,
      treasuryBalance: `${formatStroops(snap.treasuryBalanceStroops)} XLM`,
      policy: snap.agentPolicy
        ? {
            name: snap.agentPolicy.name,
            active: snap.agentPolicy.active,
            maxPerTx: `${formatStroops(snap.agentPolicy.maxPerTx)} XLM`,
            dailyLimit: `${formatStroops(snap.agentPolicy.dailyLimit)} XLM`,
            boundedDiscoveryMax: `${formatStroops(snap.agentPolicy.allowDiscoveryMax)} XLM`,
            expiresAtLedger: snap.agentPolicy.expiresAtLedger,
          }
        : null,
      rollingWindowSpend: {
        spent: `${formatStroops(snap.agentSpend.spentInWindow)} XLM`,
        remaining: `${formatStroops(snap.agentSpend.remainingInWindow)} XLM`,
        authorizedTxCount: snap.agentSpend.txCount,
      },
      allowedMerchants: snap.allowedMerchants,
    };
  }

  if (name === "orbit_preflight_payment") {
    const payTo = String(args.payTo ?? "");
    const amountNum = Number(args.amountTokens ?? "0");
    const asset = String(args.assetContractId ?? cfg.tokenSac);
    const stroops = Math.round(amountNum * 1e7).toString();

    const req: PaymentRequirement = {
      x402Version: 2,
      scheme: "exact",
      protocol: "x402",
      network: "stellar:testnet",
      asset,
      payTo,
      maxAmountRequired: stroops,
      resource: "mcp://preflight",
      description: "MCP preflight check",
    };

    const verdict = await client.preflightCheck(req);
    return {
      payTo,
      requestedAmount: `${amountNum.toFixed(2)} XLM`,
      ...verdict,
    };
  }

  if (name === "orbit_fetch_paid_resource") {
    const url = String(args.url ?? "");
    const method = String(args.method ?? "GET");
    const bodyJson = args.bodyJson ? String(args.bodyJson) : undefined;

    const urlCheck = validateExternalPaidUrl(url, { allowLocalhostForDev: true });
    if (!urlCheck.valid) {
      throw new Error(`Rejected URL: ${urlCheck.reason}`);
    }

    const inputCheck = checkInputTokenLimit(
      `${url}\n${bodyJson ?? ""}`,
      DEFAULT_MAX_INPUT_TOKENS
    );
    if (!inputCheck.ok) {
      throw new Error(inputCheck.message);
    }

    const { value: result, attempts } = await executeWithFallbackAndRetry({
      primary: (signal) =>
        client.fetchWithPayment(url, {
          method,
          headers: bodyJson ? { "Content-Type": "application/json" } : undefined,
          body: bodyJson,
          signal,
        }),
      timeoutMs: 25_000,
      maxRetries: 1,
    });

    const text = await result.response.text();
    const sandboxed = delimitUntrustedExternalData(text, DEFAULT_MAX_OUTPUT_TOKENS);

    return {
      httpStatus: result.response.status,
      settled: result.settlement?.settled ?? false,
      txHash: result.settlement?.txHash,
      explorerUrl: result.settlement?.explorerUrl,
      firewallError: result.settlement?.firewallError,
      attempts,
      contextGuard: {
        estimatedTokens: sandboxed.estimatedTokens,
        originalTokens: sandboxed.originalTokens,
        truncated: sandboxed.truncated,
        maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
      },
      untrustedPayload: sandboxed.delimited,
    };
  }

  throw new Error(`Unknown tool: ${name}`);
}

async function handleRequest(req: JsonRpcRequest) {
  if (req.method === "notifications/initialized") {
    return;
  }

  if (req.method === "initialize") {
    sendJsonRpc({
      jsonrpc: "2.0",
      id: req.id ?? null,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: {
          tools: {},
        },
        serverInfo: {
          name: "orbit-guard-mcp",
          version: "0.1.0",
        },
      },
    });
    return;
  }

  if (req.method === "ping") {
    sendJsonRpc({ jsonrpc: "2.0", id: req.id ?? null, result: {} });
    return;
  }

  if (req.method === "tools/list") {
    sendJsonRpc({
      jsonrpc: "2.0",
      id: req.id ?? null,
      result: { tools: TOOLS },
    });
    return;
  }

  if (req.method === "tools/call") {
    const params = (req.params ?? {}) as {
      name: string;
      arguments?: Record<string, unknown>;
    };
    try {
      const output = await handleToolCall(params.name, params.arguments ?? {});
      sendJsonRpc({
        jsonrpc: "2.0",
        id: req.id ?? null,
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify(output, null, 2),
            },
          ],
        },
      });
    } catch (err) {
      sendJsonRpc({
        jsonrpc: "2.0",
        id: req.id ?? null,
        result: {
          isError: true,
          content: [
            {
              type: "text",
              text: redactSecrets(
                err instanceof Error ? err.message : "Tool execution error"
              ),
            },
          ],
        },
      });
    }
    return;
  }

  if (req.id !== undefined) {
    sendJsonRpc({
      jsonrpc: "2.0",
      id: req.id,
      error: { code: -32601, message: `Method not found: ${req.method}` },
    });
  }
}

const rl = readline.createInterface({
  input: process.stdin,
  terminal: false,
});

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.startsWith("{")) return;
  try {
    const parsed = JSON.parse(trimmed) as JsonRpcRequest;
    void handleRequest(parsed);
  } catch (err) {
    sendJsonRpc({
      jsonrpc: "2.0",
      id: null,
      error: {
        code: -32700,
        message: err instanceof Error ? err.message : "Parse error",
      },
    });
  }
});
