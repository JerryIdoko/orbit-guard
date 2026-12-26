import assert from "node:assert/strict";
import { Keypair, xdr } from "@stellar/stellar-sdk";
import {
  ORBIT_ERROR_CODES,
  OrbitGuardAgentClient,
  formatStroops,
  parseOrbitContractError,
} from "../packages/agent-sdk/src/index.js";
import {
  isValidStellarAddress,
  isValidStroopsString,
} from "../apps/web/src/lib/security.js";

async function main() {
  console.log("==> Running OrbitGuard Unit Test Suite...");

  // 1. formatStroops precision & edge cases
  assert.equal(formatStroops(0n), "0.00");
  assert.equal(formatStroops("15000000"), "1.5");
  assert.equal(formatStroops(1_000_000), "0.1");
  assert.equal(formatStroops(2_500_000_000n), "250.00");
  assert.equal(formatStroops("1"), "0.0000001");
  console.log("✓ [1/4] formatStroops handles zero, fractional, and large bigint stroops");

  // 2. parseOrbitContractError maps all #1..#18 contract codes accurately
  for (let code = 1; code <= 18; code++) {
    const parsed = parseOrbitContractError(`HostError: Error(Contract, #${code})`);
    assert.equal(parsed.code, code);
    assert.equal(parsed.name, ORBIT_ERROR_CODES[code].name);
  }
  const unknownErr = parseOrbitContractError("HostError: Error(Contract, #999)");
  assert.equal(unknownErr.code, 999);
  assert.equal(unknownErr.name, "ContractError#999");
  console.log("✓ [2/4] parseOrbitContractError maps all 18 OrbitError codes & unknown codes");

  // 3. Stellar address & stroops validators
  const validG = Keypair.random().publicKey();
  assert.equal(isValidStellarAddress(validG), true);
  assert.equal(
    isValidStellarAddress("CANFUXLJ74UQ5KHDEWMA6G7AWP3ORPMY55CJOTAEWEP2YRVFVHZ4NCV4"),
    true
  );
  assert.equal(isValidStellarAddress(""), false);
  assert.equal(isValidStellarAddress("G_INVALID_SHORT"), false);
  assert.equal(isValidStroopsString("15000000", false), true);
  assert.equal(isValidStroopsString("0", false), false);
  assert.equal(isValidStroopsString("0", true), true);
  assert.equal(isValidStroopsString("-500", true), false);
  console.log("✓ [3/4] StrKey & stroops boundary validators enforce strict bounds");

  // 4. Cryptographic SorobanAuthorizationEntry creation & XDR round-trip on Stellar SDK v17
  const agentKp = Keypair.random();
  const merchantKp = Keypair.random();
  const client = new OrbitGuardAgentClient({
    orbitAccountId: "CANFUXLJ74UQ5KHDEWMA6G7AWP3ORPMY55CJOTAEWEP2YRVFVHZ4NCV4",
    agentSecret: agentKp.secret(),
  });

  const payload = await client.createSignedPaymentPayload({
    x402Version: 2,
    scheme: "exact",
    protocol: "x402",
    network: "stellar:testnet",
    asset: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
    payTo: merchantKp.publicKey(),
    maxAmountRequired: "15000000",
    resource: "/api/paid/market-intel",
    description: "Unit test challenge",
    suggestedExpiryLedger: 7_000_000,
  });

  assert.equal(payload.payer, "CANFUXLJ74UQ5KHDEWMA6G7AWP3ORPMY55CJOTAEWEP2YRVFVHZ4NCV4");
  assert.equal(payload.expirationLedger, 7_000_000);
  const decoded = xdr.SorobanAuthorizationEntry.fromXDR(payload.signedAuthEntryXdr, "base64");
  assert.equal(decoded.credentials.type, "sorobanCredentialsAddress");
  assert.equal(decoded.credentials.address.signatureExpirationLedger, 7_000_000);
  console.log("✓ [4/4] SorobanAuthorizationEntry signing & base64 XDR round-trip verified");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
