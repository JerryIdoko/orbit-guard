import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { middleware } from "../apps/web/src/middleware.js";
import { POST as policyPost } from "../apps/web/src/app/api/policy/route.js";
import { POST as agentRunPost } from "../apps/web/src/app/api/agent-run/route.js";
import { GET as paidGet } from "../apps/web/src/app/api/paid/[slug]/route.js";

async function main() {
  console.log("==> Running OrbitGuard Security & Auth Hardening Verification...");

  // 1. Unauthenticated POST /api/policy -> 401
  delete process.env.ORBIT_API_ADMIN_TOKEN;
  process.env.NEXT_PUBLIC_STELLAR_NETWORK = "testnet";

  const unauthPolicyReq = new NextRequest("http://localhost:3000/api/policy", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "set_paused", paused: true }),
  });
  const unauthPolicyRes = await policyPost(unauthPolicyReq);
  assert.equal(unauthPolicyRes.status, 401);
  console.log("✓ [1/7] Unauthenticated POST /api/policy rejected with 401 Unauthorized");

  // 2. Unauthenticated POST /api/agent-run -> 401
  const unauthAgentReq = new NextRequest("http://localhost:3000/api/agent-run", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ slug: "market-intel" }),
  });
  const unauthAgentRes = await agentRunPost(unauthAgentReq);
  assert.equal(unauthAgentRes.status, 401);
  console.log("✓ [2/7] Unauthenticated POST /api/agent-run rejected with 401 Unauthorized");

  // 3. Cross-origin CSRF attempt on POST /api/policy -> 403
  const csrfReq = new NextRequest("http://localhost:3000/api/policy", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Orbit-Client": "orbit-dashboard",
      Origin: "https://attacker.evil",
    },
    body: JSON.stringify({ action: "set_paused", paused: true }),
  });
  const csrfRes = await policyPost(csrfReq);
  assert.equal(csrfRes.status, 403);
  console.log("✓ [3/7] Cross-origin CSRF POST /api/policy rejected with 403 Forbidden");

  // 4. Bearer token enforcement when ORBIT_API_ADMIN_TOKEN is configured -> 401 / 403
  process.env.ORBIT_API_ADMIN_TOKEN = "super-secret-admin-token-2026";
  const missingBearerReq = new NextRequest("http://localhost:3000/api/policy", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Orbit-Client": "orbit-dashboard",
    },
    body: JSON.stringify({ action: "set_paused", paused: true }),
  });
  assert.equal((await policyPost(missingBearerReq)).status, 401);

  const wrongBearerReq = new NextRequest("http://localhost:3000/api/policy", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer wrong-token",
    },
    body: JSON.stringify({ action: "set_paused", paused: true }),
  });
  assert.equal((await policyPost(wrongBearerReq)).status, 403);
  console.log("✓ [4/7] Admin Bearer Token auth enforced (401 missing, 403 wrong token)");

  // 5. Mainnet guardrail blocks server-signed mutations without ORBIT_API_ADMIN_TOKEN -> 403
  delete process.env.ORBIT_API_ADMIN_TOKEN;
  process.env.NEXT_PUBLIC_STELLAR_NETWORK = "pubnet";
  const mainnetSandboxAttempt = new NextRequest("http://localhost:3000/api/policy", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Orbit-Client": "orbit-dashboard",
      Origin: "http://localhost:3000",
    },
    body: JSON.stringify({ action: "set_paused", paused: true }),
  });
  assert.equal((await policyPost(mainnetSandboxAttempt)).status, 403);
  process.env.NEXT_PUBLIC_STELLAR_NETWORK = "testnet";
  console.log("✓ [5/7] Mainnet server-key guardrail blocks sandbox fallback with 403 Forbidden");

  // 6. Strict StrKey input validation on POST /api/policy -> 400 + GET /api/paid/[slug] -> 402
  const malformedMerchantReq = new NextRequest("http://localhost:3000/api/policy", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Orbit-Client": "orbit-dashboard",
      Origin: "http://localhost:3000",
    },
    body: JSON.stringify({
      action: "set_merchant",
      merchant: "NOT_A_VALID_STELLAR_ADDRESS",
      allowed: true,
    }),
  });
  assert.equal((await policyPost(malformedMerchantReq)).status, 400);

  const unpaidGetReq = new NextRequest("http://localhost:3000/api/paid/market-intel", {
    method: "GET",
  });
  const unpaidRes = await paidGet(unpaidGetReq, {
    params: Promise.resolve({ slug: "market-intel" }),
  });
  assert.equal(unpaidRes.status, 402);
  console.log("✓ [6/7] Input validation (400) & unauthenticated paid route (402) verified");

  // 7. Edge Middleware Rate Limiter (15 write req/min -> 16th returns 429) & Security Headers
  let lastStatus = 200;
  for (let i = 1; i <= 16; i++) {
    const burstReq = new NextRequest("http://localhost:3000/api/policy", {
      method: "POST",
      headers: { "x-forwarded-for": "203.0.113.77" },
    });
    const mwRes = middleware(burstReq);
    lastStatus = mwRes.status;
    if (i === 1) {
      assert.equal(mwRes.headers.get("x-frame-options"), "DENY");
      assert.equal(mwRes.headers.get("x-content-type-options"), "nosniff");
      assert.equal(mwRes.headers.get("x-ratelimit-limit"), "15");
    }
    if (i === 16) {
      assert.equal(lastStatus, 429);
      assert.equal(mwRes.headers.get("x-ratelimit-remaining"), "0");
      assert.ok(Number(mwRes.headers.get("retry-after")) > 0);
    }
  }
  console.log("✓ [7/7] Edge Middleware rate limiting (429 Too Many Requests) & security headers verified");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
