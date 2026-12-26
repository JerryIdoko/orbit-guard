import { NextRequest, NextResponse } from "next/server";
import { readOrbitAccountSnapshot } from "@orbit-guard/agent-sdk";
import { getPaidEndpoints, getServerConfig } from "@/lib/orbit-server";
import { captureException, getOrCreateRequestId, logger } from "@/lib/logger";
import { getCachedOrbitState, setCachedOrbitState } from "@/lib/state-cache";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const requestId = getOrCreateRequestId(req.headers);
  const bypassCache = req.nextUrl.searchParams.get("fresh") === "1";

  try {
    if (!bypassCache) {
      const hit = getCachedOrbitState();
      if (hit) {
        return NextResponse.json(hit, {
          headers: {
            "Cache-Control": "public, s-maxage=3, stale-while-revalidate=10",
            "X-Cache": "HIT",
            "X-Request-Id": requestId,
          },
        });
      }
    }

    const cfg = getServerConfig();
    if (!cfg.orbitAccountId || !cfg.tokenSac || !cfg.agentPubKeyHex) {
      return NextResponse.json(
        { error: "Missing OrbitGuard Testnet env configuration. Run ./scripts/deploy-testnet.sh." },
        { status: 500, headers: { "Cache-Control": "no-store", "X-Request-Id": requestId } }
      );
    }

    const startedAt = performance.now();
    const snapshot = await readOrbitAccountSnapshot({
      orbitAccountId: cfg.orbitAccountId,
      tokenId: cfg.tokenSac,
      agentPublicKeyHex: cfg.agentPubKeyHex,
      rpcUrl: cfg.rpcUrl,
      networkPassphrase: cfg.networkPassphrase,
    });

    const payload = {
      snapshot,
      agentPublicKeyHex: cfg.agentPubKeyHex,
      unlistedMerchant: cfg.unlistedMerchant,
      sandboxOwnerAvailable: Boolean(cfg.ownerSecret),
      endpoints: Object.values(getPaidEndpoints()),
    };

    setCachedOrbitState(payload);
    logger.info("Fetched Soroban Smart Account snapshot", {
      requestId,
      durationMs: Math.round(performance.now() - startedAt),
      latestLedger: snapshot.latestLedger,
    });

    return NextResponse.json(payload, {
      headers: {
        "Cache-Control": bypassCache
          ? "private, no-store"
          : "public, s-maxage=3, stale-while-revalidate=10",
        "X-Cache": "MISS",
        "X-Request-Id": requestId,
      },
    });
  } catch (err) {
    await captureException(err, { requestId, route: "GET /api/state", source: "api" });
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load on-chain state" },
      { status: 500, headers: { "Cache-Control": "no-store", "X-Request-Id": requestId } }
    );
  }
}
