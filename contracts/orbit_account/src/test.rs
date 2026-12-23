use ed25519_dalek::{Signer, SigningKey};
use soroban_sdk::{
    auth::{Context, ContractContext, ContractExecutable, CreateContractHostFnContext},
    symbol_short,
    testutils::{Address as _, Ledger as _},
    token, vec, Address, BytesN, Env, IntoVal, String,
};

use crate::{
    types::{AccountEd25519Signature, AgentPolicy, OrbitError, DEFAULT_WINDOW_LEDGERS},
    OrbitAccount, OrbitAccountClient,
};

struct TestFixture<'a> {
    env: Env,
    owner: Address,
    token_admin: Address,
    usdc: Address,
    merchant_ok: Address,
    merchant_unknown: Address,
    account_addr: Address,
    client: OrbitAccountClient<'a>,
    agent_signing_key: SigningKey,
    agent_pubkey: BytesN<32>,
}

impl<'a> TestFixture<'a> {
    fn setup() -> Self {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().with_mut(|li| {
            li.sequence_number = 1_000;
        });

        let owner = Address::generate(&env);
        let token_admin = Address::generate(&env);
        let usdc_sac = env.register_stellar_asset_contract_v2(token_admin.clone());
        let usdc = usdc_sac.address();

        let merchant_ok = Address::generate(&env);
        let merchant_unknown = Address::generate(&env);

        let account_addr = env.register(OrbitAccount, (&owner,));
        let client = OrbitAccountClient::new(&env, &account_addr);

        // Fund Smart Account treasury with 1,000.0000000 USDC (7 decimals)
        token::StellarAssetClient::new(&env, &usdc).mint(&account_addr, &10_000_000_000);

        // Generate deterministic Ed25519 keypair for the AI Agent session key
        let agent_signing_key = SigningKey::from_bytes(&[7u8; 32]);
        let agent_pubkey = BytesN::from_array(&env, &agent_signing_key.verifying_key().to_bytes());

        // Configure token, merchant, and default agent policy:
        // max_per_tx = 1.00 USDC (10_000_000), daily_limit = 5.00 USDC (50_000_000),
        // allow_discovery_max = 0.05 USDC (500_000)
        client.set_token(&usdc, &true);
        client.set_merchant(&merchant_ok, &true);
        client.upsert_agent(
            &agent_pubkey,
            &AgentPolicy {
                name: String::from_str(&env, "alpha-research-agent"),
                active: true,
                max_per_tx: 10_000_000,
                daily_limit: 50_000_000,
                expires_at_ledger: 20_000,
                allow_discovery_max: 500_000,
            },
        );

        Self {
            env,
            owner,
            token_admin,
            usdc,
            merchant_ok,
            merchant_unknown,
            account_addr,
            client,
            agent_signing_key,
            agent_pubkey,
        }
    }

    fn sign_payload(
        &self,
        signing_key: &SigningKey,
        payload_bytes: &[u8; 32],
    ) -> soroban_sdk::Vec<AccountEd25519Signature> {
        let sig = signing_key.sign(payload_bytes);
        let pubkey = BytesN::from_array(&self.env, &signing_key.verifying_key().to_bytes());
        let sig_bytes = BytesN::from_array(&self.env, &sig.to_bytes());
        vec![
            &self.env,
            AccountEd25519Signature {
                public_key: pubkey,
                signature: sig_bytes,
            },
        ]
    }

    fn transfer_context(&self, token: &Address, from: &Address, to: &Address, amount: i128) -> Context {
        Context::Contract(ContractContext {
            contract: token.clone(),
            fn_name: symbol_short!("transfer"),
            args: (from.clone(), to.clone(), amount).into_val(&self.env),
        })
    }
}

