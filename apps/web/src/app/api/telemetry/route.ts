import { NextRequest, NextResponse } from "next/server";
import { metric } from "@vercel/functions";
import { captureException, getOrCreateRequestId, logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

const ALLOWED_VITALS = new Set(["CLS", "FCP", "FID", "INP", "LCP", "TTFB"]);
const ALLOWED_RATINGS = new Set(["good", "needs-improvement", "poor"]);

export async function POST(req: NextRequest) {
  const requestId = getOrCreateRequestId(req.headers);
  try {
    const body = (await req.json()) as {
      kind?: string;
      name?: string;
      value?: number;
      rating?: string;
      message?: string;
      digest?: string;
    };

    if (body.kind === "web-vital") {
      const name = String(body.name ?? "").toUpperCase();
      const value = Number(body.value);
      const rating = ALLOWED_RATINGS.has(String(body.rating))
        ? String(body.rating)
        : "unknown";

      if (!ALLOWED_VITALS.has(name) || !Number.isFinite(value) || value < 0) {
        return NextResponse.json({ error: "Invalid Web Vital sample" }, { status: 400 });
      }

      metric(`orbit.web_vitals.${name.toLowerCase()}`, value, { rating });
      logger.info("Recorded anonymized Web Vital sample", {
        requestId,
        vital: name,
        value: Math.round(value * 100) / 100,
        rating,
      });
      return NextResponse.json({ ok: true }, { status: 202 });
    }

    if (body.kind === "client-error") {
      await captureException(new Error(String(body.message ?? "Client UI boundary error")), {
        requestId,
        route: "client-error-boundary",
        source: "client-boundary",
        extra: { digest: body.digest },
      });
      return NextResponse.json({ ok: true }, { status: 202 });
    }

    return NextResponse.json({ error: "Unsupported telemetry kind" }, { status: 400 });
  } catch {
    return NextResponse.json({ error: "Malformed telemetry payload" }, { status: 400 });
  }
}
