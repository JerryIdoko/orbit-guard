# OrbitGuard Operations, Alerting, Backup & Rollback Runbook

## 1. Service Health & Observability Endpoints

| Endpoint | Purpose | Expected Status | Cache Policy |
| :--- | :--- | :---: | :--- |
| `GET /api/health` | Fast container & config liveness check | `200 OK` | `no-store` |
| `GET /api/health?strict=1` | Deep readiness probe pinging Soroban RPC (`getLatestLedger`) | `200 OK` (`503` if RPC down) | `no-store` (10s internal RPC probe memo) |
| `GET /api/state` | Smart Account on-chain snapshot & policy telemetry | `200 OK` | `5s` server TTL cache + `s-maxage=3, stale-while-revalidate=10` (invalidated on any write/settlement) |
| `POST /api/telemetry` | Zero-cookie Core Web Vitals & client error boundary sink | `202 Accepted` | `no-store` |

### Emitted Vercel Custom Metrics (`@vercel/functions` `metric()`)
Query via `vercel metrics <name> --scope jerome-idoko-onoja-s-projects --project orbit-guard`:
- `orbit.payment.challenge` (`protocol`)
- `orbit.payment.settlement` (`outcome: settled | blocked`, `protocol`)
- `orbit.payment.duration_ms` (`protocol`)
- `orbit.policy.mutation` (`action`, `outcome`)
- `orbit.policy.duration_ms`
- `orbit.agent_run.invoked` (`outcome`, `protocol`)
- `orbit.agent_run.duration_ms`
- `orbit.errors.captured` (`env`, `source`)
- `orbit.web_vitals.{lcp,inp,cls,fcp,ttfb}` (`rating`)

---

## 2. Alert Thresholds

Configure uptime and observability alerts against the following thresholds:

1. **Uptime Failure (Critical — Page Immediately):**
   - `GET https://orbit-guard-sigma.vercel.app/api/health?strict=1` returns non-`200` or times out (`> 5s`) for **2 consecutive 60-second checks**.
2. **HTTP 5xx Spike (Critical):**
   - CDN or Function `httpStatus >= 500` exceeds **1% of requests (or >= 5 errors) over a 5-minute window**.
   - Check command: `vercel logs requests --scope jerome-idoko-onoja-s-projects --project orbit-guard --query 'httpStatus >= 500' --since 30m`
3. **Latency Regression (Warning):**
   - `orbit.payment.duration_ms` `p95 > 12,000ms` (2+ Stellar ledgers) or `/api/state` `p95 > 2,500ms` over 15 minutes.
4. **Rate-Limit / Abuse Surge (Warning):**
   - `httpStatus == 429` exceeds **50 responses/min** from a single IP prefix.

---

## 3. Emergency Rollback Procedures

### A. Instant Web Application Rollback (Vercel)
If a newly deployed frontend or API build introduces a regression:

```bash
# 1. List recent READY production deployments
vercel list orbit-guard --scope jerome-idoko-onoja-s-projects --status READY

# 2. Instantly roll back production alias to the previous known-good deployment ID
vercel rollback <PREVIOUS_DEPLOYMENT_ID_OR_URL> --scope jerome-idoko-onoja-s-projects --yes

# 3. Verify health immediately
curl -fsS https://orbit-guard-sigma.vercel.app/api/health?strict=1
```

### B. On-Chain Smart Account Emergency Freeze (Kill-Switch)
If an AI agent session key is suspected of compromise, freeze all delegated agent authorizations on-chain in ~5 seconds without moving treasury funds:

```bash
stellar contract invoke \
  --id "$NEXT_PUBLIC_ORBIT_ACCOUNT_ID" \
  --source-account orbit-owner \
  --network testnet \
  -- \
  set_paused \
  --paused true
```

---

## 4. State Backup Schedule & Restore Drill

OrbitGuard uses **Soroban persistent on-chain storage** as its primary source of truth (zero off-chain SQL user database). To protect against accidental policy/allowlist overwrites or facilitate migration to a newly deployed `OrbitAccount` contract instance:

- **Automated Backup Schedule:** Run `npm run ops:restore-drill` (or export snapshots via CI cron daily at `02:00 UTC`) to archive checksummed JSON snapshots of `AccountConfig`, `AllowedTokens`, `AllowedMerchants`, `AgentPolicies`, and cumulative `AgentSpendState` into encrypted object storage.
- **Restore Drill Verification Command:**
  ```bash
  npm run ops:restore-drill
  ```
  This script snapshots an `OrbitAccount` configuration, verifies SHA-256 snapshot integrity, simulates catastrophic state loss on a clean staging recovery target, replays the deterministic Soroban restoration operations (`set_token`, `set_merchant`, `upsert_agent`, `set_paused`), and asserts 100% post-restore state parity.

---

## 5. External Console Pre-Flight Sign-Off

- [ ] Spend caps and billing alerts configured on cloud/API/Vercel dashboards
- [ ] Uptime monitor & alert channel (Slack/PagerDuty/Email) connected to `https://orbit-guard-sigma.vercel.app/api/health?strict=1`
- [ ] Live state backup & restore drill (`npm run ops:restore-drill`) executed and verified against staging/Testnet
