#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"
export XDG_CONFIG_HOME="$ROOT_DIR/.stellar-cfg"

NETWORK="testnet"
WASM_PATH="$ROOT_DIR/target/wasm32v1-none/release/orbit_account.wasm"

echo "==> [1/6] Checking optimized OrbitAccount Soroban WASM..."
if [[ ! -f "$WASM_PATH" || "${1:-}" == "--rebuild" ]]; then
  stellar contract build --manifest-path "$ROOT_DIR/Cargo.toml"
else
  echo "    Using existing WASM: $WASM_PATH"
fi

echo "==> [2/6] Provisioning & funding Testnet identities (orbit-owner, orbit-merchant, orbit-discovery, orbit-agent, orbit-facilitator)..."
for IDENT in orbit-owner orbit-merchant orbit-discovery orbit-agent orbit-facilitator; do
  if ! stellar keys address "$IDENT" >/dev/null 2>&1; then
    stellar keys generate "$IDENT" --network "$NETWORK" --fund
  else
    stellar keys fund "$IDENT" --network "$NETWORK" >/dev/null 2>&1 || true
  fi
done

OWNER_ADDR="$(stellar keys address orbit-owner)"
OWNER_SECRET="$(stellar keys show orbit-owner)"
MERCHANT_ADDR="$(stellar keys address orbit-merchant)"
DISCOVERY_ADDR="$(stellar keys address orbit-discovery)"
AGENT_ADDR="$(stellar keys address orbit-agent)"
AGENT_SECRET="$(stellar keys show orbit-agent)"
FACILITATOR_SECRET="$(stellar keys show orbit-facilitator)"

# Decode G-... StrKey Ed25519 public key into 32-byte hex for Soroban BytesN<32>
AGENT_PUBKEY_HEX="$(node -e '
const g = process.argv[1];
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
let bits = 0, value = 0;
const out = [];
for (const ch of g) {
  value = (value << 5) | alphabet.indexOf(ch);
  bits += 5;
  if (bits >= 8) {
    bits -= 8;
    out.push((value >>> bits) & 0xff);
  }
}
// StrKey payload: 1 version byte + 32-byte Ed25519 key + 2-byte CRC16
console.log(Buffer.from(out.slice(1, 33)).toString("hex"));
' "$AGENT_ADDR")"

echo "    Owner:       $OWNER_ADDR"
echo "    Merchant:    $MERCHANT_ADDR"
echo "    Agent G-Key: $AGENT_ADDR"
echo "    Agent Hex:   $AGENT_PUBKEY_HEX"

echo "==> [3/6] Ensuring native XLM Stellar Asset Contract (SAC) is deployed on Testnet..."
XLM_SAC_ID="$(stellar contract asset deploy --asset native --source-account orbit-owner --network "$NETWORK" 2>/dev/null || stellar contract id asset --asset native --network "$NETWORK")"
echo "    XLM SAC ID:  $XLM_SAC_ID"

echo "==> [4/6] Deploying OrbitGuard Smart Account (C-...) with Owner=$OWNER_ADDR..."
ORBIT_ACCOUNT_ID="$(stellar contract deploy \
  --wasm "$WASM_PATH" \
  --source-account orbit-owner \
  --network "$NETWORK" \
  --alias orbit_account_testnet \
  -- \
  --owner "$OWNER_ADDR")"
echo "    OrbitAccount ID: $ORBIT_ACCOUNT_ID"

echo "==> [5/6] Funding Smart Account treasury (250 XLM) & configuring initial Spend Policy..."
stellar contract invoke \
  --id "$XLM_SAC_ID" \
  --source-account orbit-owner \
  --network "$NETWORK" \
  -- \
  transfer \
  --from "$OWNER_ADDR" \
  --to "$ORBIT_ACCOUNT_ID" \
  --amount 2500000000 >/dev/null

stellar contract invoke \
  --id "$ORBIT_ACCOUNT_ID" \
  --source-account orbit-owner \
  --network "$NETWORK" \
  -- \
  set_token \
  --token "$XLM_SAC_ID" \
  --allowed true >/dev/null

stellar contract invoke \
  --id "$ORBIT_ACCOUNT_ID" \
  --source-account orbit-owner \
  --network "$NETWORK" \
  -- \
  set_merchant \
  --merchant "$MERCHANT_ADDR" \
  --allowed true >/dev/null

# Fetch current ledger to set session expiry ~30 days ahead (~518,400 ledgers)
CURRENT_LEDGER="$(curl -s -X POST https://soroban-testnet.stellar.org \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"getLatestLedger"}' | node -e '
  let d=""; process.stdin.on("data",c=>d+=c);
  process.stdin.on("end",()=>console.log((JSON.parse(d).result?.sequence || 1000000) + 518400));
')"

# Default Policy: max_per_tx = 5.00 XLM, daily_limit = 25.00 XLM, allow_discovery_max = 0.25 XLM
stellar contract invoke \
  --id "$ORBIT_ACCOUNT_ID" \
  --source-account orbit-owner \
  --network "$NETWORK" \
  -- \
  upsert_agent \
  --agent_key "$AGENT_PUBKEY_HEX" \
  --policy "{\"active\":true,\"allow_discovery_max\":\"2500000\",\"daily_limit\":\"250000000\",\"expires_at_ledger\":$CURRENT_LEDGER,\"max_per_tx\":\"50000000\",\"name\":\"alpha-research-agent\"}" >/dev/null

echo "==> [6/6] Writing .env.testnet and apps/web/.env.local..."
cat > "$ROOT_DIR/.env.testnet" <<EOF
NEXT_PUBLIC_STELLAR_NETWORK=testnet
NEXT_PUBLIC_SOROBAN_RPC_URL=https://soroban-testnet.stellar.org
NEXT_PUBLIC_NETWORK_PASSPHRASE="Test SDF Network ; September 2015"
NEXT_PUBLIC_ORBIT_ACCOUNT_ID=$ORBIT_ACCOUNT_ID
NEXT_PUBLIC_SETTLEMENT_TOKEN_SAC=$XLM_SAC_ID
NEXT_PUBLIC_DEMO_MERCHANT_ADDRESS=$MERCHANT_ADDR
NEXT_PUBLIC_DISCOVERY_MERCHANT_ADDRESS=$DISCOVERY_ADDR
NEXT_PUBLIC_OWNER_ADDRESS=$OWNER_ADDR
ORBIT_OWNER_SECRET_KEY=$OWNER_SECRET
ORBIT_AGENT_PUBLIC_KEY_HEX=$AGENT_PUBKEY_HEX
ORBIT_AGENT_SECRET_KEY=$AGENT_SECRET
ORBIT_FACILITATOR_SECRET_KEY=$FACILITATOR_SECRET
EOF

mkdir -p "$ROOT_DIR/apps/web"
cp "$ROOT_DIR/.env.testnet" "$ROOT_DIR/apps/web/.env.local"

echo ""
echo "✅ OrbitGuard Testnet Deployment Complete!"
echo "   Smart Account (C-...): $ORBIT_ACCOUNT_ID"
echo "   Token SAC (XLM):       $XLM_SAC_ID"
echo "   Allowlisted Merchant:  $MERCHANT_ADDR"
echo "   Config written to:     .env.testnet & apps/web/.env.local"
