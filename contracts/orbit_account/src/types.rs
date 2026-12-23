use soroban_sdk::{contracterror, contractevent, contracttype, Address, BytesN, String};

/// Default rolling budget window in ledgers (~24 hours at ~5s per Stellar ledger).
pub const DEFAULT_WINDOW_LEDGERS: u32 = 17_280;

/// Instance & persistent TTL extension constants (~30 days).
pub const TTL_THRESHOLD: u32 = 17_280 * 7;
pub const TTL_EXTEND_TO: u32 = 17_280 * 30;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum OrbitError {
    AccountPaused = 1,
    InvalidSignatureCount = 2,
    UnknownAgentSigner = 3,
    AgentRevoked = 4,
    SessionExpired = 5,
    EmptyAuthContext = 6,
    UnauthorizedHostFunction = 7,
    SelfCallForbidden = 8,
    TokenNotAllowed = 9,
    FunctionNotAllowed = 10,
    MalformedTransferArgs = 11,
    InvalidSourceAccount = 12,
    InvalidAmount = 13,
    MerchantNotAllowed = 14,
    ExceedsDiscoveryLimit = 15,
    ExceedsPerTxLimit = 16,
    ExceedsDailyLimit = 17,
    InvalidPolicyConfig = 18,
}

/// Standard SEP-43 / `@stellar/stellar-sdk` `authorizeEntry` Ed25519 signature item.
/// Matches `AccountEd25519Signature` XDR (`{ public_key: BytesN<32>, signature: BytesN<64> }`)
/// byte-for-byte so standard Stellar & `@x402/stellar` auth-entry tooling works natively.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AccountEd25519Signature {
    pub public_key: BytesN<32>,
    pub signature: BytesN<64>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AccountConfig {
    pub owner: Address,
    pub paused: bool,
    pub window_ledgers: u32,
}

/// Scoped spend policy attached to a delegated AI Agent Ed25519 session key.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentPolicy {
    /// Human-readable agent identifier (e.g. "research-agent-x402").
    pub name: String,
    /// Instant per-agent activation flag.
    pub active: bool,
    /// Maximum token units (7 decimals on Stellar SAC) per transfer to allowlisted merchants.
    pub max_per_tx: i128,
    /// Maximum cumulative token units across the rolling/fixed 24h ledger window.
    pub daily_limit: i128,
    /// Ledger sequence after which this agent session key automatically expires.
    pub expires_at_ledger: u32,
    /// Bounded open-web discovery cap: if > 0, allows paying un-allowlisted x402/MPP
    /// endpoints up to this micro-amount while still enforcing `daily_limit`.
    pub allow_discovery_max: i128,
}

/// On-chain telemetry & window budget tracking per Agent session key.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentSpendState {
    pub window_start_ledger: u32,
    pub spent_in_window: i128,
    pub remaining_in_window: i128,
    pub total_spent: i128,
    pub tx_count: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Config,
    Agent(BytesN<32>),
    AgentSpend(BytesN<32>),
    AgentList,
    AllowedMerchant(Address),
    MerchantList,
    AllowedToken(Address),
    TokenList,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentPaymentAuthorized {
    #[topic]
    pub agent_key: BytesN<32>,
    #[topic]
    pub merchant: Address,
    pub token: Address,
    pub amount: i128,
    pub spent_in_window: i128,
    pub is_discovery: bool,
}
