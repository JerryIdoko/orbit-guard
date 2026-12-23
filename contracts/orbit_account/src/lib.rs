#![no_std]

pub mod types;

use soroban_sdk::{
    auth::{Context, ContractContext, CustomAccountInterface},
    contract, contractimpl,
    crypto::Hash,
    symbol_short, token, Address, BytesN, Env, TryFromVal, Vec,
};

use crate::types::{
    AccountConfig, AccountEd25519Signature, AgentPaymentAuthorized, AgentPolicy, AgentSpendState,
    DataKey, OrbitError, DEFAULT_WINDOW_LEDGERS, TTL_EXTEND_TO, TTL_THRESHOLD,
};

#[contract]
pub struct OrbitAccount;

#[contractimpl]
impl OrbitAccount {
    /// Atomically initializes the OrbitGuard Smart Account with its root Owner
    /// (`G-...` classic wallet or `C-...` passkey/multisig account).
    pub fn __constructor(env: Env, owner: Address) {
        let config = AccountConfig {
            owner,
            paused: false,
            window_ledgers: DEFAULT_WINDOW_LEDGERS,
        };
        env.storage().instance().set(&DataKey::Config, &config);
        env.storage()
            .instance()
            .set(&DataKey::AgentList, &Vec::<BytesN<32>>::new(&env));
        env.storage()
            .instance()
            .set(&DataKey::MerchantList, &Vec::<Address>::new(&env));
        env.storage()
            .instance()
            .set(&DataKey::TokenList, &Vec::<Address>::new(&env));
        Self::bump_instance(&env);
    }

    // -------------------------------------------------------------------------
    // Owner Administration (Requires Root Owner Authorization)
    // -------------------------------------------------------------------------

    /// Registers or updates an AI Agent's scoped Ed25519 session key and spend policy.
    pub fn upsert_agent(
        env: Env,
        agent_key: BytesN<32>,
        policy: AgentPolicy,
    ) -> Result<(), OrbitError> {
        Self::require_owner(&env);
        if policy.max_per_tx <= 0
            || policy.daily_limit < policy.max_per_tx
            || policy.allow_discovery_max < 0
            || policy.allow_discovery_max > policy.max_per_tx
        {
            return Err(OrbitError::InvalidPolicyConfig);
        }

        env.storage()
            .persistent()
            .set(&DataKey::Agent(agent_key.clone()), &policy);
        env.storage().persistent().extend_ttl(
            &DataKey::Agent(agent_key.clone()),
            TTL_THRESHOLD,
            TTL_EXTEND_TO,
        );

        let mut agents: Vec<BytesN<32>> = env
            .storage()
            .instance()
            .get(&DataKey::AgentList)
            .unwrap_or_else(|| Vec::new(&env));
        if !agents.contains(&agent_key) {
            agents.push_back(agent_key.clone());
            env.storage().instance().set(&DataKey::AgentList, &agents);
        }

        if !env
            .storage()
            .persistent()
            .has(&DataKey::AgentSpend(agent_key.clone()))
        {
            let init_spend = AgentSpendState {
                window_start_ledger: env.ledger().sequence(),
                spent_in_window: 0,
                remaining_in_window: policy.daily_limit,
                total_spent: 0,
                tx_count: 0,
            };
            env.storage()
                .persistent()
                .set(&DataKey::AgentSpend(agent_key.clone()), &init_spend);
        }
        env.storage().persistent().extend_ttl(
            &DataKey::AgentSpend(agent_key),
            TTL_THRESHOLD,
            TTL_EXTEND_TO,
        );

        Self::bump_instance(&env);
        Ok(())
    }

    /// Immediately revokes an AI Agent's session key without deleting historical spend stats.
    pub fn revoke_agent(env: Env, agent_key: BytesN<32>) -> Result<(), OrbitError> {
        Self::require_owner(&env);
        let mut policy: AgentPolicy = env
            .storage()
            .persistent()
            .get(&DataKey::Agent(agent_key.clone()))
            .ok_or(OrbitError::UnknownAgentSigner)?;
        policy.active = false;
        env.storage()
            .persistent()
            .set(&DataKey::Agent(agent_key.clone()), &policy);
        env.storage()
            .persistent()
            .extend_ttl(&DataKey::Agent(agent_key), TTL_THRESHOLD, TTL_EXTEND_TO);
        Self::bump_instance(&env);
        Ok(())
    }

