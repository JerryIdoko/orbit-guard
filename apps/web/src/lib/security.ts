import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { StrKey } from "@stellar/stellar-sdk";

export const DASHBOARD_CLIENT_HEADER = "x-orbit-client";
export const DASHBOARD_CLIENT_VALUE = "orbit-dashboard";

function constantTimeEquals(a: string, b: string): boolean {
  const hashA = crypto.createHash("sha256").update(a).digest();
  const hashB = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

/**
 * Enforces authentication & authorization on state-mutating / wallet-signing API routes.
 * - When `ORBIT_API_ADMIN_TOKEN` is set (required on Mainnet), strictly requires
 *   `Authorization: Bearer <token>` (`401` when missing, `403` when invalid).
 * - On Testnet Judge Sandbox (when `ORBIT_API_ADMIN_TOKEN` is unset), requires same-origin
 *   anti-CSRF headers (`X-Orbit-Client: orbit-dashboard` + matching `Origin` / non-cross-site
 *   `Sec-Fetch-Site`), returning `401` to unauthenticated callers and `403` on cross-origin attempts.
 */
export function verifyMutationAuth(req: NextRequest): NextResponse | null {
  const adminToken = (process.env.ORBIT_API_ADMIN_TOKEN ?? "").trim();
  const network = (process.env.NEXT_PUBLIC_STELLAR_NETWORK ?? "testnet").toLowerCase();
  const isMainnet = network === "pubnet" || network === "mainnet" || network === "public";

  const authHeader = req.headers.get("authorization");

  if (adminToken.length > 0) {
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return NextResponse.json(
        { error: "Authentication required: missing Authorization Bearer token." },
        { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="orbit-guard-api"' } }
      );
    }
    const provided = authHeader.slice("Bearer ".length).trim();
    if (!provided || !constantTimeEquals(provided, adminToken)) {
      return NextResponse.json(
        { error: "Forbidden: invalid Authorization Bearer token." },
        { status: 403 }
      );
    }
    return null;
  }

  if (isMainnet) {
    return NextResponse.json(
      { error: "Forbidden: server-signed mutations require ORBIT_API_ADMIN_TOKEN on mainnet." },
      { status: 403 }
    );
  }

  // If caller supplied an Authorization header even though adminToken isn't set, reject mismatched bearer tokens
  if (authHeader !== null) {
    return NextResponse.json(
      { error: "Forbidden: unexpected or invalid Authorization header." },
      { status: 403 }
    );
  }

  const clientHeader = req.headers.get(DASHBOARD_CLIENT_HEADER);
  if (!clientHeader) {
    return NextResponse.json(
      {
        error:
          "Authentication required: provide Authorization Bearer token or verified dashboard client header.",
      },
      { status: 401 }
    );
  }
  if (clientHeader !== DASHBOARD_CLIENT_VALUE) {
    return NextResponse.json(
      { error: "Forbidden: invalid client credential header." },
      { status: 403 }
    );
  }

  const secFetchSite = req.headers.get("sec-fetch-site");
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return NextResponse.json(
      { error: "Forbidden: cross-site mutation requests are blocked." },
      { status: 403 }
    );
  }

  const origin = req.headers.get("origin");
  if (origin && origin !== req.nextUrl.origin) {
    return NextResponse.json(
      { error: "Forbidden: request Origin does not match server origin." },
      { status: 403 }
    );
  }

  return null;
}

export function isValidStellarAddress(addr: unknown): addr is string {
  if (typeof addr !== "string" || addr.length !== 56) return false;
  return StrKey.isValidEd25519PublicKey(addr) || StrKey.isValidContract(addr);
}

export function isValidStroopsString(val: unknown, allowZero = false): val is string {
  if (typeof val !== "string" || !/^\d{1,20}$/.test(val)) return false;
  const n = BigInt(val);
  return allowZero ? n >= 0n : n > 0n;
}
