import { NextRequest, NextResponse } from "next/server";
import { metric } from "@vercel/functions";
import { SignedPaymentPayload, settleOrbitPayment } from "@orbit-guard/agent-sdk";
import { getPaidEndpoints, getServerConfig } from "@/lib/orbit-server";
import { getOrCreateRequestId, logger } from "@/lib/logger";
import { invalidateOrbitStateCache } from "@/lib/state-cache";

export const dynamic = "force-dynamic";

const MAX_PAYMENT_HEADER_BYTES = 16_384;

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  const requestId = getOrCreateRequestId(req.headers);
  const { slug } = await context.params;
  const endpoints = getPaidEndpoints();
  const endpoint = endpoints[slug];

  if (!endpoint) {
    return NextResponse.json({ error: `Unknown paid resource: ${slug}` }, { status: 404 });
  }

  const sigHeader = req.headers.get("payment-signature");
  if (!sigHeader) {
    const encodedReq = Buffer.from(JSON.stringify(endpoint.requirement), "utf8").toString("base64");
    const headers = new Headers();
    headers.set("PAYMENT-REQUIRED", encodedReq);
    headers.set("Cache-Control", "public, max-age=15");
    headers.set("X-Request-Id", requestId);
    if (endpoint.requirement.protocol === "mpp") {
      headers.set("WWW-Authenticate", `Payment realm="orbit-mpp", challenge="${encodedReq}"`);
    }
    metric("orbit.payment.challenge", 1, { protocol: endpoint.requirement.protocol });
    return NextResponse.json(
      {
        status: 402,
        message: "HTTP 402 Payment Required — Submit signed SorobanAuthorizationEntry via PAYMENT-SIGNATURE header",
        paymentRequired: endpoint.requirement,
      },
      { status: 402, headers }
    );
  }

  if (sigHeader.length > MAX_PAYMENT_HEADER_BYTES) {
    return NextResponse.json({ error: "PAYMENT-SIGNATURE header exceeds size limit" }, { status: 413 });
  }

  const startedAt = performance.now();
  const cfg = getServerConfig();
  let signedPayload: SignedPaymentPayload;
  try {
    signedPayload = JSON.parse(Buffer.from(sigHeader, "base64").toString("utf8"));
  } catch {
    return NextResponse.json({ error: "Malformed PAYMENT-SIGNATURE header" }, { status: 400 });
  }

  const settlement = await settleOrbitPayment({
    payload: signedPayload,
    requirement: endpoint.requirement,
    facilitatorSecret: cfg.facilitatorSecret,
    rpcUrl: cfg.rpcUrl,
    networkPassphrase: cfg.networkPassphrase,
  });

  metric("orbit.payment.duration_ms", performance.now() - startedAt, {
    protocol: endpoint.requirement.protocol,
  });

  const resHeaders = new Headers();
  resHeaders.set(
    "PAYMENT-RESPONSE",
    Buffer.from(JSON.stringify(settlement), "utf8").toString("base64")
  );
  resHeaders.set("Cache-Control", "private, no-store");
  resHeaders.set("X-Request-Id", requestId);

  if (!settlement.settled) {
    metric("orbit.payment.settlement", 1, {
      outcome: "blocked",
      protocol: endpoint.requirement.protocol,
    });
    logger.warn("OrbitGuard __check_auth blocked HTTP 402 settlement", {
      requestId,
      slug,
      firewallError: settlement.firewallError?.name,
    });
    return NextResponse.json(
      {
        status: 402,
        blockedByOrbitGuard: true,
        firewallError: settlement.firewallError,
      },
      { status: 402, headers: resHeaders }
    );
  }

  invalidateOrbitStateCache();
  metric("orbit.payment.settlement", 1, {
    outcome: "settled",
    protocol: endpoint.requirement.protocol,
  });
  logger.info("Settled HTTP 402 payment on Stellar", {
    requestId,
    slug,
    txHash: settlement.txHash,
  });
  return NextResponse.json(
    {
      status: 200,
      settlement,
      data: endpoint.responseData,
    },
    { status: 200, headers: resHeaders }
  );
}
