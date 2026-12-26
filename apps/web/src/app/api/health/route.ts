import { NextRequest, NextResponse } from "next/server";
import { getServerConfig } from "@/lib/orbit-server";
import { getDeployEnvironment, getOrCreateRequestId } from "@/lib/logger";

export const dynamic = "force-dynamic";

let lastRpcProbe: {
  checkedAt: number;
  reachable: boolean;
  latestLedger: number | null;
  latencyMs: number;
} | null = null;

async function probeSorobanRpc(rpcUrl: string) {
  const now = Date.now();
  if (lastRpcProbe && now - lastRpcProbe.checkedAt < 10_000) {
    return lastRpcProbe;
  }

  const started = performance.now();
  try {
    const res = await fetch(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getLatestLedger" }),
      signal: AbortSignal.timeout(3_000),
      cache: "no-store",
    });
    const json = (await res.json()) as { result?: { sequence?: number } };
    const seq = typeof json.result?.sequence === "number" ? json.result.sequence : null;
    lastRpcProbe = {
      checkedAt: now,
      reachable: res.ok && seq !== null,
      latestLedger: seq,
      latencyMs: Math.round(performance.now() - started),
    };
  } catch {
    lastRpcProbe = {
      checkedAt: now,
      reachable: false,
      latestLedger: null,
      latencyMs: Math.round(performance.now() - started),
    };
  }
  return lastRpcProbe;
}

export async function GET(req: NextRequest) {
  const requestId = getOrCreateRequestId(req.headers);
  const cfg = getServerConfig();
  const configured = Boolean(cfg.orbitAccountId && cfg.tokenSac);
  const strict = req.nextUrl.searchParams.get("strict") === "1";

  let sorobanRpc: { reachable: boolean; latestLedger: number | null; latencyMs: number } | undefined;
  if (strict && cfg.rpcUrl) {
    const probe = await probeSorobanRpc(cfg.rpcUrl);
    sorobanRpc = {
      reachable: probe.reachable,
      latestLedger: probe.latestLedger,
      latencyMs: probe.latencyMs,
    };
  }

  const healthy = !strict || Boolean(sorobanRpc?.reachable);

  return NextResponse.json(
    {
      status: healthy ? "ok" : "degraded",
      service: "orbit-guard-web",
      environment: getDeployEnvironment(),
      network: process.env.NEXT_PUBLIC_STELLAR_NETWORK ?? "testnet",
      rpcConfigured: Boolean(cfg.rpcUrl),
      smartAccountConfigured: configured,
      ...(sorobanRpc ? { sorobanRpc } : {}),
      timestamp: new Date().toISOString(),
    },
    {
      status: healthy ? 200 : 503,
      headers: {
        "Cache-Control": "no-store, max-age=0",
        "X-Request-Id": requestId,
      },
    }
  );
}
