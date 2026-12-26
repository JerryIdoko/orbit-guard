import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { NextRequest } from "next/server";
import { GET as healthGet } from "../apps/web/src/app/api/health/route.js";
import { parseOrbitContractError } from "../packages/agent-sdk/src/index.js";

async function main() {
  console.log("==> Running OrbitGuard Regression Test Suite...");

  // Regression 1: Compiled ESM export resolution for @orbit-guard/agent-sdk under strict Node 20 mode
  const pkgJsonPath = path.resolve(process.cwd(), "packages/agent-sdk/package.json");
  const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"));
  assert.equal(pkgJson.exports["."].default, "./dist/index.js");
  assert.equal(pkgJson.exports["."].types, "./dist/index.d.ts");

  const mcpInitOut = execFileSync(
    process.execPath,
    [
      "--no-experimental-strip-types",
      path.resolve(process.cwd(), "packages/mcp-server/dist/index.js"),
    ],
    {
      input: '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}\n',
      encoding: "utf8",
      timeout: 5000,
    }
  );
  const parsedInit = JSON.parse(mcpInitOut.trim().split("\n")[0]);
  assert.equal(parsedInit.result.serverInfo.name, "orbit-guard-mcp");
  console.log("✓ [1/3] Regression: Node 20 ESM dist export resolution passes without .ts loader");

  // Regression 2: Soroban host masked `Error(Auth, InvalidAction)` leaves code===null so fallback preflight triggers
  const masked = parseOrbitContractError("HostError: Error(Auth, InvalidAction)");
  assert.equal(masked.code, null);
  assert.equal(masked.name, "SorobanAuthRejected");
  console.log("✓ [2/3] Regression: Masked Soroban host auth error triggers preflight diagnostic path");

  // Regression 3: /api/health returns 200 JSON without requiring secret keys
  const healthRes = await healthGet(new NextRequest("http://localhost:3000/api/health"));
  assert.equal(healthRes.status, 200);
  const healthBody = await healthRes.json();
  assert.equal(healthBody.status, "ok");
  assert.equal(healthBody.service, "orbit-guard-web");
  console.log("✓ [3/3] Regression: /api/health probe returns structured 200 OK payload");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
