import { NextRequest, NextResponse } from "next/server";
import { OrbitGuardAgentClient } from "@orbit-guard/agent-sdk";
import { getPaidEndpoints, getServerConfig } from "@/lib/orbit-server";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const { slug } = (await req.json()) as { slug: string };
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

    // 1. Run non-mutating Soroban pre-flight diagnostic first for telemetry display
    const preflight = await agent.preflightCheck(spec.requirement);

    // 2. Execute real HTTP 402 request -> receive 402 challenge -> sign SorobanAuthorizationEntry -> settle on Testnet!
    // Even if preflight warns of a policy block, we still execute the full 402 handshake here so judges
    // can verify that Soroban's on-chain `__check_auth` rejects a signed rogue auth entry even if an agent runtime is hijacked!
    const origin = req.nextUrl.origin;
    const targetUrl = `${origin}/api/paid/${slug}`;

    const startedAt = Date.now();
    const { response, challenge, signedPayload, settlement } =
      await agent.fetchWithPayment(targetUrl, { cache: "no-store" });
    const latencyMs = Date.now() - startedAt;

    const responseBody = await response.json();

    return NextResponse.json({
      slug,
      title: spec.title,
      httpStatus: response.status,
      latencyMs,
      preflight,
      challenge,
      signedPayload,
      settlement,
      responseBody,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Agent execution failed" },
      { status: 500 }
    );
  }
}