#[test]
fn test_allowlisted_x402_payment_and_spend_tracking() {
    let f = TestFixture::setup();
    let payload_raw = [42u8; 32];
    let payload = BytesN::from_array(&f.env, &payload_raw);
    let sigs = f.sign_payload(&f.agent_signing_key, &payload_raw);

    // Pre-flight check passes
    assert!(f
        .client
        .try_check_spend_preflight(&f.agent_pubkey, &f.usdc, &f.merchant_ok, &7_500_000)
        .is_ok());

    let ctx = vec![
        &f.env,
        f.transfer_context(&f.usdc, &f.account_addr, &f.merchant_ok, 7_500_000),
    ];

    let res = f.env.try_invoke_contract_check_auth::<OrbitError>(
        &f.account_addr,
        &payload,
        sigs.into_val(&f.env),
        &ctx,
    );
    assert_eq!(res, Ok(()));

    let spend = f.client.get_agent_spend(&f.agent_pubkey);
    assert_eq!(spend.spent_in_window, 7_500_000);
    assert_eq!(spend.remaining_in_window, 42_500_000);
    assert_eq!(spend.total_spent, 7_500_000);
    assert_eq!(spend.tx_count, 1);
}

#[test]
fn test_bounded_discovery_vs_rogue_unlisted_merchant() {
    let f = TestFixture::setup();
    let payload_raw = [11u8; 32];
    let payload = BytesN::from_array(&f.env, &payload_raw);
    let sigs = f.sign_payload(&f.agent_signing_key, &payload_raw);

    // 1. Micro-payment (0.03 USDC <= 0.05 USDC discovery cap) to unknown x402 API succeeds!
    let micro_ctx = vec![
        &f.env,
        f.transfer_context(&f.usdc, &f.account_addr, &f.merchant_unknown, 300_000),
    ];
    assert_eq!(
        f.env.try_invoke_contract_check_auth::<OrbitError>(
            &f.account_addr,
            &payload,
            sigs.clone().into_val(&f.env),
            &micro_ctx,
        ),
        Ok(())
    );

    // 2. Larger payment (0.20 USDC > 0.05 USDC discovery cap) to unknown merchant is blocked!
    let over_discovery_ctx = vec![
        &f.env,
        f.transfer_context(&f.usdc, &f.account_addr, &f.merchant_unknown, 2_000_000),
    ];
    assert_eq!(
        f.env.try_invoke_contract_check_auth::<OrbitError>(
            &f.account_addr,
            &payload,
            sigs.clone().into_val(&f.env),
            &over_discovery_ctx,
        ),
        Err(Ok(OrbitError::ExceedsDiscoveryLimit))
    );

    // 3. Disabling discovery (`allow_discovery_max = 0`) blocks unknown merchant completely
    f.client.upsert_agent(
        &f.agent_pubkey,
        &AgentPolicy {
            name: String::from_str(&f.env, "strict-agent"),
            active: true,
            max_per_tx: 10_000_000,
            daily_limit: 50_000_000,
            expires_at_ledger: 20_000,
            allow_discovery_max: 0,
        },
    );
    assert_eq!(
        f.env.try_invoke_contract_check_auth::<OrbitError>(
            &f.account_addr,
            &payload,
            sigs.into_val(&f.env),
            &micro_ctx,
        ),
        Err(Ok(OrbitError::MerchantNotAllowed))
    );
}