    /// Adds or removes a merchant recipient (`payTo` in x402 / MPP) from the allowlist.
    pub fn set_merchant(env: Env, merchant: Address, allowed: bool) {
        Self::require_owner(&env);
        env.storage()
            .persistent()
            .set(&DataKey::AllowedMerchant(merchant.clone()), &allowed);
        env.storage().persistent().extend_ttl(
            &DataKey::AllowedMerchant(merchant.clone()),
            TTL_THRESHOLD,
            TTL_EXTEND_TO,
        );

        let mut list: Vec<Address> = env
            .storage()
            .instance()
            .get(&DataKey::MerchantList)
            .unwrap_or_else(|| Vec::new(&env));
        if allowed && !list.contains(&merchant) {
            list.push_back(merchant);
            env.storage().instance().set(&DataKey::MerchantList, &list);
        } else if !allowed {
            if let Some(idx) = list.first_index_of(&merchant) {
                list.remove(idx);
                env.storage().instance().set(&DataKey::MerchantList, &list);
            }
        }
        Self::bump_instance(&env);
    }

    /// Adds or removes a SEP-41 token contract (e.g. USDC SAC or XLM SAC) that agents may spend.
    pub fn set_token(env: Env, token: Address, allowed: bool) {
        Self::require_owner(&env);
        env.storage()
            .persistent()
            .set(&DataKey::AllowedToken(token.clone()), &allowed);
        env.storage().persistent().extend_ttl(
            &DataKey::AllowedToken(token.clone()),
            TTL_THRESHOLD,
            TTL_EXTEND_TO,
        );

        let mut list: Vec<Address> = env
            .storage()
            .instance()
            .get(&DataKey::TokenList)
            .unwrap_or_else(|| Vec::new(&env));
        if allowed && !list.contains(&token) {
            list.push_back(token);
            env.storage().instance().set(&DataKey::TokenList, &list);
        } else if !allowed {
            if let Some(idx) = list.first_index_of(&token) {
                list.remove(idx);
                env.storage().instance().set(&DataKey::TokenList, &list);
            }
        }
        Self::bump_instance(&env);
    }

    /// Global emergency freeze switch for all delegated agent sessions.
    pub fn set_paused(env: Env, paused: bool) {
        let mut config = Self::require_owner(&env);
        config.paused = paused;
        env.storage().instance().set(&DataKey::Config, &config);
        Self::bump_instance(&env);
    }

    /// Updates the rolling budget window length in ledgers.
    pub fn set_window_ledgers(env: Env, window_ledgers: u32) -> Result<(), OrbitError> {
        let mut config = Self::require_owner(&env);
        if window_ledgers == 0 {
            return Err(OrbitError::InvalidPolicyConfig);
        }
        config.window_ledgers = window_ledgers;
        env.storage().instance().set(&DataKey::Config, &config);
        Self::bump_instance(&env);
        Ok(())
    }

    /// Allows the root Owner to directly withdraw or transfer funds from the Smart Account treasury.
    pub fn owner_transfer(env: Env, token: Address, to: Address, amount: i128) {
        Self::require_owner(&env);
        let client = token::Client::new(&env, &token);
        client.transfer(&env.current_contract_address(), &to, &amount);
        Self::bump_instance(&env);
    }

    // -------------------------------------------------------------------------
    // Read-Only Inspection & Agent Pre-Flight Diagnostics
    // -------------------------------------------------------------------------

    pub fn get_config(env: Env) -> AccountConfig {
        env.storage().instance().get(&DataKey::Config).unwrap()
    }

    pub fn get_agent_policy(env: Env, agent_key: BytesN<32>) -> Option<AgentPolicy> {
        env.storage().persistent().get(&DataKey::Agent(agent_key))
    }

    pub fn get_agent_spend(env: Env, agent_key: BytesN<32>) -> AgentSpendState {
        let config = Self::get_config(env.clone());
        let daily_limit = Self::get_agent_policy(env.clone(), agent_key.clone())
            .map(|p| p.daily_limit)
            .unwrap_or(0);
        let current_ledger = env.ledger().sequence();

        let mut state: AgentSpendState = env
            .storage()
            .persistent()
            .get(&DataKey::AgentSpend(agent_key))
            .unwrap_or(AgentSpendState {
                window_start_ledger: current_ledger,
                spent_in_window: 0,
                remaining_in_window: daily_limit,
                total_spent: 0,
                tx_count: 0,
            });

        if current_ledger >= state.window_start_ledger.saturating_add(config.window_ledgers) {
            state.window_start_ledger = current_ledger;
            state.spent_in_window = 0;
        }
        state.remaining_in_window = (daily_limit - state.spent_in_window).max(0);
        state
    }

