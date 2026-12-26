import { OrbitOnChainSnapshot } from "@orbit-guard/agent-sdk";

interface CachedEntry {
  data: {
    snapshot: OrbitOnChainSnapshot;
    agentPublicKeyHex: string;
    unlistedMerchant: string;
    sandboxOwnerAvailable: boolean;
    endpoints: unknown[];
  };
  expiresAt: number;
}

const STATE_CACHE_TTL_MS = 5_000; // ~1 Stellar ledger close interval
let cachedState: CachedEntry | null = null;

export function getCachedOrbitState() {
  if (!cachedState) return null;
  if (Date.now() >= cachedState.expiresAt) {
    cachedState = null;
    return null;
  }
  return cachedState.data;
}

export function setCachedOrbitState(data: CachedEntry["data"]) {
  cachedState = {
    data,
    expiresAt: Date.now() + STATE_CACHE_TTL_MS,
  };
}

export function invalidateOrbitStateCache() {
  cachedState = null;
}