#[test]
fn test_per_tx_cap_and_daily_window_rollover() {
    let f = TestFixture::setup();
    let payload_raw = [99u8; 32];
    let payload = BytesN::from_array(&f.env, &payload_raw);
    let sigs = f.sign_payload(&f.agent_signing_key, &payload_raw);

    // Rogue 402 server requesting 50.00 USDC (> 1.00 USDC max_per_tx) is rejected
    let rogue_ctx = vec![
        &f.env,
        f.transfer_context(&f.usdc, &f.account_addr, &f.merchant_ok, 500_000_000),
    ];
    assert_eq!(
        f.env.try_invoke_contract_check_auth::<OrbitError>(
            &f.account_addr,
            &payload,
            sigs.clone().into_val(&f.env),
            &rogue_ctx,
        ),
        Err(Ok(OrbitError::ExceedsPerTxLimit))
    );

    // Execute five 1.00 USDC payments (hitting 5.00 USDC daily_limit)
    let max_tx_ctx = vec![
        &f.env,
        f.transfer_context(&f.usdc, &f.account_addr, &f.merchant_ok, 10_000_000),
    ];
    for _ in 0..5 {
        assert_eq!(
            f.env.try_invoke_contract_check_auth::<OrbitError>(
                &f.account_addr,
                &payload,
                sigs.clone().into_val(&f.env),
                &max_tx_ctx,
            ),
            Ok(())
        );
    }

    // 6th payment in same 24h ledger window fails with ExceedsDailyLimit
    assert_eq!(
        f.env.try_invoke_contract_check_auth::<OrbitError>(
            &f.account_addr,
            &payload,
            sigs.clone().into_val(&f.env),
            &max_tx_ctx,
        ),
        Err(Ok(OrbitError::ExceedsDailyLimit))
    );

    // Advance ledger past 24h window -> daily quota automatically resets while preserving lifetime stats!
    f.env.ledger().with_mut(|li| {
        li.sequence_number += DEFAULT_WINDOW_LEDGERS;
    });
    let refreshed = f.client.get_agent_spend(&f.agent_pubkey);
    assert_eq!(refreshed.spent_in_window, 0);
    assert_eq!(refreshed.remaining_in_window, 50_000_000);
    assert_eq!(refreshed.total_spent, 50_000_000);

    assert_eq!(
        f.env.try_invoke_contract_check_auth::<OrbitError>(
            &f.account_addr,
            &payload,
            sigs.into_val(&f.env),
            &max_tx_ctx,
        ),
        Ok(())
    );
}

#[test]
fn test_adversarial_context_smuggling_and_privilege_escalation_blocked() {
    let f = TestFixture::setup();
    let payload_raw = [55u8; 32];
    let payload = BytesN::from_array(&f.env, &payload_raw);
    let sigs = f.sign_payload(&f.agent_signing_key, &payload_raw);

    // Attack 1: Bundle a legitimate 0.10 USDC transfer with a token `approve` call
    let approve_smuggle = vec![
        &f.env,
        f.transfer_context(&f.usdc, &f.account_addr, &f.merchant_ok, 1_000_000),
        Context::Contract(ContractContext {
            contract: f.usdc.clone(),
            fn_name: symbol_short!("approve"),
            args: (
                f.account_addr.clone(),
                f.merchant_unknown.clone(),
                9_000_000_000_i128,
                20_000_u32,
            )
                .into_val(&f.env),
        }),
    ];
    assert_eq!(
        f.env.try_invoke_contract_check_auth::<OrbitError>(
            &f.account_addr,
            &payload,
            sigs.clone().into_val(&f.env),
            &approve_smuggle,
        ),
        Err(Ok(OrbitError::FunctionNotAllowed))
    );
    // Verify atomic rollback: zero spend recorded from the first context!
    assert_eq!(f.client.get_agent_spend(&f.agent_pubkey).spent_in_window, 0);

    // Attack 2: Agent attempts to call OrbitAccount itself (self-call escalation)
    let self_call = vec![
        &f.env,
        f.transfer_context(&f.account_addr, &f.account_addr, &f.merchant_ok, 100),
    ];
    assert_eq!(
        f.env.try_invoke_contract_check_auth::<OrbitError>(
            &f.account_addr,
            &payload,
            sigs.clone().into_val(&f.env),
            &self_call,
        ),
        Err(Ok(OrbitError::SelfCallForbidden))
    );

    // Attack 3: Agent attempts CreateContractHostFn deployment on behalf of Smart Account
    let deploy_smuggle = vec![
        &f.env,
        Context::CreateContractHostFn(CreateContractHostFnContext {
            executable: ContractExecutable::Wasm(BytesN::from_array(&f.env, &[1u8; 32])),
            salt: BytesN::from_array(&f.env, &[2u8; 32]),
        }),
    ];
    assert_eq!(
        f.env.try_invoke_contract_check_auth::<OrbitError>(
            &f.account_addr,
            &payload,
            sigs.clone().into_val(&f.env),
            &deploy_smuggle,
        ),
        Err(Ok(OrbitError::UnauthorizedHostFunction))
    );

    // Attack 4: Unapproved token contract drain attempt
    let rogue_token = f
        .env
        .register_stellar_asset_contract_v2(f.token_admin.clone())
        .address();
    let bad_token_ctx = vec![
        &f.env,
        f.transfer_context(&rogue_token, &f.account_addr, &f.merchant_ok, 100_000),
    ];
    assert_eq!(
        f.env.try_invoke_contract_check_auth::<OrbitError>(
            &f.account_addr,
            &payload,
            sigs.into_val(&f.env),
            &bad_token_ctx,
        ),
        Err(Ok(OrbitError::TokenNotAllowed))
    );
}

