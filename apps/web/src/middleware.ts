import { NextRequest, NextResponse } from "next/server";

interface Bucket {
  count: number;
  resetAt: number;
}

const WINDOW_MS = 60_000;
const WRITE_LIMIT_PER_MIN = 15;
const READ_LIMIT_PER_MIN = 60;
const MAX_TRACKED_BUCKETS = 2_000;

const rateBuckets = new Map<string, Bucket>();

function getClientIp(req: NextRequest): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = req.headers.get("x-real-ip")?.trim();
  return realIp || "127.0.0.1";
}

function pruneExpiredBuckets(now: number) {
  if (rateBuckets.size <= MAX_TRACKED_BUCKETS) return;
  for (const [key, bucket] of rateBuckets.entries()) {
    if (bucket.resetAt <= now) {
      rateBuckets.delete(key);
    }
  }
  if (rateBuckets.size > MAX_TRACKED_BUCKETS) {
    const oldestKey = rateBuckets.keys().next().value;
    if (oldestKey) rateBuckets.delete(oldestKey);
  }
}

function applySecurityHeaders(res: NextResponse, reqId: string): NextResponse {
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("X-Frame-Options", "DENY");
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.headers.set("X-Request-Id", reqId);
  return res;
}

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const reqId =
    req.headers.get("x-request-id") ??
    req.headers.get("x-vercel-id") ??
    crypto.randomUUID();

  if (!pathname.startsWith("/api/")) {
    return applySecurityHeaders(NextResponse.next(), reqId);
  }

  const isMutationOrSettlement =
    req.method !== "GET" || Boolean(req.headers.get("payment-signature"));
  const limit = isMutationOrSettlement ? WRITE_LIMIT_PER_MIN : READ_LIMIT_PER_MIN;
  const tier = isMutationOrSettlement ? "write" : "read";
  const key = `${tier}:${getClientIp(req)}`;
  const now = Date.now();

  pruneExpiredBuckets(now);

  let bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + WINDOW_MS };
    rateBuckets.set(key, bucket);
  }

  bucket.count += 1;
  const remaining = Math.max(0, limit - bucket.count);
  const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));

  if (bucket.count > limit) {
    const blocked = NextResponse.json(
      {
        error: "Rate limit exceeded. Please wait before issuing additional requests.",
        retryAfterSeconds: retryAfterSec,
      },
      { status: 429 }
    );
    blocked.headers.set("Retry-After", String(retryAfterSec));
    blocked.headers.set("X-RateLimit-Limit", String(limit));
    blocked.headers.set("X-RateLimit-Remaining", "0");
    blocked.headers.set("X-RateLimit-Reset", String(Math.ceil(bucket.resetAt / 1000)));
    return applySecurityHeaders(blocked, reqId);
  }

  const res = NextResponse.next();
  res.headers.set("X-RateLimit-Limit", String(limit));
  res.headers.set("X-RateLimit-Remaining", String(remaining));
  res.headers.set("X-RateLimit-Reset", String(Math.ceil(bucket.resetAt / 1000)));
  return applySecurityHeaders(res, reqId);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
