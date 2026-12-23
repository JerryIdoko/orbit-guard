import { NextResponse } from "next/server";
import { readOrbitAccountSnapshot } from "@orbit-guard/agent-sdk";
import { getPaidEndpoints, getServerConfig } from "@/lib/orbit-server";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const cfg = getServerConfig();
    if (!cfg.orbitAccountId || !cfg.tokenSac || !cfg.agentPubKeyHex) {
      return NextResponse.json(
        { error: "Missing OrbitGuard Testnet env configuration. Run ./scripts/deploy-testnet.sh." },
        { status: 500 }
      );
    }

    const snapshot = await readOrbitAccountSnapshot({
      orbitAccountId: cfg.orbitAccountId,
      tokenId: cfg.tokenSac,
      agentPublicKeyHex: cfg.agentPubKeyHex,
      rpcUrl: cfg.rpcUrl,
      networkPassphrase: cfg.networkPassphrase,
    });

    return NextResponse.json({
      snapshot,
      agentPublicKeyHex: cfg.agentPubKeyHex,
      unlistedMerchant: cfg.unlistedMerchant,
      sandboxOwnerAvailable: Boolean(cfg.ownerSecret),
      endpoints: Object.values(getPaidEndpoints()),
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load on-chain state" },
      { status: 500 }
    );
  }
}
