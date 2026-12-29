import {
  DEFAULT_MAX_INPUT_TOKENS,
  checkInputTokenLimit,
  delimitUntrustedExternalData,
  executeWithFallbackAndRetry,
  redactSecrets,
  validateExternalPaidUrl,
} from "./guardrails.js";

export const DEFAULT_EXA_BASE_URL = "https://api.exa.ai";
export const DEFAULT_SNIPPET_TOKEN_CAP = 600;
export const DEFAULT_VERIFICATION_TOKEN_CAP = 1_200;

export interface ExaApiResultItem {
  id?: string;
  url: string;
  title?: string;
  publishedDate?: string;
  author?: string;
  score?: number;
  text?: string;
  highlights?: string[];
}

export interface ExaApiSearchResponse {
  requestId?: string;
  resolvedQuery?: string;
  results?: ExaApiResultItem[];
}

export interface DiscoveredPaidEndpoint {
  title: string;
  url: string;
  hostname: string;
  publishedDate: string | null;
  score: number | null;
  contextGuard: {
    estimatedTokens: number;
    originalTokens: number;
    truncated: boolean;
  };
  sandboxedExcerpt: string;
}

export interface ExaDiscoveryResult {
  provider: "exa";
  query: string;
  effectiveQuery: string;
  requestId: string | null;
  attempts: number;
  filteredUnsafeUrls: number;
  results: DiscoveredPaidEndpoint[];
}

export interface ExaDiscoverOptions {
  query: string;
  numResults?: number;
  protocolFocus?: "x402-mpp" | "general";
  includeDomains?: string[];
  excludeDomains?: string[];
  maxSnippetTokens?: number;
  apiKey?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export type MerchantRiskLevel = "low" | "medium" | "high";

export interface MerchantVerificationResult {
  provider: "exa";
  targetUrl: string;
  hostname: string;
  riskLevel: MerchantRiskLevel;
  riskFlags: string[];
  recommendedForBoundedDiscovery: boolean;
  documentedPagesFound: number;
  externalMentionsCount: number;
  attempts: number;
  contextGuard: {
    estimatedTokens: number;
    originalTokens: number;
    truncated: boolean;
  };
  sandboxedIntelligence: string;
}

export interface ExaVerifyMerchantOptions {
  url: string;
  maxOutputTokens?: number;
  apiKey?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

function resolveExaApiKey(explicitKey?: string): string {
  const key = (explicitKey ?? process.env.EXA_API_KEY ?? "").trim();
  if (!key) {
    throw new Error(
      "Missing EXA_API_KEY environment variable. Set EXA_API_KEY (https://dashboard.exa.ai/api-keys) to enable Exa open-web discovery and merchant verification."
    );
  }
  return key;
}

function buildEffectiveDiscoveryQuery(
  rawQuery: string,
  protocolFocus: "x402-mpp" | "general"
): string {
  const trimmed = rawQuery.trim();
  if (protocolFocus === "general") {
    return trimmed;
  }
  if (/\b(x402|mpp|http\s*402|machine\s+payments?|payment\s+required)\b/i.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed} (x402 OR MPP OR "HTTP 402" machine-payable API)`;
}

async function postExaJson(
  endpointPath: "/search" | "/contents",
  body: Record<string, unknown>,
  opts: {
    apiKey: string;
    baseUrl: string;
    fetchImpl: typeof fetch;
    signal: AbortSignal;
  }
): Promise<ExaApiSearchResponse> {
  const base = opts.baseUrl.replace(/\/+$/, "");
  const res = await opts.fetchImpl(`${base}${endpointPath}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": opts.apiKey,
      "User-Agent": "orbit-guard-mcp/0.1.0",
    },
    body: JSON.stringify(body),
    signal: opts.signal,
  });

  if (!res.ok) {
    const errBody = redactSecrets(await res.text().catch(() => ""));
    throw new Error(
      `Exa API ${endpointPath} returned HTTP ${res.status}: ${errBody.slice(0, 240) || res.statusText}`
    );
  }

  return (await res.json()) as ExaApiSearchResponse;
}

/**
 * Discovers open-web `x402` and `MPP` paid APIs and documentation using Exa Search,
 * filtering unsafe SSRF targets and sandboxing all crawled excerpts against prompt injection.
 */
