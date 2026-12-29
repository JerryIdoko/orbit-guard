# OrbitGuard — Soroban Smart Account Spend Firewall for `x402` & `MPP` AI Agents

> Built for **Stellar Hacks: Full Orbit (2026)** · Live on **Stellar Testnet** · **Live Demo:** [https://orbit-guard-sigma.vercel.app/](https://orbit-guard-sigma.vercel.app/)

Autonomous AI agents paying HTTP `402 Payment Required` endpoints via **`x402`** and **`MPP` (Machine Payments Protocol)** face a critical custody flaw: giving an LLM agent a raw `G-...` secret key means a single prompt injection or malicious `402` paywall demanding `500 USDC` instead of `0.05 USDC` can drain the entire wallet.

**OrbitGuard** replaces the raw agent hot-wallet with a **Soroban Smart Account (`C-...`)** that enforces cryptographic spend guardrails directly inside Soroban's `__check_auth` host hook:

1. **Zero Root Key Exposure:** The human owner (`G-...` wallet or Passkey/Multisig `C-...`) holds root admin control and issues scoped **Ed25519 Agent Session Keys** with automatic ledger expiry and a 1-click emergency freeze.
2. **Drop-In SEP-43 / `x402` Compatibility:** `OrbitAccount::__check_auth` accepts standard `Vec<AccountEd25519Signature>` credentials—meaning `@stellar/stellar-sdk` and `@x402/stellar` auth-entry workflows settle seamlessly from the `C-...` treasury.
3. **Atomic On-Chain Firewall (`__check_auth`):** Every SEP-41 token `transfer` authorized by an agent session key is inspected atomically on-chain:
   - Strictly `transfer(from == C-Account, to, amount)` on approved SEP-41 token contracts (blocks `approve`, `burn`, self-calls, contract deployments, and multi-context sub-call smuggling).
   - **Allowlisted Merchants** (`payTo`) enforced against `max_per_tx`.
   - **Bounded Open-Web Discovery (`allow_discovery_max`):** Optionally permits agents to autonomously trial brand-new, un-allowlisted `x402`/`MPP` APIs on the open web up to a micro-cap (e.g. `0.25 XLM`) without risking larger funds.
   - **Rolling 24-Hour Ledger Window Budget (`daily_limit`):** Tracks cumulative window spend on-chain and resets automatically across 24h ledger windows (~17,280 ledgers).

---

## Live Stellar Testnet Deployment (Verifiable)

| Component | Identifier / Link |
| :--- | :--- |
| **Network** | Stellar Testnet (`Test SDF Network ; September 2015`) |
| **OrbitGuard Smart Account (`C-...`)** | [`CANFUXLJ74UQ5KHDEWMA6G7AWP3ORPMY55CJOTAEWEP2YRVFVHZ4NCV4`](https://stellar.expert/explorer/testnet/contract/CANFUXLJ74UQ5KHDEWMA6G7AWP3ORPMY55CJOTAEWEP2YRVFVHZ4NCV4) |
| **OrbitAccount WASM Hash** | `87a846aa08363eaf3ce1d491602cee638c346b41fad2f803cde155bc31630e3b` (15,769 bytes optimized) |
| **Settlement Token (Native XLM SAC)** | [`CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`](https://stellar.expert/explorer/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC) |
| **Owner Address (`G-...`)** | `GCPCWDEKKNMGTTUOHWIC433KMCZ3LKYN6VZUO3VDDTBGFKBXBT6YYAJG` |
| **Allowlisted Merchant (`payTo`)** | `GDPLLWZGVVGY5LY4JAV43D2XCILTJDTNCKFD4AVNE2NOSK73CIKT3G5T` |
| **Policy Configuration Tx (`set_merchant`)** | [`389423050e4a40e30b3db9de578832e9f7d9d2e14957104b112c5734d32e630b`](https://stellar.expert/explorer/testnet/tx/389423050e4a40e30b3db9de578832e9f7d9d2e14957104b112c5734d32e630b) |
| **Agent Session Registration Tx (`upsert_agent`)** | [`866608f42c7664079ba3b7c41cbfc031890550b088a64636926d0ee90c753395`](https://stellar.expert/explorer/testnet/tx/866608f42c7664079ba3b7c41cbfc031890550b088a64636926d0ee90c753395) |
| **Live `x402` v2 Allowlisted Settlement (`1.50 XLM`)** | [`531370c1bae966bca7c839ce684525b669dc18c089f4693b0287178c0d2a5ff0`](https://stellar.expert/explorer/testnet/tx/531370c1bae966bca7c839ce684525b669dc18c089f4693b0287178c0d2a5ff0) |
| **Live `MPP` Bounded Discovery Settlement (`0.10 XLM`)** | [`44aa405cd131512bf9d6d0d7e9f68fa3fc92d3eae031d4a0fafd1664f0f46561`](https://stellar.expert/explorer/testnet/tx/44aa405cd131512bf9d6d0d7e9f68fa3fc92d3eae031d4a0fafd1664f0f46561) |

---

## Architecture

```
Human Owner (Freighter / CLI) ──► OrbitAccount (C-...) ◄── Spend Policy & Allowlists
                                       ▲
                                       │ 7. Soroban host invokes __check_auth()
                                       │
Exa Search & Contents API ◄────┐       │
(Default Web Discovery &       │ 1. Discover x402/MPP APIs & screen merchant risk
 Merchant Reputation)          │       │
                               ▼       │
AI Agent / MCP Server (Scoped Key)     │
  │ 2. GET /api/paid/market-intel      │
  ▼                                    │
x402 / MPP Paid API Server             │
  │ 3. HTTP 402 + PAYMENT-REQUIRED     │
  ▼                                    │
OrbitGuardAgentClient                  │
  │ 4. Sign SorobanAuthorizationEntry  │
  │ 5. Retry + PAYMENT-SIGNATURE       │
  ▼                                    │
Facilitator / MPP Settlement ──────────┴─► 6. SEP-41 SAC transfer(C-..., Merchant, Amt)
```

### Repository Structure

- `contracts/orbit_account` — Rust Soroban Smart Account (`CustomAccountInterface` `__check_auth`), rolling ledger window spend tracker, pre-flight verifier (`check_spend_preflight`), and 5 unit/adversarial test suites.
- `packages/agent-sdk` (`@orbit-guard/agent-sdk`) — TypeScript library for constructing and signing `C-...` `SorobanAuthorizationEntry` payloads for `x402` v2 & `MPP`, pre-flight diagnostics, and on-chain settlement.
- `packages/mcp-server` (`@orbit-guard/mcp-server`) — Stdio JSON-RPC 2.0 **Model Context Protocol (MCP)** server exposing `orbit_discover_paid_apis` & `orbit_verify_merchant_domain` (**Exa** default open-web search & merchant reputation), `orbit_get_budget_status`, `orbit_preflight_payment`, and `orbit_fetch_paid_resource` to Claude, Cursor, and Antigravity agents.
- `apps/web` (`@orbit-guard/web`) — Next.js interactive Mission Control Dashboard & live HTTP `402` Agent Playground connected directly to Stellar Testnet.
- `evals/` — Automated LLM/MCP resilience and red-team prompt-injection suite testing token-budget truncation, SSRF blocking, secret/API-key redaction, and Exa discovery sandboxing.
- `scripts/deploy-testnet.sh` — 1-command automated Testnet deployer (provisions identities via Friendbot, deploys WASM, funds `C-...` treasury, configures policy, writes `.env.testnet`).
- `scripts/demo-cli.ts` — Headless end-to-end Testnet CLI runner verifying allowlisted `x402` settlement, bounded `MPP` discovery settlement, and on-chain rogue `402` rejection.

---

## Open-Web Discovery & Merchant Verification (Powered by Exa)

OrbitGuard uses **[Exa](https://exa.ai)** as its default web search and content extraction provider inside `@orbit-guard/mcp-server` to pair **off-chain open-web intelligence** with **on-chain Soroban `allow_discovery_max` spend caps**:

1. **`orbit_discover_paid_apis` (Exa Search API):** Lets autonomous agents discover `x402` and `MPP` machine-payable APIs and developer documentation across the open web with token-capped excerpts (`DEFAULT_SNIPPET_TOKEN_CAP = 600`), SSRF URL filtering, and `<untrusted_external_api_data>` XML prompt-injection sandboxing.
2. **`orbit_verify_merchant_domain` (Exa Contents & Search APIs):** Screens unknown merchant domains for TLS hygiene, documentation footprint, and external phishing/wallet-drainer warnings *before* the agent authorizes a Bounded Open-Web Discovery (`allow_discovery_max`) payment on Stellar.

### MCP Configuration (Claude Desktop / Cursor / Antigravity)

```json
{
  "mcpServers": {
    "orbit-guard": {
      "command": "node",
      "args": ["./packages/mcp-server/dist/index.js"],
      "env": {
        "ORBIT_ACCOUNT_ID": "CANFUXLJ74UQ5KHDEWMA6G7AWP3ORPMY55CJOTAEWEP2YRVFVHZ4NCV4",
        "ORBIT_TOKEN_SAC": "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
        "ORBIT_AGENT_SECRET_KEY": "S...SCOPED_SESSION_KEY_ONLY",
        "EXA_API_KEY": "YOUR_EXA_API_KEY"
      }
    }
  }
}
```

---

## Quickstart (Reproduce Locally in 3 Steps)

### Prerequisites
- Rust `1.84+` with `wasm32v1-none` target & `stellar` CLI `27+`
- Node.js `20+` & `npm`

### 1. Run Smart Contract Unit & Adversarial Auth Tests
```bash
cargo test
stellar contract build
```

### 2. Deploy a Fresh Instance to Stellar Testnet & Run Headless `x402`/`MPP` + MCP Demos
```bash
npm install
./scripts/deploy-testnet.sh
npm run demo:testnet
npm run test:mcp
```

### 3. Launch the Interactive Web Dashboard & Live HTTP 402 Playground
```bash
npm run dev
```
Open `http://localhost:3000` to execute live `x402` and `MPP` handshakes on Stellar Testnet, inspect signed `SorobanAuthorizationEntry` XDR payloads, toggle Merchant Allowlists, update daily/per-tx caps, and test the Emergency Freeze kill-switch.

---

## On-Chain `OrbitError` Firewall Codes

| Code | Variant | Trigger Condition |
| :---: | :--- | :--- |
| `#1` | `AccountPaused` | Owner activated the global emergency freeze switch. |
| `#3` | `UnknownAgentSigner` | Unregistered Ed25519 key attempted to authorize a transfer. |
| `#4` | `AgentRevoked` | Agent session key was revoked by owner. |
| `#5` | `SessionExpired` | Current Stellar ledger exceeds `expires_at_ledger`. |
| `#7` | `UnauthorizedHostFunction` | Agent attempted `CreateContractHostFn` deployment. |
| `#8` | `SelfCallForbidden` | Agent attempted privilege escalation by calling `OrbitAccount` itself. |
| `#9` | `TokenNotAllowed` | Transfer targets an unapproved token contract. |
| `#10` | `FunctionNotAllowed` | Non-`transfer` call (e.g. `approve` or arbitrary DeFi call) blocked. |
| `#14` | `MerchantNotAllowed` | Unlisted merchant blocked when `allow_discovery_max == 0`. |
| `#15` | `ExceedsDiscoveryLimit` | Unlisted merchant payment exceeds `allow_discovery_max`. |
| `#16` | `ExceedsPerTxLimit` | Allowlisted merchant payment exceeds `max_per_tx`. |
| `#17` | `ExceedsDailyLimit` | Cumulative spend exceeds 24h rolling `daily_limit`. |

## License
MIT
