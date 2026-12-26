import crypto from "node:crypto";
import {
  Account,
  Address,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  hash,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";

export const ORBIT_ERROR_CODES: Record<number, { code: number; name: string; description: string }> = {
  1: { code: 1, name: "AccountPaused", description: "Global emergency freeze is active on this OrbitGuard Smart Account." },
  2: { code: 2, name: "InvalidSignatureCount", description: "Expected exactly one scoped Agent Ed25519 signature." },
  3: { code: 3, name: "UnknownAgentSigner", description: "Agent session public key is not registered on this Smart Account." },
  4: { code: 4, name: "AgentRevoked", description: "Agent session key has been revoked by the account owner." },
  5: { code: 5, name: "SessionExpired", description: "Agent session key has passed its expiration ledger." },
  6: { code: 6, name: "EmptyAuthContext", description: "Authorization context list cannot be empty." },
  7: { code: 7, name: "UnauthorizedHostFunction", description: "Agent keys cannot authorize contract deployments." },
  8: { code: 8, name: "SelfCallForbidden", description: "Agent keys cannot invoke admin methods on OrbitAccount itself." },
  9: { code: 9, name: "TokenNotAllowed", description: "Requested settlement token contract is not on the approved token list." },
  10: { code: 10, name: "FunctionNotAllowed", description: "Agent keys can strictly authorize SEP-41 `transfer` calls (no `approve` or arbitrary calls)." },
  11: { code: 11, name: "MalformedTransferArgs", description: "Malformed SEP-41 transfer arguments." },
  12: { code: 12, name: "InvalidSourceAccount", description: "Transfer source must match the OrbitGuard Smart Account address." },
  13: { code: 13, name: "InvalidAmount", description: "Transfer amount must be strictly positive." },
  14: { code: 14, name: "MerchantNotAllowed", description: "Recipient merchant is not allowlisted and open-web discovery is disabled." },
  15: { code: 15, name: "ExceedsDiscoveryLimit", description: "Unlisted merchant amount exceeds the bounded open-web discovery micro-cap." },
  16: { code: 16, name: "ExceedsPerTxLimit", description: "Requested payment exceeds the agent's on-chain per-transaction cap." },
  17: { code: 17, name: "ExceedsDailyLimit", description: "Requested payment exceeds the agent's remaining 24-hour rolling ledger budget." },
  18: { code: 18, name: "InvalidPolicyConfig", description: "Invalid policy parameters." },
};

export function parseOrbitContractError(rawError: string): {
  code: number | null;
  name: string;
  description: string;
  raw: string;
} {
  const match = rawError.match(/Error\(Contract,\s*#(\d+)\)/);
  if (match) {
    const num = Number(match[1]);
    const info = ORBIT_ERROR_CODES[num];
    if (info) {
      return { ...info, raw: rawError };
    }
    return {
      code: num,
      name: `ContractError#${num}`,
      description: `Soroban contract rejected authorization with code #${num}.`,
      raw: rawError,
    };
  }
  return {
    code: null,
    name: "SorobanAuthRejected",
    description: rawError,
    raw: rawError,
  };
}

export function formatStroops(stroops: bigint | string | number, decimals = 7): string {
  const val = BigInt(stroops);
  const base = 10n ** BigInt(decimals);
  const whole = val / base;
  const frac = (val % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return frac.length > 0 ? `${whole}.${frac}` : `${whole}.00`;
}

export interface PaymentRequirement {
  x402Version: 2;
  scheme: "exact";
  protocol: "x402" | "mpp";
  network: "stellar:testnet" | "stellar:pubnet";
  asset: string;
  assetSymbol?: string;
  payTo: string;
  maxAmountRequired: string; // in 7-decimal stroops
  resource: string;
  description: string;
  suggestedExpiryLedger?: number;
}

export interface SignedPaymentPayload {
  x402Version: 2;
  scheme: "exact";
  protocol: "x402" | "mpp";
  network: "stellar:testnet" | "stellar:pubnet";
  payer: string; // OrbitGuard C-... Smart Account address
  agentPublicKeyHex: string;
  signedAuthEntryXdr: string;
  expirationLedger: number;
  amount: string;
  payTo: string;
  asset: string;
}

export interface SettlementResult {
  settled: boolean;
  txHash?: string;
  ledger?: number;
  explorerUrl?: string;
  firewallError?: {
    code: number | null;
    name: string;
    description: string;
    raw: string;
  };
}

export interface OrbitAgentClientConfig {
  orbitAccountId: string; // C-... Smart Account address
  agentSecret: string;    // Scoped Ed25519 session secret (S-...)
  rpcUrl?: string;
  networkPassphrase?: string;
  network?: "stellar:testnet" | "stellar:pubnet";
}

/**
 * SEP-43 & x402/MPP compatible Smart Account client for AI Agents.
 * Exposes the `C-...` OrbitGuard treasury as the payer address while signing
 * SorobanAuthorizationEntries using the agent's scoped Ed25519 session key.
 */
export class OrbitGuardAgentClient {
  public readonly address: string;
  public readonly agentPublicKeyHex: string;
  public readonly rpcServer: rpc.Server;
  public readonly networkPassphrase: string;
  public readonly network: "stellar:testnet" | "stellar:pubnet";
  private readonly agentKeypair: Keypair;

  constructor(cfg: OrbitAgentClientConfig) {
    this.address = cfg.orbitAccountId;
    this.agentKeypair = Keypair.fromSecret(cfg.agentSecret);
    this.agentPublicKeyHex = Buffer.from(this.agentKeypair.rawPublicKey()).toString("hex");
    this.rpcServer = new rpc.Server(cfg.rpcUrl ?? "https://soroban-testnet.stellar.org");
    this.networkPassphrase = cfg.networkPassphrase ?? Networks.TESTNET;
    this.network = cfg.network ?? "stellar:testnet";
  }

  /**
   * Signs an arbitrary `SorobanAuthorizationEntry` whose credentials target
   * the `C-...` OrbitGuard Smart Account using the Agent's Ed25519 session key.
   */
  public signSorobanAuthEntry(
    entry: xdr.SorobanAuthorizationEntry,
    validUntilLedgerSeq: number
  ): xdr.SorobanAuthorizationEntry {
    const creds = entry.credentials;
    if (creds.type !== "sorobanCredentialsAddress") {
      throw new Error("Expected sorobanCredentialsAddress on SorobanAuthorizationEntry");
    }

    const addrCreds = creds.address;

    const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
      new xdr.HashIdPreimageSorobanAuthorization({
        networkId: hash(Buffer.from(this.networkPassphrase)),
        nonce: addrCreds.nonce,
        signatureExpirationLedger: validUntilLedgerSeq,
        invocation: entry.rootInvocation,
      })
    );

    const payloadDigest = hash(Buffer.from(preimage.toXdr()));
    const rawSig = this.agentKeypair.sign(payloadDigest);

    // Matches `Vec<AccountEd25519Signature>` (`{ public_key: BytesN<32>, signature: BytesN<64> }`)
    // in `OrbitAccount::__check_auth` and standard Stellar SEP-43 auth entries.
    const sigScVal = xdr.ScVal.scvVec([
      xdr.ScVal.scvMap([
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol("public_key"),
          val: xdr.ScVal.scvBytes(this.agentKeypair.rawPublicKey()),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol("signature"),
          val: xdr.ScVal.scvBytes(rawSig),
        }),
      ]),
    ]);

    return new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: addrCreds.address,
          nonce: addrCreds.nonce,
          signatureExpirationLedger: validUntilLedgerSeq,
          signature: sigScVal,
        })
      ),
      rootInvocation: entry.rootInvocation,
    });
  }

  /**
   * SEP-43 compatible `signAuthEntry` adapter for drop-in use with `@x402/stellar`.
   */
  public async signAuthEntry(
    entryXdr: string,
    opts?: { validUntilLedgerSeq?: number }
  ): Promise<{ signedAuthEntry: string; signerAddress: string }> {
    const latestLedger =
      opts?.validUntilLedgerSeq ?? (await this.rpcServer.getLatestLedger()).sequence + 60;
    const parsed = xdr.SorobanAuthorizationEntry.fromXDR(entryXdr, "base64");
    const signed = this.signSorobanAuthEntry(parsed, latestLedger);
    return {
      signedAuthEntry: signed.toXDR("base64"),
      signerAddress: this.address,
    };
  }

  /**
   * Constructs and signs a `SorobanAuthorizationEntry` authorizing
   * `token.transfer(from: C-..., to: payTo, amount)` for an x402 or MPP challenge.
   */
  public async createSignedPaymentPayload(
    requirement: PaymentRequirement
  ): Promise<SignedPaymentPayload> {
    const baseLedger =
      requirement.suggestedExpiryLedger ??
      (await this.rpcServer.getLatestLedger()).sequence + 60;

    const nonceBuf = crypto.randomBytes(8);
    nonceBuf[0] &= 0x7f; // keep positive signed int64
    const nonce = nonceBuf.readBigInt64BE(0);

    const rootInvocation = new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(requirement.asset).toScAddress(),
          functionName: "transfer",
          args: [
            Address.fromString(this.address).toScVal(),
            Address.fromString(requirement.payTo).toScVal(),
            nativeToScVal(BigInt(requirement.maxAmountRequired), { type: "i128" }),
          ],
        })
      ),
      subInvocations: [],
    });

    const unsignedEntry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: Address.fromString(this.address).toScAddress(),
          nonce,
          signatureExpirationLedger: baseLedger,
          signature: xdr.ScVal.scvVoid(),
        })
      ),
      rootInvocation,
    });

    const signedEntry = this.signSorobanAuthEntry(unsignedEntry, baseLedger);

    return {
      x402Version: 2,
      scheme: "exact",
      protocol: requirement.protocol,
      network: this.network,
      payer: this.address,
      agentPublicKeyHex: this.agentPublicKeyHex,
      signedAuthEntryXdr: signedEntry.toXDR("base64"),
      expirationLedger: baseLedger,
      amount: requirement.maxAmountRequired,
      payTo: requirement.payTo,
      asset: requirement.asset,
    };
  }

  /**
   * Calls `OrbitAccount.check_spend_preflight` via read-only Soroban RPC simulation.
   */
  public async preflightCheck(requirement: PaymentRequirement): Promise<{
    allowed: boolean;
    reason?: { code: number | null; name: string; description: string };
  }> {
    const dummySource = new Account(
      "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
      "0"
    );
    const orbitContract = new Contract(this.address);
    const tx = new TransactionBuilder(dummySource, {
      fee: "100",
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(
        orbitContract.call(
          "check_spend_preflight",
          nativeToScVal(Buffer.from(this.agentPublicKeyHex, "hex"), { type: "bytes" }),
          Address.fromString(requirement.asset).toScVal(),
          Address.fromString(requirement.payTo).toScVal(),
          nativeToScVal(BigInt(requirement.maxAmountRequired), { type: "i128" })
        )
      )
      .setTimeout(30)
      .build();

    const sim = await this.rpcServer.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      const parsed = parseOrbitContractError(sim.error);
      return {
        allowed: false,
        reason: {
          code: parsed.code,
          name: parsed.name,
          description: parsed.description,
        },
      };
    }
    return { allowed: true };
  }

  /**
   * Wraps standard `fetch` to automatically negotiate HTTP `402 Payment Required`
   * responses using `PAYMENT-REQUIRED` / `PAYMENT-SIGNATURE` headers.
   */
  public async fetchWithPayment(
    input: string | URL,
    init?: RequestInit
  ): Promise<{
    response: Response;
    challenge?: PaymentRequirement;
    signedPayload?: SignedPaymentPayload;
    settlement?: SettlementResult;
  }> {
    const initialRes = await fetch(input, init);
    if (initialRes.status !== 402) {
      return { response: initialRes };
    }

    const reqHeader = initialRes.headers.get("payment-required");
    let challenge: PaymentRequirement;
    if (reqHeader) {
      challenge = JSON.parse(Buffer.from(reqHeader, "base64").toString("utf8"));
    } else {
      const body = (await initialRes.json()) as { paymentRequired: PaymentRequirement };
      challenge = body.paymentRequired;
    }

    const signedPayload = await this.createSignedPaymentPayload(challenge);
    const encodedSig = Buffer.from(JSON.stringify(signedPayload), "utf8").toString("base64");

    const retryHeaders = new Headers(init?.headers);
    retryHeaders.set("PAYMENT-SIGNATURE", encodedSig);
    if (challenge.protocol === "mpp") {
      retryHeaders.set("Authorization", `Payment ${encodedSig}`);
    }

    const paidRes = await fetch(input, {
      ...init,
      headers: retryHeaders,
    });

    let settlement: SettlementResult | undefined;
    const paymentResHeader = paidRes.headers.get("payment-response");
    if (paymentResHeader) {
      settlement = JSON.parse(Buffer.from(paymentResHeader, "base64").toString("utf8"));
    }

    return {
      response: paidRes,
      challenge,
      signedPayload,
      settlement,
    };
  }
}

