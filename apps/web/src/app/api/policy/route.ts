import { NextRequest, NextResponse } from "next/server";
import { metric } from "@vercel/functions";
import { Address, Contract, xdr } from "@stellar/stellar-sdk";
import {
  buildPolicyUpdateOp,
  getServerConfig,
  submitSandboxOwnerOp,
} from "@/lib/orbit-server";
import {
  isValidStellarAddress,
  isValidStroopsString,
  verifyMutationAuth,
} from "@/lib/security";
import { captureException, getOrCreateRequestId, logger } from "@/lib/logger";
import { invalidateOrbitStateCache } from "@/lib/state-cache";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const requestId = getOrCreateRequestId(req.headers);
  const authDenied = verifyMutationAuth(req);
  if (authDenied) {
    metric("orbit.policy.mutation", 1, { outcome: "unauthorized" });
    logger.warn("Blocked unauthorized POST /api/policy request", { requestId });
    return authDenied;
  }

  const startedAt = performance.now();
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON request body" }, { status: 400 });
  }

  const action = String(body.action ?? "");

  try {
    if (action === "set_paused") {
      if (typeof body.paused !== "boolean") {
        return NextResponse.json({ error: "Field `paused` must be a boolean" }, { status: 400 });
      }
      const cfg = getServerConfig();
      const contract = new Contract(cfg.orbitAccountId);
      const op = contract.call("set_paused", xdr.ScVal.scvBool(body.paused));
      const res = await submitSandboxOwnerOp(op);
      invalidateOrbitStateCache();
      metric("orbit.policy.mutation", 1, { action: "set_paused", outcome: "success" });
      logger.info("Committed set_paused policy mutation", { requestId, paused: body.paused, txHash: res.txHash });
      return NextResponse.json({ ok: true, ...res }, { headers: { "Cache-Control": "private, no-store", "X-Request-Id": requestId } });
    }

    if (action === "set_merchant") {
      if (!isValidStellarAddress(body.merchant) || typeof body.allowed !== "boolean") {
        return NextResponse.json(
          { error: "Valid Stellar `merchant` address and boolean `allowed` are required" },
          { status: 400 }
        );
      }
      const cfg = getServerConfig();
      const contract = new Contract(cfg.orbitAccountId);
      const op = contract.call(
        "set_merchant",
        Address.fromString(body.merchant).toScVal(),
        xdr.ScVal.scvBool(body.allowed)
      );
      const res = await submitSandboxOwnerOp(op);
      invalidateOrbitStateCache();
      metric("orbit.policy.mutation", 1, { action: "set_merchant", outcome: "success" });
      logger.info("Committed set_merchant policy mutation", { requestId, merchant: body.merchant, allowed: body.allowed, txHash: res.txHash });
      return NextResponse.json({ ok: true, ...res }, { headers: { "Cache-Control": "private, no-store", "X-Request-Id": requestId } });
    }

    if (action === "update_policy") {
      const name = typeof body.name === "string" ? body.name.trim() : "";
      const expiresAtLedger = Number(body.expiresAtLedger);
      if (
        !name ||
        name.length > 64 ||
        typeof body.active !== "boolean" ||
        !isValidStroopsString(body.maxPerTxStroops, false) ||
        !isValidStroopsString(body.dailyLimitStroops, false) ||
        !isValidStroopsString(body.allowDiscoveryMaxStroops, true) ||
        !Number.isInteger(expiresAtLedger) ||
        expiresAtLedger <= 0
      ) {
        return NextResponse.json({ error: "Invalid spend policy parameters" }, { status: 400 });
      }

      const cfg = getServerConfig();
      const op = buildPolicyUpdateOp({
        orbitAccountId: cfg.orbitAccountId,
        agentPubKeyHex: cfg.agentPubKeyHex,
        name,
        active: body.active,
        maxPerTxStroops: body.maxPerTxStroops,
        dailyLimitStroops: body.dailyLimitStroops,
        allowDiscoveryMaxStroops: body.allowDiscoveryMaxStroops,
        expiresAtLedger,
      });
      const res = await submitSandboxOwnerOp(op);
      invalidateOrbitStateCache();
      metric("orbit.policy.mutation", 1, { action: "update_policy", outcome: "success" });
      logger.info("Committed update_policy mutation", { requestId, txHash: res.txHash });
      return NextResponse.json({ ok: true, ...res }, { headers: { "Cache-Control": "private, no-store", "X-Request-Id": requestId } });
    }

    return NextResponse.json({ error: "Unsupported policy action" }, { status: 400 });
  } catch (err) {
    metric("orbit.policy.mutation", 1, { action: action || "unknown", outcome: "error" });
    await captureException(err, { requestId, route: "POST /api/policy", source: "api" });
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Policy update failed" },
      { status: 500, headers: { "Cache-Control": "private, no-store", "X-Request-Id": requestId } }
    );
  } finally {
    metric("orbit.policy.duration_ms", performance.now() - startedAt);
  }
}