    pub fn list_agents(env: Env) -> Vec<BytesN<32>> {
        env.storage()
            .instance()
            .get(&DataKey::AgentList)
            .unwrap_or_else(|| Vec::new(&env))
    }

    pub fn list_merchants(env: Env) -> Vec<Address> {
        env.storage()
            .instance()
            .get(&DataKey::MerchantList)
            .unwrap_or_else(|| Vec::new(&env))
    }

    pub fn list_tokens(env: Env) -> Vec<Address> {
        env.storage()
            .instance()
            .get(&DataKey::TokenList)
            .unwrap_or_else(|| Vec::new(&env))
    }

    pub fn is_merchant_allowed(env: Env, merchant: Address) -> bool {
        env.storage()
            .persistent()
            .get(&DataKey::AllowedMerchant(merchant))
            .unwrap_or(false)
    }

    pub fn is_token_allowed(env: Env, token: Address) -> bool {
        env.storage()
            .persistent()
            .get(&DataKey::AllowedToken(token))
            .unwrap_or(false)
    }

    /// Pre-flight check allowing an AI agent, MCP server, or dashboard to validate
    /// whether a proposed x402/MPP payment will pass `__check_auth` before signing.
    pub fn check_spend_preflight(
        env: Env,
        agent_key: BytesN<32>,
        token: Address,
        merchant: Address,
        amount: i128,
    ) -> Result<(), OrbitError> {
        let config = Self::get_config(env.clone());
        if config.paused {
            return Err(OrbitError::AccountPaused);
        }

        let policy: AgentPolicy = env
            .storage()
            .persistent()
            .get(&DataKey::Agent(agent_key.clone()))
            .ok_or(OrbitError::UnknownAgentSigner)?;

        let current_ledger = env.ledger().sequence();
        Self::validate_active_session(&policy, current_ledger)?;

        let _ = Self::validate_single_transfer(
            &env,
            &policy,
            &token,
            &env.current_contract_address(),
            &merchant,
            amount,
        )?;

        let spend = Self::get_agent_spend(env, agent_key);
        let next_window_spend = spend
            .spent_in_window
            .checked_add(amount)
            .ok_or(OrbitError::ExceedsDailyLimit)?;
        if next_window_spend > policy.daily_limit {
            return Err(OrbitError::ExceedsDailyLimit);
        }

        Ok(())
    }

    // -------------------------------------------------------------------------
    // Internal Helpers
    // -------------------------------------------------------------------------

    fn require_owner(env: &Env) -> AccountConfig {
        let config: AccountConfig = env.storage().instance().get(&DataKey::Config).unwrap();
        config.owner.require_auth();
        config
    }

    fn bump_instance(env: &Env) {
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    }

    fn validate_active_session(policy: &AgentPolicy, current_ledger: u32) -> Result<(), OrbitError> {
        if !policy.active {
            return Err(OrbitError::AgentRevoked);
        }
        if current_ledger > policy.expires_at_ledger {
            return Err(OrbitError::SessionExpired);
        }
        Ok(())
    }

    fn validate_single_transfer(
        env: &Env,
        policy: &AgentPolicy,
        token: &Address,
        from: &Address,
        merchant: &Address,
        amount: i128,
    ) -> Result<bool, OrbitError> {
        let self_addr = env.current_contract_address();
        if token == &self_addr {
            return Err(OrbitError::SelfCallForbidden);
        }
        if !Self::is_token_allowed(env.clone(), token.clone()) {
            return Err(OrbitError::TokenNotAllowed);
        }
        if from != &self_addr {
            return Err(OrbitError::InvalidSourceAccount);
        }
        if amount <= 0 {
            return Err(OrbitError::InvalidAmount);
        }

        let is_allowlisted = Self::is_merchant_allowed(env.clone(), merchant.clone());
        if is_allowlisted {
            if amount > policy.max_per_tx {
                return Err(OrbitError::ExceedsPerTxLimit);
            }
            Ok(false)
        } else if policy.allow_discovery_max > 0 {
            if amount > policy.allow_discovery_max {
                return Err(OrbitError::ExceedsDiscoveryLimit);
            }
            Ok(true)
        } else {
            Err(OrbitError::MerchantNotAllowed)
        }
    }
}