#[test]
fn test_session_lifecycle_revocation_pause_expiry_and_owner_withdraw() {
    let f = TestFixture::setup();
    let payload_raw = [77u8; 32];
    let payload = BytesN::from_array(&f.env, &payload_raw);
    let sigs = f.sign_payload(&f.agent_signing_key, &payload_raw);
    let valid_ctx = vec![
        &f.env,
        f.transfer_context(&f.usdc, &f.account_addr, &f.merchant_ok, 1_000_000),
    ];

    // 1. Unknown signer key rejected
    let attacker_key = SigningKey::from_bytes(&[99u8; 32]);
    let attacker_sigs = f.sign_payload(&attacker_key, &payload_raw);
    assert_eq!(
        f.env.try_invoke_contract_check_auth::<OrbitError>(
            &f.account_addr,
            &payload,
            attacker_sigs.into_val(&f.env),
            &valid_ctx,
        ),
        Err(Ok(OrbitError::UnknownAgentSigner))
    );

    // 2. Global Emergency Freeze blocks active agent immediately
    f.client.set_paused(&true);
    assert_eq!(
        f.env.try_invoke_contract_check_auth::<OrbitError>(
            &f.account_addr,
            &payload,
            sigs.clone().into_val(&f.env),
            &valid_ctx,
        ),
        Err(Ok(OrbitError::AccountPaused))
    );
    f.client.set_paused(&false);

    // 3. Ledger expiration blocks session key automatically
    f.env.ledger().with_mut(|li| {
        li.sequence_number = 20_001;
    });
    assert_eq!(
        f.env.try_invoke_contract_check_auth::<OrbitError>(
            &f.account_addr,
            &payload,
            sigs.clone().into_val(&f.env),
            &valid_ctx,
        ),
        Err(Ok(OrbitError::SessionExpired))
    );

    // 4. Revoke agent blocks even if ledger is within expiry
    f.env.ledger().with_mut(|li| {
        li.sequence_number = 5_000;
    });
    f.client.revoke_agent(&f.agent_pubkey);
    assert_eq!(
        f.env.try_invoke_contract_check_auth::<OrbitError>(
            &f.account_addr,
            &payload,
            sigs.into_val(&f.env),
            &valid_ctx,
        ),
        Err(Ok(OrbitError::AgentRevoked))
    );

    // 5. Root Owner can still directly withdraw funds via `owner_transfer`
    let token_client = token::Client::new(&f.env, &f.usdc);
    assert_eq!(token_client.balance(&f.owner), 0);
    f.client.owner_transfer(&f.usdc, &f.owner, &25_000_000);
    assert_eq!(token_client.balance(&f.owner), 25_000_000);
}