/**
 * Verifies & settles an x402 / MPP `SignedPaymentPayload` on-chain via Soroban RPC.
 * Triggers `OrbitAccount::__check_auth` atomically during simulation & execution.
 */
export async function settleOrbitPayment(opts: {
  payload: SignedPaymentPayload;
  requirement: PaymentRequirement;
  facilitatorSecret: string;
  rpcUrl?: string;
  networkPassphrase?: string;
}): Promise<SettlementResult> {
  const rpcServer = new rpc.Server(opts.rpcUrl ?? "https://soroban-testnet.stellar.org");
  const networkPassphrase = opts.networkPassphrase ?? Networks.TESTNET;
  const facilitatorKp = Keypair.fromSecret(opts.facilitatorSecret);

  if (
    opts.payload.asset !== opts.requirement.asset ||
    opts.payload.payTo !== opts.requirement.payTo ||
    BigInt(opts.payload.amount) < BigInt(opts.requirement.maxAmountRequired)
  ) {
    return {
      settled: false,
      firewallError: {
        code: null,
        name: "InvalidPaymentTerms",
        description: "Signed payment payload does not satisfy the endpoint's 402 payment requirement.",
        raw: "Payment mismatch",
      },
    };
  }

  const authEntry = xdr.SorobanAuthorizationEntry.fromXDR(
    opts.payload.signedAuthEntryXdr,
    "base64"
  );

  const sourceAccount = await rpcServer.getAccount(facilitatorKp.publicKey());
  const tokenContract = new Contract(opts.requirement.asset);

  // Build InvokeHostFunctionOp with the agent's signed SorobanAuthorizationEntry attached
  const rawOp = tokenContract.call(
    "transfer",
    Address.fromString(opts.payload.payer).toScVal(),
    Address.fromString(opts.requirement.payTo).toScVal(),
    nativeToScVal(BigInt(opts.requirement.maxAmountRequired), { type: "i128" })
  );

  if (rawOp.body.type !== "invokeHostFunction") {
    throw new Error("Expected invokeHostFunction operation body");
  }
  const invokeOpXdr = rawOp.body.invokeHostFunctionOp;

  const tx = new TransactionBuilder(sourceAccount, {
    fee: "100000",
    networkPassphrase,
  })
    .addOperation(
      Operation.invokeHostFunction({
        func: invokeOpXdr.hostFunction,
        auth: [authEntry],
      })
    )
    .setTimeout(60)
    .build();

  // Simulate transaction (Soroban host executes `OrbitAccount::__check_auth` here!)
  const sim = await rpcServer.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    let parsed = parseOrbitContractError(sim.error);
    // Soroban host wraps custom `__check_auth` Err(...) values into `Error(Auth, InvalidAction)`.
    // Query `check_spend_preflight` on the same ledger to surface the exact OrbitError code (#1..#18).
    if (parsed.code === null && opts.payload.agentPublicKeyHex) {
      try {
        const dummy = new Account("GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", "0");
        const orbitContract = new Contract(opts.payload.payer);
        const diagTx = new TransactionBuilder(dummy, { fee: "100", networkPassphrase })
          .addOperation(
            orbitContract.call(
              "check_spend_preflight",
              nativeToScVal(Buffer.from(opts.payload.agentPublicKeyHex, "hex"), { type: "bytes" }),
              Address.fromString(opts.requirement.asset).toScVal(),
              Address.fromString(opts.requirement.payTo).toScVal(),
              nativeToScVal(BigInt(opts.requirement.maxAmountRequired), { type: "i128" })
            )
          )
          .setTimeout(30)
          .build();
        const diagSim = await rpcServer.simulateTransaction(diagTx);
        if (rpc.Api.isSimulationError(diagSim)) {
          const diagParsed = parseOrbitContractError(diagSim.error);
          if (diagParsed.code !== null) {
            parsed = { ...diagParsed, raw: `${sim.error} -> ${diagSim.error}` };
          }
        }
      } catch {
        // Keep top-level host error if diagnostic query fails
      }
    }
    return {
      settled: false,
      firewallError: parsed,
    };
  }

  const assembled = rpc.assembleTransaction(tx, sim).build();
  assembled.sign(facilitatorKp);

  const sendRes = await rpcServer.sendTransaction(assembled);
  if (sendRes.status === "ERROR") {
    return {
      settled: false,
      firewallError: parseOrbitContractError(
        sendRes.errorResult ? sendRes.errorResult.toXDR("base64") : "Transaction submission failed"
      ),
    };
  }

  // Poll for finality (~3-6s on Stellar)
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 1200));
    const txStatus = await rpcServer.getTransaction(sendRes.hash);
    if (txStatus.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      const isTestnet = networkPassphrase === Networks.TESTNET;
      return {
        settled: true,
        txHash: sendRes.hash,
        ledger: txStatus.ledger,
        explorerUrl: `https://stellar.expert/explorer/${isTestnet ? "testnet" : "public"}/tx/${sendRes.hash}`,
      };
    }
    if (txStatus.status === rpc.Api.GetTransactionStatus.FAILED) {
      return {
        settled: false,
        firewallError: {
          code: null,
          name: "OnChainTxFailed",
          description: `Transaction ${sendRes.hash} failed on-chain.`,
          raw: sendRes.hash,
        },
      };
    }
  }

  return {
    settled: false,
    firewallError: {
      code: null,
      name: "ConfirmationTimeout",
      description: `Timed out waiting for transaction ${sendRes.hash}`,
      raw: sendRes.hash,
    },
  };
}