#[contractimpl]
impl CustomAccountInterface for OrbitAccount {
    type Signature = Vec<AccountEd25519Signature>;
    type Error = OrbitError;

    /// On-chain authorization firewall invoked automatically by the Soroban host whenever
    /// an x402 facilitator, MPP server, or relayer settles a transfer from this `C-...` account.
    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signatures: Vec<AccountEd25519Signature>,
        auth_contexts: Vec<Context>,
    ) -> Result<(), OrbitError> {
        let config: AccountConfig = env.storage().instance().get(&DataKey::Config).unwrap();
        if config.paused {
            return Err(OrbitError::AccountPaused);
        }

        // Enforce single scoped agent signature (prevents empty-sig or duplicate-sig tricks).
        if signatures.len() != 1 {
            return Err(OrbitError::InvalidSignatureCount);
        }
        let sig = signatures.get(0).unwrap();

        let policy: AgentPolicy = env
            .storage()
            .persistent()
            .get(&DataKey::Agent(sig.public_key.clone()))
            .ok_or(OrbitError::UnknownAgentSigner)?;

        let current_ledger = env.ledger().sequence();
        Self::validate_active_session(&policy, current_ledger)?;

        // Verify cryptographic Ed25519 signature over the Soroban auth payload digest.
        env.crypto().ed25519_verify(
            &sig.public_key,
            &signature_payload.into(),
            &sig.signature,
        );

        if auth_contexts.is_empty() {
            return Err(OrbitError::EmptyAuthContext);
        }

        // Load and normalize rolling ledger window state.
        let mut spend_state = Self::get_agent_spend(env.clone(), sig.public_key.clone());
        let mut batch_spend: i128 = 0;

        // Inspect EVERY context node in the authorization tree to block sub-call smuggling.
        for ctx in auth_contexts.iter() {
            let ContractContext {
                contract,
                fn_name,
                args,
            } = match ctx {
                Context::Contract(c) => c,
                Context::CreateContractHostFn(_) | Context::CreateContractWithCtorHostFn(_) => {
                    return Err(OrbitError::UnauthorizedHostFunction);
                }
            };

            if fn_name != symbol_short!("transfer") {
                return Err(OrbitError::FunctionNotAllowed);
            }
            if args.len() != 3 {
                return Err(OrbitError::MalformedTransferArgs);
            }

            let from = Address::try_from_val(&env, &args.get(0).unwrap())
                .map_err(|_| OrbitError::MalformedTransferArgs)?;
            let merchant = Address::try_from_val(&env, &args.get(1).unwrap())
                .map_err(|_| OrbitError::MalformedTransferArgs)?;
            let amount = i128::try_from_val(&env, &args.get(2).unwrap())
                .map_err(|_| OrbitError::MalformedTransferArgs)?;

            let is_discovery =
                Self::validate_single_transfer(&env, &policy, &contract, &from, &merchant, amount)?;

            batch_spend = batch_spend
                .checked_add(amount)
                .ok_or(OrbitError::ExceedsDailyLimit)?;

            let cumulative_in_window = spend_state
                .spent_in_window
                .checked_add(batch_spend)
                .ok_or(OrbitError::ExceedsDailyLimit)?;

            if cumulative_in_window > policy.daily_limit {
                return Err(OrbitError::ExceedsDailyLimit);
            }

            AgentPaymentAuthorized {
                agent_key: sig.public_key.clone(),
                merchant,
                token: contract,
                amount,
                spent_in_window: cumulative_in_window,
                is_discovery,
            }
            .publish(&env);
        }

        spend_state.spent_in_window = spend_state
            .spent_in_window
            .checked_add(batch_spend)
            .ok_or(OrbitError::ExceedsDailyLimit)?;
        spend_state.remaining_in_window = (policy.daily_limit - spend_state.spent_in_window).max(0);
        spend_state.total_spent = spend_state.total_spent.saturating_add(batch_spend);
        spend_state.tx_count = spend_state.tx_count.saturating_add(1);

        env.storage()
            .persistent()
            .set(&DataKey::AgentSpend(sig.public_key.clone()), &spend_state);
        env.storage().persistent().extend_ttl(
            &DataKey::AgentSpend(sig.public_key),
            TTL_THRESHOLD,
            TTL_EXTEND_TO,
        );
        Self::bump_instance(&env);

        Ok(())
    }
}

#[cfg(test)]
mod test;
