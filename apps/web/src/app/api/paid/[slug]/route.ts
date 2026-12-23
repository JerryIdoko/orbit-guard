import { NextRequest, NextResponse } from "next/server";
import { SignedPaymentPayload, settleOrbitPayment } from "@orbit-guard/agent-sdk";
import { getPaidEndpoints, getServerConfig } from "@/lib/orbit-server";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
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
    if (endpoint.requirement.protocol === "mpp") {
      headers.set("WWW-Authenticate", `Payment realm="orbit-mpp", challenge="${encodedReq}"`);
    }
    return NextResponse.json(
      {
        status: 402,
        message: "HTTP 402 Payment Required — Submit signed SorobanAuthorizationEntry via PAYMENT-SIGNATURE header",
        paymentRequired: endpoint.requirement,
      },
      { status: 402, headers }
    );
  }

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

  const resHeaders = new Headers();
  resHeaders.set(
    "PAYMENT-RESPONSE",
    Buffer.from(JSON.stringify(settlement), "utf8").toString("base64")
  );

  if (!settlement.settled) {
    return NextResponse.json(
      {
        status: 402,
        blockedByOrbitGuard: true,
        firewallError: settlement.firewallError,
      },
      { status: 402, headers: resHeaders }
    );
  }

  return NextResponse.json(
    {
      status: 200,
      settlement,
      data: endpoint.responseData,
    },
    { status: 200, headers: resHeaders }
  );
}