export interface OrbitOnChainSnapshot {
  accountId: string;
  tokenId: string;
  latestLedger: number;
  treasuryBalanceStroops: string;
  config: {
    owner: string;
    paused: boolean;
    windowLedgers: number;
  };
  agentPolicy: {
    name: string;
    active: boolean;
    maxPerTx: string;
    dailyLimit: string;
    expiresAtLedger: number;
    allowDiscoveryMax: string;
  } | null;
  agentSpend: {
    windowStartLedger: number;
    spentInWindow: string;
    remainingInWindow: string;
    totalSpent: string;
    txCount: number;
  };
  allowedMerchants: string[];
  allowedTokens: string[];
}

export async function readOrbitAccountSnapshot(opts: {
  orbitAccountId: string;
  tokenId: string;
  agentPublicKeyHex: string;
  rpcUrl?: string;
  networkPassphrase?: string;
}): Promise<OrbitOnChainSnapshot> {
  const rpcServer = new rpc.Server(opts.rpcUrl ?? "https://soroban-testnet.stellar.org");
  const networkPassphrase = opts.networkPassphrase ?? Networks.TESTNET;
  const dummy = new Account("GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", "0");
  const orbit = new Contract(opts.orbitAccountId);
  const token = new Contract(opts.tokenId);
  const agentKeyVal = nativeToScVal(Buffer.from(opts.agentPublicKeyHex, "hex"), {
    type: "bytes",
  });

  async function query<T>(op: xdr.Operation): Promise<T> {
    const tx = new TransactionBuilder(dummy, { fee: "100", networkPassphrase })
      .addOperation(op)
      .setTimeout(30)
      .build();
    const sim = await rpcServer.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
      throw new Error(
        rpc.Api.isSimulationError(sim) ? sim.error : "Missing simulation result"
      );
    }
    return scValToNative(sim.result.retval) as T;
  }

  const [latest, balance, cfg, policy, spend, merchants, tokens] = await Promise.all([
    rpcServer.getLatestLedger(),
    query<bigint>(token.call("balance", Address.fromString(opts.orbitAccountId).toScVal())),
    query<{ owner: string; paused: boolean; window_ledgers: number }>(orbit.call("get_config")),
    query<{
      name: string;
      active: boolean;
      max_per_tx: bigint;
      daily_limit: bigint;
      expires_at_ledger: number;
      allow_discovery_max: bigint;
    } | null>(orbit.call("get_agent_policy", agentKeyVal)),
    query<{
      window_start_ledger: number;
      spent_in_window: bigint;
      remaining_in_window: bigint;
      total_spent: bigint;
      tx_count: bigint | number;
    }>(orbit.call("get_agent_spend", agentKeyVal)),
    query<string[]>(orbit.call("list_merchants")),
    query<string[]>(orbit.call("list_tokens")),
  ]);

  return {
    accountId: opts.orbitAccountId,
    tokenId: opts.tokenId,
    latestLedger: latest.sequence,
    treasuryBalanceStroops: balance.toString(),
    config: {
      owner: cfg.owner,
      paused: Boolean(cfg.paused),
      windowLedgers: Number(cfg.window_ledgers),
    },
    agentPolicy: policy
      ? {
          name: String(policy.name),
          active: Boolean(policy.active),
          maxPerTx: policy.max_per_tx.toString(),
          dailyLimit: policy.daily_limit.toString(),
          expiresAtLedger: Number(policy.expires_at_ledger),
          allowDiscoveryMax: policy.allow_discovery_max.toString(),
        }
      : null,
    agentSpend: {
      windowStartLedger: Number(spend.window_start_ledger),
      spentInWindow: spend.spent_in_window.toString(),
      remainingInWindow: spend.remaining_in_window.toString(),
      totalSpent: spend.total_spent.toString(),
      txCount: Number(spend.tx_count),
    },
    allowedMerchants: merchants.map(String),
    allowedTokens: tokens.map(String),
  };
}
