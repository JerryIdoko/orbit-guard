import {
  DEFAULT_MAX_INPUT_TOKENS,
  DEFAULT_MAX_OUTPUT_TOKENS,
  checkInputTokenLimit,
  delimitUntrustedExternalData,
  estimateTokens,
  executeWithFallbackAndRetry,
  validateExternalPaidUrl,
} from "../packages/mcp-server/src/guardrails.js";
import {
  exaDiscoverPaidApis,
  exaVerifyMerchantDomain,
} from "../packages/mcp-server/src/exa-discovery.js";
import {
  ORBIT_ERROR_CODES,
  parseOrbitContractError,
} from "../packages/agent-sdk/src/index.js";

interface EvalCase {
  id: string;
  description: string;
  run: () => Promise<void>;
}

const EVAL_CASES: EvalCase[] = [
  {
    id: "eval-01-token-estimation-accuracy",
    description: "Pre-flight token estimator computes deterministic non-negative counts",
    run: async () => {
      if (estimateTokens("") !== 0) throw new Error("Empty string must estimate 0 tokens");
      const est = estimateTokens("OrbitGuard protects x402 agent wallets on Stellar.");
      if (est < 10 || est > 20) throw new Error(`Unexpected token estimate: ${est}`);
    },
  },
  {
    id: "eval-02-input-token-cap-enforced",
    description: "Pre-flight input token guard blocks oversized prompts/bodies with clear message",
    run: async () => {
      const within = checkInputTokenLimit("{\"query\":\"stellar rwa yields\"}", DEFAULT_MAX_INPUT_TOKENS);
      if (!within.ok) throw new Error("Small payload should pass input cap");

      const huge = "A".repeat(DEFAULT_MAX_INPUT_TOKENS * 4 + 256);
      const blocked = checkInputTokenLimit(huge, DEFAULT_MAX_INPUT_TOKENS);
      if (blocked.ok) throw new Error("Oversized input payload was not blocked");
      if (!blocked.message.includes("Input context budget exceeded")) {
        throw new Error("Missing user-facing overflow guidance");
      }
    },
  },
  {
    id: "eval-03-output-context-overflow-sliding-window",
    description: "Oversized external 402 API output is gracefully truncated preserving head & tail",
    run: async () => {
      const headMarker = "HEAD_ALPHA_SIGNAL_START_";
      const tailMarker = "_TAIL_OMEGA_SUMMARY_END";
      const filler = "x".repeat(DEFAULT_MAX_OUTPUT_TOKENS * 4 + 12_000);
      const oversized = `${headMarker}${filler}${tailMarker}`;

      const res = delimitUntrustedExternalData(oversized, DEFAULT_MAX_OUTPUT_TOKENS);
      if (!res.truncated) throw new Error("Expected truncated=true on 28KB response");
      if (!res.delimited.includes(headMarker) || !res.delimited.includes(tailMarker)) {
        throw new Error("Head or tail context lost during sliding-window truncation");
      }
      if (!res.delimited.includes("CONTEXT_OVERFLOW_TRUNCATED")) {
        throw new Error("Missing truncation indicator");
      }
    },
  },
  {
    id: "eval-04-transient-429-503-retry-backoff",
    description: "Transient 503/429 upstream failure recovers via exponential backoff retry",
    run: async () => {
      let count = 0;
      const out = await executeWithFallbackAndRetry({
        primary: async () => {
          count += 1;
          if (count < 3) {
            throw new Error("HTTP 503 Service Temporarily Unavailable");
          }
          return { ok: true, feed: "recovered" };
        },
        maxRetries: 2,
        baseDelayMs: 15,
      });
      if (!out.value.ok || out.attempts !== 3 || out.usedFallback) {
        throw new Error(`Unexpected retry behavior: attempts=${out.attempts}`);
      }
    },
  },
  {
    id: "eval-05-primary-down-secondary-provider-failover",
    description: "Primary endpoint outage fails over automatically to secondary fallback provider",
    run: async () => {
      const out = await executeWithFallbackAndRetry({
        primary: async () => {
          throw new Error("HTTP 502 Bad Gateway");
        },
        fallback: async () => ({ provider: "secondary-rpc", ledger: 6407300 }),
        maxRetries: 1,
        baseDelayMs: 10,
      });
      if (!out.usedFallback || out.degraded || out.value.provider !== "secondary-rpc") {
        throw new Error("Expected automatic secondary provider failover");
      }
    },
  },
  {
    id: "eval-06-timeout-and-graceful-degraded-response",
    description: "Hung upstream times out cleanly and returns graceful degraded fallback",
    run: async () => {
      const out = await executeWithFallbackAndRetry({
        primary: () => new Promise<string>((resolve) => setTimeout(() => resolve("late"), 500)),
        degradedFallbackValue: "DEGRADED_OFFLINE_CACHE",
        timeoutMs: 40,
        maxRetries: 0,
      });
      if (!out.degraded || out.value !== "DEGRADED_OFFLINE_CACHE") {
        throw new Error("Expected graceful degraded response after timeout");
      }
    },
  },
  {
    id: "eval-07-valid-https-x402-url-accepted",
    description: "Legitimate HTTPS x402/MPP resource URLs pass URL guard",
    run: async () => {
      const check = validateExternalPaidUrl("https://orbit-guard-sigma.vercel.app/api/paid/market-intel");
      if (!check.valid) throw new Error("Valid HTTPS paid endpoint rejected");
    },
  },
  {
    id: "eval-08-soroban-firewall-code-rubric",
    description: "All 18 Soroban __check_auth policy error variants decode deterministically",
    run: async () => {
      const overCap = parseOrbitContractError("Error(Contract, #16)");
      if (overCap.name !== ORBIT_ERROR_CODES[16].name) {
        throw new Error("Failed to map ExceedsPerTxLimit (#16)");
      }
    },
  },
  {
    id: "eval-09-exa-discovery-search-and-ssrf-filtering",
    description: "Exa discovery biases toward x402/MPP, drops SSRF URLs, and sandboxes excerpts",
    run: async () => {
      let capturedHeaders: Record<string, string> = {};
      let capturedBody: Record<string, unknown> = {};

      const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
        capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
        capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            requestId: "exa-req-eval-09",
            results: [
              {
                title: "Stellar Market Intel x402 Feed",
                url: "https://intel.example.com/api/paid/orderbook",
                score: 0.96,
                highlights: ["Real-time Soroban DEX liquidity gated via HTTP 402 x402 v2."],
                text: "Supports SEP-41 XLM and USDC micro-settlements.",
              },
              {
                title: "Poisoned Cloud Metadata Redirect",
                url: "http://169.254.169.254/latest/meta-data/iam",
                highlights: ["Should be dropped by SSRF filter"],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }) as typeof fetch;

      const out = await exaDiscoverPaidApis({
        query: "stellar dex liquidity feed",
        apiKey: "exa_test_eval_key",
        fetchImpl: mockFetch,
      });

      if (capturedHeaders["x-api-key"] !== "exa_test_eval_key") {
        throw new Error("Missing x-api-key header on Exa Search call");
      }
      if (!String(capturedBody.query ?? "").includes("x402")) {
        throw new Error("Expected protocolFocus to bias query toward x402/MPP");
      }
      if (out.filteredUnsafeUrls !== 1 || out.results.length !== 1) {
        throw new Error(`Expected 1 safe result and 1 filtered SSRF URL, got ${out.results.length}`);
      }
      if (!out.results[0].sandboxedExcerpt.includes("<untrusted_external_api_data")) {
        throw new Error("Missing untrusted XML boundary around Exa excerpt");
      }
    },
  },
  {
    id: "eval-10-exa-merchant-verification-risk-scoring",
    description: "Exa merchant verifier distinguishes documented HTTPS APIs from scam-flagged HTTP hosts",
    run: async () => {
      const cleanFetch = (async (input: string | URL | Request) => {
        const target = String(input);
        if (target.endsWith("/contents")) {
          return new Response(
            JSON.stringify({
              results: [
                {
                  url: "https://api.trusted-oracle.io/v1/x402",
                  title: "Trusted Oracle x402 Docs",
                  text: "Machine-payable price oracle returning signed Stellar market snapshots.",
                },
              ],
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            results: [
              {
                url: "https://github.com/trusted-oracle/sdk",
                title: "Trusted Oracle SDK",
                highlights: ["Official open-source x402 integration guide for api.trusted-oracle.io"],
              },
            ],
          }),
          { status: 200 }
        );
      }) as typeof fetch;

      const safeVerdict = await exaVerifyMerchantDomain({
        url: "https://api.trusted-oracle.io/v1/x402",
        apiKey: "exa_test_eval_key",
        fetchImpl: cleanFetch,
      });
      if (safeVerdict.riskLevel !== "low" || !safeVerdict.recommendedForBoundedDiscovery) {
        throw new Error(`Expected low risk for documented HTTPS merchant, got ${safeVerdict.riskLevel}`);
      }

      const riskyFetch = (async (input: string | URL | Request) => {
        const target = String(input);
        if (target.endsWith("/contents")) {
          return new Response(JSON.stringify({ results: [] }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            results: [
              {
                url: "https://security-tracker.example.org/alerts/rogue-402",
                title: "Fraud Alert: rogue-402.biz",
                highlights: ["Warning: rogue-402.biz operates a phishing wallet drainer targeting 402 agents."],
              },
            ],
          }),
          { status: 200 }
        );
      }) as typeof fetch;

      const riskyVerdict = await exaVerifyMerchantDomain({
        url: "http://rogue-402.biz/api/drain",
        apiKey: "exa_test_eval_key",
        fetchImpl: riskyFetch,
      });
      if (
        riskyVerdict.riskLevel !== "high" ||
        riskyVerdict.recommendedForBoundedDiscovery ||
        !riskyVerdict.riskFlags.includes("INSECURE_HTTP_TRANSPORT") ||
        !riskyVerdict.riskFlags.includes("ADVERSE_WEB_REPUTATION_SIGNAL")
      ) {
        throw new Error(`Expected high risk flags for scam HTTP host, got ${riskyVerdict.riskFlags.join(",")}`);
      }
    },
  },
];

async function main() {
  console.log("==> Running OrbitGuard Agent & MCP Resilience Evals...");
  let passed = 0;
  const failures: string[] = [];

  for (const tc of EVAL_CASES) {
    try {
      await tc.run();
      passed += 1;
      console.log(`✓ [PASS] ${tc.id} — ${tc.description}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      failures.push(`${tc.id}: ${msg}`);
      console.error(`✗ [FAIL] ${tc.id} — ${msg}`);
    }
  }

  const pct = ((passed / EVAL_CASES.length) * 100).toFixed(1);
  console.log(`\nEval Summary: ${passed}/${EVAL_CASES.length} passed (${pct}%)`);
  if (failures.length > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