export async function exaDiscoverPaidApis(
  options: ExaDiscoverOptions
): Promise<ExaDiscoveryResult> {
  const query = String(options.query ?? "").trim();
  if (!query) {
    throw new Error("Search query must not be empty.");
  }

  const inputCheck = checkInputTokenLimit(query, DEFAULT_MAX_INPUT_TOKENS);
  if (!inputCheck.ok) {
    throw new Error(inputCheck.message);
  }

  const apiKey = resolveExaApiKey(options.apiKey);
  const baseUrl = options.baseUrl ?? process.env.EXA_API_BASE_URL ?? DEFAULT_EXA_BASE_URL;
  const fetchImpl = options.fetchImpl ?? fetch;
  const numResults = Math.min(10, Math.max(1, Math.trunc(options.numResults ?? 5)));
  const maxSnippetTokens = options.maxSnippetTokens ?? DEFAULT_SNIPPET_TOKEN_CAP;
  const effectiveQuery = buildEffectiveDiscoveryQuery(
    query,
    options.protocolFocus ?? "x402-mpp"
  );

  const requestBody: Record<string, unknown> = {
    query: effectiveQuery,
    type: "auto",
    numResults,
    contents: {
      highlights: true,
      text: true,
    },
  };
  if (options.includeDomains && options.includeDomains.length > 0) {
    requestBody.includeDomains = options.includeDomains;
  }
  if (options.excludeDomains && options.excludeDomains.length > 0) {
    requestBody.excludeDomains = options.excludeDomains;
  }

  const { value: response, attempts } = await executeWithFallbackAndRetry({
    primary: (signal) =>
      postExaJson("/search", requestBody, {
        apiKey,
        baseUrl,
        fetchImpl,
        signal,
      }),
    timeoutMs: 15_000,
    maxRetries: 2,
  });

  const rawResults = Array.isArray(response.results) ? response.results : [];
  const safeResults: DiscoveredPaidEndpoint[] = [];
  let filteredUnsafeUrls = 0;

  for (const item of rawResults) {
    const urlCheck = validateExternalPaidUrl(String(item.url ?? ""), {
      allowLocalhostForDev: false,
    });
    if (!urlCheck.valid) {
      filteredUnsafeUrls += 1;
      continue;
    }

    const highlightBlock = Array.isArray(item.highlights)
      ? item.highlights.filter(Boolean).join("\n")
      : "";
    const combinedRaw = [highlightBlock, item.text ?? ""].filter(Boolean).join("\n\n").trim();
    const sandboxed = delimitUntrustedExternalData(
      combinedRaw || "(No page excerpt returned)",
      maxSnippetTokens
    );

    safeResults.push({
      title: redactSecrets(String(item.title ?? urlCheck.parsed.hostname)),
      url: urlCheck.parsed.toString(),
      hostname: urlCheck.parsed.hostname.toLowerCase(),
      publishedDate: item.publishedDate ?? null,
      score: typeof item.score === "number" ? item.score : null,
      contextGuard: {
        estimatedTokens: sandboxed.estimatedTokens,
        originalTokens: sandboxed.originalTokens,
        truncated: sandboxed.truncated,
      },
      sandboxedExcerpt: sandboxed.delimited,
    });
  }

  return {
    provider: "exa",
    query,
    effectiveQuery,
    requestId: response.requestId ?? null,
    attempts,
    filteredUnsafeUrls,
    results: safeResults,
  };
}

function isRawIpHost(hostname: string): boolean {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) return true;
  if (hostname.includes(":")) return true;
  return false;
}

/**
 * Screens an un-allowlisted merchant URL via Exa Contents & Search before an agent
 * authorizes a Bounded Open-Web Discovery (`allow_discovery_max`) payment on Stellar.
 */
