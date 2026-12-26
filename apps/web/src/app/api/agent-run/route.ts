import { NextRequest, NextResponse } from "next/server";
import { metric } from "@vercel/functions";
import { OrbitGuardAgentClient } from "@orbit-guard/agent-sdk";
import { getPaidEndpoints, getServerConfig } from "@/lib/orbit-server";
import { verifyMutationAuth } from "@/lib/security";
import { captureException, getOrCreateRequestId, logger } from "@/lib/logger";
import { invalidateOrbitStateCache } from "@/lib/state-cache";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const requestId = getOrCreateRequestId(req.headers);
  const authDenied = verifyMutationAuth(req);
  if (authDenied) {
    metric("orbit.agent_run.invoked", 1, { outcome: "unauthorized" });
    logger.warn("Blocked unauthorized POST /api/agent-run request", { requestId });
    return authDenied;
  }

  const startedAt = performance.now();
  let slug = "";
  try {
    const parsed = (await req.json()) as { slug?: unknown };
    slug = typeof parsed.slug === "string" ? parsed.slug : "";
  } catch {
    return NextResponse.json({ error: "Invalid JSON request body" }, { status: 400 });
  }

  try {
    const endpoints = getPaidEndpoints();
    const spec = endpoints[slug];
    if (!spec) {
      return NextResponse.json({ error: `Unknown scenario: ${slug}` }, { status: 404 });
    }

    const cfg = getServerConfig();
    const agent = new OrbitGuardAgentClient({
      orbitAccountId: cfg.orbitAccountId,
      agentSecret: cfg.agentSecret,
      rpcUrl: cfg.rpcUrl,
      networkPassphrase: cfg.networkPassphrase,
    });

    const preflight = await agent.preflightCheck(spec.requirement);
    const origin = req.nextUrl.origin;
    const targetUrl = `${origin}/api/paid/${encodeURIComponent(slug)}`;

    const wallStart = Date.now();
    const { response, challenge, signedPayload, settlement } =
      await agent.fetchWithPayment(targetUrl, { cache: "no-store" });
    const latencyMs = Date.now() - wallStart;

    const responseBody = await response.json();
    if (settlement?.settled) {
      invalidateOrbitStateCache();
    }
    metric("orbit.agent_run.invoked", 1, {
      outcome: settlement?.settled ? "settled" : "blocked",
      protocol: spec.requirement.protocol,
    });
    logger.info("Completed agent HTTP 402 scenario execution", {
      requestId,
      slug,
      settled: Boolean(settlement?.settled),
      latencyMs,
    });

    return NextResponse.json(
      {
        slug,
        title: spec.title,
        httpStatus: response.status,
        latencyMs,
        preflight,
        challenge,
        signedPayload,
        settlement,
        responseBody,
      },
      { headers: { "Cache-Control": "private, no-store", "X-Request-Id": requestId } }
    );
  } catch (err) {
    metric("orbit.agent_run.invoked", 1, { outcome: "error" });
    await captureException(err, { requestId, route: "POST /api/agent-run", source: "api" });
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Agent execution failed" },
      { status: 500, headers: { "Cache-Control": "private, no-store", "X-Request-Id": requestId } }
    );
  } finally {
    metric("orbit.agent_run.duration_ms", performance.now() - startedAt);
  }
}
