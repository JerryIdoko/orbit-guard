import { NextRequest, NextResponse } from "next/server";
import { Address, Contract } from "@stellar/stellar-sdk";
import {
  buildPolicyUpdateOp,
  getServerConfig,
  submitSandboxOwnerOp,
} from "@/lib/orbit-server";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as
      | { action: "set_paused"; paused: boolean }
      | { action: "set_merchant"; merchant: string; allowed: boolean }
      | {
          action: "update_policy";
          name: string;
          active: boolean;
          maxPerTxStroops: string;
          dailyLimitStroops: string;
          allowDiscoveryMaxStroops: string;
          expiresAtLedger: number;
        };

    const cfg = getServerConfig();
    const contract = new Contract(cfg.orbitAccountId);

    if (body.action === "set_paused") {
      const op = contract.call(
        "set_paused",
        (await import("@stellar/stellar-sdk")).xdr.ScVal.scvBool(body.paused)
      );
      const res = await submitSandboxOwnerOp(op);
      return NextResponse.json({ ok: true, ...res });
    }

    if (body.action === "set_merchant") {
      const { xdr } = await import("@stellar/stellar-sdk");
      const op = contract.call(
        "set_merchant",
        Address.fromString(body.merchant).toScVal(),
        xdr.ScVal.scvBool(body.allowed)
      );
      const res = await submitSandboxOwnerOp(op);
      return NextResponse.json({ ok: true, ...res });
    }

    if (body.action === "update_policy") {
      const op = buildPolicyUpdateOp({
        orbitAccountId: cfg.orbitAccountId,
        agentPubKeyHex: cfg.agentPubKeyHex,
        name: body.name,
        active: body.active,
        maxPerTxStroops: body.maxPerTxStroops,
        dailyLimitStroops: body.dailyLimitStroops,
        allowDiscoveryMaxStroops: body.allowDiscoveryMaxStroops,
        expiresAtLedger: body.expiresAtLedger,
      });
      const res = await submitSandboxOwnerOp(op);
      return NextResponse.json({ ok: true, ...res });
    }

    return NextResponse.json({ error: "Unsupported policy action" }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Policy update failed" },
      { status: 500 }
    );
  }
}