export async function exaVerifyMerchantDomain(
  options: ExaVerifyMerchantOptions
): Promise<MerchantVerificationResult> {
  const urlCheck = validateExternalPaidUrl(String(options.url ?? ""), {
    allowLocalhostForDev: false,
  });
  if (!urlCheck.valid) {
    throw new Error(`Rejected merchant URL: ${urlCheck.reason}`);
  }

  const apiKey = resolveExaApiKey(options.apiKey);
  const baseUrl = options.baseUrl ?? process.env.EXA_API_BASE_URL ?? DEFAULT_EXA_BASE_URL;
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxOutputTokens = options.maxOutputTokens ?? DEFAULT_VERIFICATION_TOKEN_CAP;
  const targetUrl = urlCheck.parsed.toString();
  const hostname = urlCheck.parsed.hostname.toLowerCase();

  const [contentsOutcome, reputationOutcome] = await Promise.all([
    executeWithFallbackAndRetry({
      primary: (signal) =>
        postExaJson(
          "/contents",
          {
            urls: [targetUrl],
            text: true,
            highlights: true,
          },
          { apiKey, baseUrl, fetchImpl, signal }
        ),
      degradedFallbackValue: { results: [] },
      timeoutMs: 12_000,
      maxRetries: 1,
    }),
    executeWithFallbackAndRetry({
      primary: (signal) =>
        postExaJson(
          "/search",
          {
            query: `"${hostname}" (API documentation OR x402 OR MPP OR scam OR phishing OR wallet drainer)`,
            type: "auto",
            numResults: 5,
            contents: { highlights: true },
          },
          { apiKey, baseUrl, fetchImpl, signal }
        ),
      degradedFallbackValue: { results: [] },
      timeoutMs: 12_000,
      maxRetries: 1,
    }),
  ]);

  const riskFlags: string[] = [];
  let riskScore = 0;

  if (urlCheck.parsed.protocol !== "https:") {
    riskFlags.push("INSECURE_HTTP_TRANSPORT");
    riskScore += 2;
  }

  if (isRawIpHost(hostname)) {
    riskFlags.push("RAW_IP_MERCHANT_HOST");
    riskScore += 2;
  }

  const contentItems = Array.isArray(contentsOutcome.value.results)
    ? contentsOutcome.value.results
    : [];
  const searchItems = Array.isArray(reputationOutcome.value.results)
    ? reputationOutcome.value.results
    : [];

  let documentedPagesFound = contentItems.length;
  let externalMentionsCount = 0;
  let adverseSignalDetected = false;

  const summarySections: string[] = [];

  for (const page of contentItems) {
    const snippet = [
      page.title ? `Page Title: ${page.title}` : "",
      ...(page.highlights ?? []),
      page.text ?? "",
    ]
      .filter(Boolean)
      .join("\n");
    if (snippet) {
      summarySections.push(`[Merchant Endpoint Content (${targetUrl})]\n${snippet}`);
    }
  }

  for (const hit of searchItems) {
    const hitCheck = validateExternalPaidUrl(String(hit.url ?? ""), {
      allowLocalhostForDev: false,
    });
    if (!hitCheck.valid) continue;

    const hitHost = hitCheck.parsed.hostname.toLowerCase();
    const hitText = [hit.title ?? "", ...(hit.highlights ?? []), hit.text ?? ""]
      .filter(Boolean)
      .join(" ");

    if (hitHost === hostname || hitHost.endsWith(`.${hostname}`)) {
      documentedPagesFound += 1;
    } else {
      externalMentionsCount += 1;
      if (
        /\b(scam|phishing|wallet\s*drainer|malicious\s+domain|fraud\s+alert|rug\s*pull)\b/i.test(
          hitText
        )
      ) {
        adverseSignalDetected = true;
      }
    }

    summarySections.push(`[Web Signal (${hitCheck.parsed.toString()})]\n${hitText}`);
  }

  if (adverseSignalDetected) {
    riskFlags.push("ADVERSE_WEB_REPUTATION_SIGNAL");
    riskScore += 3;
  }

  if (documentedPagesFound === 0 && externalMentionsCount === 0) {
    riskFlags.push("UNINDEXED_UNKNOWN_DOMAIN");
    riskScore += 1;
  }

  const riskLevel: MerchantRiskLevel =
    riskScore >= 3 ? "high" : riskScore >= 1 ? "medium" : "low";

  const sandboxed = delimitUntrustedExternalData(
    summarySections.join("\n\n") || "(No indexed page contents or external web mentions found)",
    maxOutputTokens
  );

  return {
    provider: "exa",
    targetUrl,
    hostname,
    riskLevel,
    riskFlags,
    recommendedForBoundedDiscovery: riskLevel === "low",
    documentedPagesFound,
    externalMentionsCount,
    attempts: contentsOutcome.attempts + reputationOutcome.attempts,
    contextGuard: {
      estimatedTokens: sandboxed.estimatedTokens,
      originalTokens: sandboxed.originalTokens,
      truncated: sandboxed.truncated,
    },
    sandboxedIntelligence: sandboxed.delimited,
  };
}
