"use client";

import React, { useCallback, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import BentoSpotlight from "@/components/BentoSpotlight";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Copy,
  ExternalLink,
  Lock,
  Play,
  RefreshCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Unlock,
  Wallet,
  Zap,
} from "lucide-react";

interface OrbitSnapshot {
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

interface EndpointSpec {
  slug: string;
  title: string;
  badge: string;
  expectedOutcome: "approved" | "discovery" | "blocked";
  requirement: {
    protocol: "x402" | "mpp";
    payTo: string;
    maxAmountRequired: string;
    description: string;
    resource: string;
  };
}

interface ExecutionTrace {
  id: string;
  timestamp: string;
  slug: string;
  title: string;
  httpStatus: number;
  latencyMs: number;
  preflight: {
    allowed: boolean;
    reason?: { code: number | null; name: string; description: string };
  };
  challenge?: Record<string, unknown>;
  signedPayload?: {
    payer: string;
    agentPublicKeyHex: string;
    signedAuthEntryXdr: string;
    expirationLedger: number;
    amount: string;
    payTo: string;
    protocol: string;
  };
  settlement?: {
    settled: boolean;
    txHash?: string;
    ledger?: number;
    explorerUrl?: string;
    firewallError?: {
      code: number | null;
      name: string;
      description: string;
    };
  };
  responseBody?: Record<string, unknown>;
}

function stroopsToXlm(s: string | number | bigint): number {
  return Number(BigInt(s)) / 1e7;
}

function formatXlm(s: string | number | bigint): string {
  return stroopsToXlm(s).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  });
}

function xlmToStroops(xlmStr: string): string {
  const num = Number(xlmStr);
  if (!Number.isFinite(num) || num < 0) return "0";
  return Math.round(num * 1e7).toString();
}

function shortAddr(addr: string, chars = 6): string {
  if (!addr || addr.length <= chars * 2 + 3) return addr;
  return `${addr.slice(0, chars)}...${addr.slice(-chars)}`;
}

const BeforeAfterHero = dynamic(() => import("@/components/BeforeAfterHero"), {
  ssr: false,
});

export default function OrbitGuardDashboard() {
  const [snapshot, setSnapshot] = useState<OrbitSnapshot | null>(null);
  const [agentHex, setAgentHex] = useState<string>("");
  const [unlistedMerchant, setUnlistedMerchant] = useState<string>("");
  const [endpoints, setEndpoints] = useState<EndpointSpec[]>([]);
  const [loadingState, setLoadingState] = useState<boolean>(true);
  const [stateError, setStateError] = useState<string | null>(null);

  // Agent execution state
  const [runningSlug, setRunningSlug] = useState<string | null>(null);
  const [traces, setTraces] = useState<ExecutionTrace[]>([]);
  const [selectedTraceId, setSelectedTraceId] = useState<string | null>(null);

  // Policy editor state (in XLM)
  const [maxPerTxXlm, setMaxPerTxXlm] = useState<string>("5.00");
  const [dailyLimitXlm, setDailyLimitXlm] = useState<string>("25.00");
  const [discoveryMaxXlm, setDiscoveryMaxXlm] = useState<string>("0.25");
  const [agentActiveInput, setAgentActiveInput] = useState<boolean>(true);
  const [policyBusy, setPolicyBusy] = useState<string | null>(null);
  const [policyBanner, setPolicyBanner] = useState<{
    type: "ok" | "err";
    text: string;
    txUrl?: string;
  } | null>(null);

  // Optional Freighter connection & MCP copy state
  const [freighterAddr, setFreighterAddr] = useState<string | null>(null);
  const [copiedMcp, setCopiedMcp] = useState<boolean>(false);

  const fetchState = useCallback(async (syncForm = false, forceFresh = false) => {
    try {
      setLoadingState(true);
      const url = forceFresh ? "/api/state?fresh=1" : "/api/state";
      const res = await fetch(url, { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error ?? "Failed to read Soroban Testnet state");
      }
      setSnapshot(json.snapshot);
      setAgentHex(json.agentPublicKeyHex);
      setUnlistedMerchant(json.unlistedMerchant);
      setEndpoints(json.endpoints);
      setStateError(null);

      if (syncForm && json.snapshot?.agentPolicy) {
        const p = json.snapshot.agentPolicy;
        setMaxPerTxXlm(stroopsToXlm(p.maxPerTx).toString());
        setDailyLimitXlm(stroopsToXlm(p.dailyLimit).toString());
        setDiscoveryMaxXlm(stroopsToXlm(p.allowDiscoveryMax).toString());
        setAgentActiveInput(Boolean(p.active));
      }
    } catch (err) {
      setStateError(err instanceof Error ? err.message : "RPC connection failed");
    } finally {
      setLoadingState(false);
    }
  }, []);

  useEffect(() => {
    fetchState(true);
  }, [fetchState]);

  const connectFreighter = async () => {
    try {
      const freighter = await import("@stellar/freighter-api");
      const allowed = await freighter.requestAccess();
      if (allowed.error) {
        setPolicyBanner({ type: "err", text: `Freighter: ${allowed.error}` });
        return;
      }
      setFreighterAddr(allowed.address);
      setPolicyBanner({
        type: "ok",
        text: `Connected Freighter wallet ${shortAddr(allowed.address)}`,
      });
    } catch {
      setPolicyBanner({
        type: "err",
        text: "Freighter browser extension not detected. Judge Sandbox mode remains active for 1-click Testnet actions.",
      });
    }
  };

  const runScenario = async (slug: string) => {
    setRunningSlug(slug);
    try {
      const res = await fetch("/api/agent-run", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Orbit-Client": "orbit-dashboard",
        },
        body: JSON.stringify({ slug }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error ?? "Execution failed");
      }
      const trace: ExecutionTrace = {
        id: `${Date.now()}-${slug}`,
        timestamp: new Date().toLocaleTimeString(),
        ...data,
      };
      setTraces((prev) => [trace, ...prev]);
      setSelectedTraceId(trace.id);
      await fetchState(false);
    } catch (err) {
      setPolicyBanner({
        type: "err",
        text: err instanceof Error ? err.message : "Scenario failed",
      });
    } finally {
      setRunningSlug(null);
    }
  };

  const toggleEmergencyFreeze = async () => {
    if (!snapshot) return;
    const nextPaused = !snapshot.config.paused;
    setPolicyBusy("pause");
    setPolicyBanner(null);
    try {
      const res = await fetch("/api/policy", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Orbit-Client": "orbit-dashboard",
        },
        body: JSON.stringify({ action: "set_paused", paused: nextPaused }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to update pause state");
      setPolicyBanner({
        type: "ok",
        text: nextPaused
          ? "Emergency Freeze activated on-chain! All agent 402/MPP signatures will now reject with #1 AccountPaused."
          : "Smart Account unfrozen on-chain! Agent policies resumed.",
        txUrl: data.explorerUrl,
      });
      await fetchState(false);
    } catch (err) {
      setPolicyBanner({
        type: "err",
        text: err instanceof Error ? err.message : "Failed to toggle freeze",
      });
    } finally {
      setPolicyBusy(null);
    }
  };

  const savePolicyOnChain = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!snapshot?.agentPolicy) return;
    setPolicyBusy("policy");
    setPolicyBanner(null);
    try {
      const res = await fetch("/api/policy", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Orbit-Client": "orbit-dashboard",
        },
        body: JSON.stringify({
          action: "update_policy",
          name: snapshot.agentPolicy.name,
          active: agentActiveInput,
          maxPerTxStroops: xlmToStroops(maxPerTxXlm),
          dailyLimitStroops: xlmToStroops(dailyLimitXlm),
          allowDiscoveryMaxStroops: xlmToStroops(discoveryMaxXlm),
          expiresAtLedger: snapshot.agentPolicy.expiresAtLedger,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to update policy");
      setPolicyBanner({
        type: "ok",
        text: "Updated Agent Spend Policy on Stellar Testnet!",
        txUrl: data.explorerUrl,
      });
      await fetchState(true);
    } catch (err) {
      setPolicyBanner({
        type: "err",
        text: err instanceof Error ? err.message : "Policy update failed",
      });
    } finally {
      setPolicyBusy(null);
    }
  };

  const toggleUnlistedMerchant = async () => {
    if (!snapshot || !unlistedMerchant) return;
    const currentlyAllowed = snapshot.allowedMerchants.includes(unlistedMerchant);
    setPolicyBusy("merchant");
    setPolicyBanner(null);
    try {
      const res = await fetch("/api/policy", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Orbit-Client": "orbit-dashboard",
        },
        body: JSON.stringify({
          action: "set_merchant",
          merchant: unlistedMerchant,
          allowed: !currentlyAllowed,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Merchant update failed");
      setPolicyBanner({
        type: "ok",
        text: !currentlyAllowed
          ? `Allowlisted OpenMesh Merchant (${shortAddr(unlistedMerchant)}) on-chain! Re-run the 1.20 XLM MPP call to see it succeed.`
          : `Removed OpenMesh Merchant (${shortAddr(unlistedMerchant)}) from allowlist.`,
        txUrl: data.explorerUrl,
      });
      await fetchState(false);
    } catch (err) {
      setPolicyBanner({
        type: "err",
        text: err instanceof Error ? err.message : "Merchant update failed",
      });
    } finally {
      setPolicyBusy(null);
    }
  };

  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        "orbit-guard": {
          command: "node",
          args: ["./packages/mcp-server/dist/index.js"],
          env: {
            ORBIT_ACCOUNT_ID:
              snapshot?.accountId ??
              "CANFUXLJ74UQ5KHDEWMA6G7AWP3ORPMY55CJOTAEWEP2YRVFVHZ4NCV4",
            ORBIT_TOKEN_SAC:
              snapshot?.tokenId ??
              "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
            ORBIT_AGENT_SECRET_KEY: "S...SCOPED_SESSION_KEY_ONLY",
            EXA_API_KEY: "YOUR_EXA_API_KEY",
          },
        },
      },
    },
    null,
    2
  );

  const copyMcpConfig = async () => {
    try {
      await navigator.clipboard.writeText(mcpSnippet);
      setCopiedMcp(true);
      setTimeout(() => setCopiedMcp(false), 2000);
    } catch {
      // Clipboard fallback ignored
    }
  };

  const activeTrace =
    traces.find((t) => t.id === selectedTraceId) ?? traces[0] ?? null;

  const dailyLimitNum = snapshot?.agentPolicy
    ? stroopsToXlm(snapshot.agentPolicy.dailyLimit)
    : 25;
  const spentNum = snapshot ? stroopsToXlm(snapshot.agentSpend.spentInWindow) : 0;
  const spendPct =
    dailyLimitNum > 0 ? Math.min(100, (spentNum / dailyLimitNum) * 100) : 0;

  return (
    <div className="min-h-screen text-on-surface-dark">
      {/* 30% Structural Navigation Bar */}
      <header className="surface-nav backdrop-blur-md sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            {/* OrbitGuard brand mark */}
            <img
              src="/branding/orbitguard-mark.svg"
              alt=""
              width={44}
              height={44}
              className="h-11 w-11 shrink-0"
            />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl font-bold tracking-tight text-on-surface-dark">
                  OrbitGuard
                </h1>
                <span className="text-sm font-medium px-2.5 py-0.5 rounded-lg badge-brand">
                  Soroban Smart Account Firewall
                </span>
              </div>
              <p className="text-sm text-muted">
                Cryptographic <code className="text-brand-light">__check_auth</code>{" "}
                spend policies for{" "}
                <span className="text-on-surface-dark font-semibold">x402 v2</span> &{" "}
                <span className="text-on-surface-dark font-semibold">MPP</span> AI Agents
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {snapshot && (
              <a
                href={`https://stellar.expert/explorer/testnet/contract/${snapshot.accountId}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-2 text-sm px-3.5 py-2 rounded-xl btn-structural"
              >
                <span className="h-2.5 w-2.5 rounded-full bg-brand-accent" />
                <span>Testnet</span>
                <code className="font-mono text-brand-light">
                  {shortAddr(snapshot.accountId)}
                </code>
                <ExternalLink className="w-4 h-4 text-brand-light" />
              </a>
            )}

            <button
              onClick={() => fetchState(false, true)}
              disabled={loadingState}
              className="inline-flex items-center gap-1.5 text-sm px-3.5 py-2 rounded-xl btn-structural disabled:opacity-50"
              title="Refresh live Soroban RPC state"
            >
              <RefreshCw
                className={`w-4 h-4 text-brand-light ${
                  loadingState ? "animate-spin" : ""
                }`}
              />
              Sync RPC
            </button>

            <button
              onClick={connectFreighter}
              className="inline-flex items-center gap-1.5 text-sm px-4 py-2 rounded-xl btn-brand"
            >
              <Wallet className="w-4 h-4" />
              {freighterAddr ? shortAddr(freighterAddr) : "Freighter / Sandbox"}
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        {/* Status Banners: outer 20px (rounded-banner) - 12px (p-3) = inner 8px (rounded-lg) */}
        {stateError && (
          <div className="rounded-banner p-3 surface-panel-tinted flex items-center gap-3 text-sm">
            <AlertTriangle className="w-5 h-5 text-brand-accent shrink-0" />
            <span>{stateError}</span>
          </div>
        )}

        {policyBanner && (
          <div className="rounded-banner p-3 surface-panel-tinted flex flex-wrap items-center justify-between gap-3 text-sm">
            <div className="flex items-center gap-2.5">
              {policyBanner.type === "ok" ? (
                <CheckCircle2 className="w-5 h-5 text-brand-accent shrink-0" />
              ) : (
                <AlertTriangle className="w-5 h-5 text-brand-light shrink-0" />
              )}
              <span>{policyBanner.text}</span>
            </div>
            {policyBanner.txUrl && (
              <a
                href={policyBanner.txUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-lg btn-accent"
              >
                Verify Tx on Stellar Expert <ExternalLink className="w-4 h-4" />
              </a>
            )}
          </div>
        )}

        {/* Centerpiece Signature Effect: Draggable Before/After Threat Comparison Hero */}
        <BeforeAfterHero
          treasuryDisplay={
            snapshot ? `${formatXlm(snapshot.treasuryBalanceStroops)} XLM` : "246.90 XLM"
          }
          maxPerTxDisplay={
            snapshot?.agentPolicy ? `${formatXlm(snapshot.agentPolicy.maxPerTx)} XLM` : "5.00 XLM"
          }
        />

        {/* Top 4 KPI Telemetry Cards: outer 24px (rounded-kpi) - 16px (p-4) = inner 8px (rounded-lg) */}
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <BentoSpotlight className="rounded-kpi p-4 surface-panel flex flex-col justify-between">
            <div className="flex items-center justify-between text-sm text-muted mb-2">
              <span>Smart Account Treasury</span>
              <span className="font-mono px-2 py-0.5 rounded-lg badge-brand">
                SEP-41
              </span>
            </div>
            <div className="text-2xl font-bold text-on-surface-dark">
              {snapshot ? (
                `${formatXlm(snapshot.treasuryBalanceStroops)} XLM`
              ) : (
                <span
                  aria-hidden="true"
                  className="inline-block h-7 w-36 rounded-lg surface-nested animate-pulse"
                />
              )}
            </div>
            <div className="mt-2 text-sm text-muted font-mono truncate">
              {snapshot ? (
                snapshot.accountId
              ) : (
                <span
                  aria-hidden="true"
                  className="inline-block h-4 w-48 rounded-lg surface-nested animate-pulse"
                />
              )}
            </div>
          </BentoSpotlight>

          <BentoSpotlight className="rounded-kpi p-4 surface-panel flex flex-col justify-between">
            <div className="flex items-center justify-between text-sm text-muted mb-2">
              <span>24h Rolling Spend</span>
              <span className="text-brand-light font-medium">
                {snapshot ? (
                  `${snapshot.agentSpend.txCount} txs`
                ) : (
                  <span
                    aria-hidden="true"
                    className="inline-block h-4 w-12 rounded-lg surface-nested animate-pulse"
                  />
                )}
              </span>
            </div>
            <div className="text-xl font-bold text-on-surface-dark">
              {snapshot ? (
                `${formatXlm(snapshot.agentSpend.spentInWindow)} / ${
                  snapshot.agentPolicy
                    ? formatXlm(snapshot.agentPolicy.dailyLimit)
                    : "0"
                } XLM`
              ) : (
                <span
                  aria-hidden="true"
                  className="inline-block h-7 w-40 rounded-lg surface-nested animate-pulse"
                />
              )}
            </div>
            <div className="mt-3 w-full h-2.5 rounded-lg bg-surface-dark overflow-hidden border divider-structural">
              <div
                className="h-full rounded-lg bg-brand-main transition-all duration-500"
                style={{ width: `${spendPct}%` }}
              />
            </div>
          </BentoSpotlight>

          <BentoSpotlight className="rounded-kpi p-4 surface-panel flex flex-col justify-between">
            <div className="flex items-center justify-between text-sm text-muted mb-2">
              <span>Agent Session</span>
              <span
                className={`px-2.5 py-0.5 rounded-lg text-sm font-semibold ${
                  snapshot?.agentPolicy?.active
                    ? "badge-solid-brand"
                    : "badge-brand"
                }`}
              >
                {snapshot?.agentPolicy?.active ? "ACTIVE" : "REVOKED"}
              </span>
            </div>
            <div className="text-lg font-bold text-on-surface-dark truncate">
              {snapshot?.agentPolicy?.name ?? "alpha-research-agent"}
            </div>
            <div className="mt-2 text-sm text-muted font-mono truncate">
              {agentHex ? (
                `Ed25519: ${shortAddr(agentHex, 7)}`
              ) : (
                <span
                  aria-hidden="true"
                  className="inline-block h-4 w-40 rounded-lg surface-nested animate-pulse"
                />
              )}
            </div>
          </BentoSpotlight>

          <BentoSpotlight className="rounded-kpi p-4 surface-panel-tinted flex flex-col justify-between">
            <div className="flex items-center justify-between text-sm">
              <span className="text-on-brand-dark">Firewall Kill-Switch</span>
              <span className="inline-flex items-center gap-1 font-semibold text-brand-accent">
                {snapshot?.config.paused ? (
                  <>
                    <Lock className="w-4 h-4" /> FROZEN
                  </>
                ) : (
                  <>
                    <ShieldCheck className="w-4 h-4" /> ARMED
                  </>
                )}
              </span>
            </div>
            <button
              onClick={toggleEmergencyFreeze}
              disabled={!snapshot || policyBusy !== null}
              className={`mt-3 w-full py-2.5 px-3 rounded-lg text-sm flex items-center justify-center gap-2 disabled:opacity-50 ${
                snapshot?.config.paused ? "btn-accent" : "btn-structural"
              }`}
            >
              {policyBusy === "pause" ? (
                <RefreshCw className="w-4 h-4 animate-spin" />
              ) : snapshot?.config.paused ? (
                <Unlock className="w-4 h-4" />
              ) : (
                <Lock className="w-4 h-4 text-brand-light" />
              )}
              {snapshot?.config.paused
                ? "Unfreeze Treasury"
                : "Emergency Freeze"}
            </button>
          </BentoSpotlight>
        </section>

        {/* Main Two-Column Console */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left Column (7 cols): Live HTTP 402 Agent Execution Playground */}
          <section className="lg:col-span-7 space-y-6">
            {/* Outer Panel: 32px (rounded-panel) - 16px (p-4) = Inner Cards 16px (rounded-2xl) */}
            <div className="rounded-panel p-4 surface-panel space-y-4">
              <div className="px-1 pt-1">
                <h2 className="text-lg font-bold text-on-surface-dark flex items-center gap-2">
                  <Zap className="w-5 h-5 text-brand-accent" />
                  Live HTTP 402 Agent Execution Playground
                </h2>
                <p className="text-sm text-muted mt-1">
                  Trigger real HTTP{" "}
                  <code className="text-on-surface-dark font-mono">
                    402 Payment Required
                  </code>{" "}
                  handshakes settled or blocked live by Soroban{" "}
                  <code className="text-brand-light font-mono">__check_auth</code>{" "}
                  on Stellar Testnet.
                </p>
              </div>

              {/* Nested Scenario Cards: outer 16px (rounded-2xl) - 8px (p-2) = inner controls 8px (rounded-lg) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {loadingState && endpoints.length === 0
                  ? [0, 1, 2, 3].map((idx) => (
                      <div
                        key={idx}
                        aria-hidden="true"
                        className="h-44 rounded-2xl surface-nested animate-pulse"
                      />
                    ))
                  : null}
                {endpoints.map((ep, idx) => {
                  const isRunning = runningSlug === ep.slug;
                  const isUnlistedAllowed =
                    Boolean(unlistedMerchant) &&
                    ep.requirement.payTo === unlistedMerchant &&
                    Boolean(snapshot?.allowedMerchants.includes(unlistedMerchant));
                  const isAttack =
                    ep.expectedOutcome === "blocked" && !isUnlistedAllowed;
                  const isPrimaryDemo = idx === 0;

                  return (
                    <BentoSpotlight
                      key={ep.slug}
                      className="rounded-2xl p-2 surface-nested-interactive flex flex-col justify-between"
                    >
                      <div className="p-2">
                        <div className="flex items-center justify-between gap-2 mb-2">
                          <span
                            className={`text-sm font-semibold px-2.5 py-0.5 rounded-lg ${
                              isAttack
                                ? "badge-brand"
                                : ep.expectedOutcome === "discovery"
                                ? "badge-solid-light"
                                : "badge-solid-brand"
                            }`}
                          >
                            {ep.badge}
                          </span>
                        </div>
                        <h3 className="text-base font-bold text-on-surface-dark">
                          {ep.title}
                        </h3>
                        <p className="text-sm text-muted mt-1">
                          {ep.requirement.description}
                        </p>
                      </div>

                      <div className="mt-2 p-2 border-t divider-structural flex items-center justify-between gap-2">
                        <span className="text-sm font-mono text-muted">
                          payTo: {shortAddr(ep.requirement.payTo, 4)}
                        </span>
                        <button
                          onClick={() => runScenario(ep.slug)}
                          disabled={runningSlug !== null}
                          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-sm disabled:opacity-50 ${
                            isPrimaryDemo ? "btn-accent" : "btn-brand"
                          }`}
                        >
                          {isRunning ? (
                            <>
                              <RefreshCw className="w-4 h-4 animate-spin" />
                              Settling...
                            </>
                          ) : (
                            <>
                              <Play className="w-4 h-4" />
                              Run 402 Call
                            </>
                          )}
                        </button>
                      </div>
                    </BentoSpotlight>
                  );
                })}
              </div>
            </div>

            {/* Deep Protocol & Soroban Auth-Entry Inspector: 32px (rounded-panel) - 16px (p-4) = 16px (rounded-2xl) */}
            <div className="rounded-panel p-4 surface-panel-tinted space-y-4">
              <div className="px-1 pt-1 flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-lg font-bold text-on-brand-dark flex items-center gap-2">
                  <Terminal className="w-5 h-5 text-brand-accent" />
                  HTTP 402 & Soroban Auth-Entry Inspector
                </h2>
                {traces.length > 1 && (
                  <div className="flex items-center gap-2 overflow-x-auto">
                    {traces.slice(0, 4).map((t) => {
                      const isActive = activeTrace?.id === t.id;
                      return (
                        <button
                          key={t.id}
                          onClick={() => setSelectedTraceId(t.id)}
                          className={`text-sm px-3 py-1 rounded-2xl font-medium transition ${
                            isActive ? "btn-accent" : "btn-structural"
                          }`}
                        >
                          {t.timestamp} · {t.httpStatus}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {!activeTrace ? (
                <div className="rounded-2xl p-6 surface-nested text-center">
                  <Sparkles className="w-6 h-6 text-brand-accent mx-auto mb-2" />
                  <p className="text-base text-on-surface-dark font-semibold">
                    Select any scenario above to execute a live HTTP 402 handshake
                  </p>
                  <p className="text-sm text-muted mt-1">
                    Inspects the 402 challenge headers, signed{" "}
                    <code className="text-brand-light font-mono">
                      SorobanAuthorizationEntry
                    </code>{" "}
                    XDR, and on-chain{" "}
                    <code className="text-brand-light font-mono">
                      __check_auth
                    </code>{" "}
                    verdict.
                  </p>
                </div>
              ) : (
                <div className="space-y-4 text-sm">
                  {/* Verdict Card: outer 16px (rounded-2xl) - 8px (p-2) = inner button 8px (rounded-lg) */}
                  <div className="rounded-2xl p-2 surface-nested flex flex-wrap items-center justify-between gap-3">
                    <div className="p-2 flex items-start gap-3">
                      {activeTrace.settlement?.settled ? (
                        <ShieldCheck className="w-6 h-6 text-brand-main shrink-0 mt-0.5" />
                      ) : (
                        <ShieldAlert className="w-6 h-6 text-brand-accent shrink-0 mt-0.5" />
                      )}
                      <div>
                        <div className="font-bold text-base text-on-surface-dark">
                          {activeTrace.settlement?.settled
                            ? `HTTP 200 OK: Settled on Stellar Testnet (${activeTrace.latencyMs}ms)`
                            : `HTTP 402 Blocked: Rejected by Soroban __check_auth (${activeTrace.settlement?.firewallError?.name})`}
                        </div>
                        <p className="text-muted mt-1">
                          {activeTrace.settlement?.settled
                            ? `Authorized ${formatXlm(
                                activeTrace.signedPayload?.amount ?? "0"
                              )} XLM transfer from ${shortAddr(
                                activeTrace.signedPayload?.payer ?? ""
                              )} in ledger #${activeTrace.settlement.ledger}.`
                            : `${
                                activeTrace.settlement?.firewallError
                                  ?.description ??
                                "On-chain policy check blocked unauthorized spend."
                              } (0.00 XLM lost even though agent signed the auth entry!)`}
                        </p>
                      </div>
                    </div>

                    {activeTrace.settlement?.explorerUrl && (
                      <div className="p-2">
                        <a
                          href={activeTrace.settlement.explorerUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg btn-accent"
                        >
                          Stellar Expert Tx <ExternalLink className="w-4 h-4" />
                        </a>
                      </div>
                    )}
                  </div>

                  {/* 2-Column Trace Breakdown: 16px (rounded-2xl) children inside 32px / p-4 panel */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="rounded-2xl p-4 surface-nested">
                      <div className="text-sm font-bold text-brand-light mb-2">
                        1. Signed Soroban Auth Entry (
                        {activeTrace.signedPayload?.protocol.toUpperCase()})
                      </div>
                      <div className="space-y-1 font-mono text-sm text-on-surface-dark">
                        <div>
                          Payer:{" "}
                          {shortAddr(activeTrace.signedPayload?.payer ?? "", 7)}
                        </div>
                        <div>
                          Agent:{" "}
                          {shortAddr(
                            activeTrace.signedPayload?.agentPublicKeyHex ?? "",
                            7
                          )}
                        </div>
                        <div>
                          Expiry: #{activeTrace.signedPayload?.expirationLedger}
                        </div>
                        <div className="pt-1.5 text-muted break-all">
                          XDR:{" "}
                          {activeTrace.signedPayload?.signedAuthEntryXdr.slice(
                            0,
                            78
                          )}
                          ...
                        </div>
                      </div>
                    </div>

                    <div className="rounded-2xl p-4 surface-nested">
                      <div className="text-sm font-bold text-brand-light mb-2">
                        2. Response Payload / Firewall Diagnostic
                      </div>
                      <pre
                        tabIndex={0}
                        aria-label="HTTP 402 JSON response payload"
                        className="font-mono text-sm text-on-surface-dark whitespace-pre-wrap break-all max-h-36 overflow-y-auto"
                      >
                        {JSON.stringify(activeTrace.responseBody, null, 2)}
                      </pre>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* Right Column (5 cols): Policy Configurator, Allowlist & MCP Config */}
          <section className="lg:col-span-5 space-y-6">
            {/* Spend Policy Panel: 32px (rounded-panel) - 16px (p-4) = 16px (rounded-2xl) controls */}
            <div className="rounded-panel p-4 surface-panel space-y-4">
              <div className="px-1 pt-1">
                <h2 className="text-lg font-bold text-on-surface-dark flex items-center gap-2">
                  <Activity className="w-5 h-5 text-brand-main" />
                  On-Chain Spend Policy Firewall
                </h2>
                <p className="text-sm text-muted mt-1">
                  Enforced inside{" "}
                  <code className="text-brand-light font-mono">
                    OrbitAccount::__check_auth
                  </code>{" "}
                  on every SAC transfer.
                </p>
              </div>

              <form onSubmit={savePolicyOnChain} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="max-per-tx-input"
                      className="block text-sm font-medium text-on-surface-dark mb-1.5"
                    >
                      Max Per-Tx Cap (XLM)
                    </label>
                    <input
                      id="max-per-tx-input"
                      type="number"
                      step="0.01"
                      min="0.01"
                      value={maxPerTxXlm}
                      onChange={(e) => setMaxPerTxXlm(e.target.value)}
                      className="w-full rounded-2xl surface-input px-3.5 py-2.5 text-base"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="daily-limit-input"
                      className="block text-sm font-medium text-on-surface-dark mb-1.5"
                    >
                      24h Rolling Limit (XLM)
                    </label>
                    <input
                      id="daily-limit-input"
                      type="number"
                      step="0.1"
                      min="0.01"
                      value={dailyLimitXlm}
                      onChange={(e) => setDailyLimitXlm(e.target.value)}
                      className="w-full rounded-2xl surface-input px-3.5 py-2.5 text-base"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="discovery-max-input"
                    className="block text-sm font-medium text-on-surface-dark mb-1.5"
                  >
                    Bounded Open-Web Discovery Cap (XLM){" "}
                    <span className="text-muted">(0 = strict allowlist)</span>
                  </label>
                  <input
                    id="discovery-max-input"
                    type="number"
                    step="0.01"
                    min="0"
                    value={discoveryMaxXlm}
                    onChange={(e) => setDiscoveryMaxXlm(e.target.value)}
                    className="w-full rounded-2xl surface-input px-3.5 py-2.5 text-base"
                  />
                </div>

                <label className="flex items-center justify-between rounded-2xl p-3.5 surface-nested cursor-pointer gap-3">
                  <div>
                    <div className="text-base font-semibold text-on-surface-dark">
                      Agent Session Key Enabled
                    </div>
                    <div className="text-sm text-muted">
                      Uncheck to revoke session key (#4 AgentRevoked) on-chain
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={agentActiveInput}
                    onChange={(e) => setAgentActiveInput(e.target.checked)}
                    className="h-5 w-5 accent-brand-accent shrink-0"
                  />
                </label>

                {/* Primary 10% High-Signal Accent CTA */}
                <button
                  type="submit"
                  disabled={policyBusy !== null || !snapshot}
                  className="w-full py-3 px-4 rounded-2xl text-base btn-accent disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {policyBusy === "policy" && (
                    <RefreshCw className="w-4 h-4 animate-spin" />
                  )}
                  Commit Policy Update to Stellar Testnet
                </button>
              </form>
            </div>

            {/* Merchant Allowlist Firewall: 32px (rounded-panel) - 16px (p-4) = 16px (rounded-2xl) rows */}
            <div className="rounded-panel p-4 surface-panel space-y-4">
              <div className="px-1 pt-1">
                <h2 className="text-lg font-bold text-on-surface-dark">
                  Approved Merchant Allowlist (
                  <code className="text-brand-light font-mono">payTo</code>)
                </h2>
                <p className="text-sm text-muted mt-1">
                  Allowlisted merchants accept up to{" "}
                  <span className="text-on-surface-dark font-semibold">
                    {maxPerTxXlm} XLM/tx
                  </span>
                  . Unlisted endpoints are capped at{" "}
                  <span className="text-on-surface-dark font-semibold">
                    {discoveryMaxXlm} XLM/tx
                  </span>
                  .
                </p>
              </div>

              <div className="space-y-2.5">
                {!snapshot ? (
                  <div
                    aria-hidden="true"
                    className="h-12 rounded-2xl surface-nested animate-pulse"
                  />
                ) : snapshot.allowedMerchants.length === 0 ? (
                  <div className="rounded-2xl p-4 surface-nested text-sm text-muted">
                    No merchants are currently allowlisted. Delegated agents can only pay within the bounded discovery cap until an approved merchant is added.
                  </div>
                ) : (
                  snapshot.allowedMerchants.map((m) => (
                    <div
                      key={m}
                      className="rounded-2xl p-2 surface-nested flex items-center justify-between text-sm"
                    >
                      <code className="px-2 font-mono text-on-surface-dark">
                        {shortAddr(m, 8)}
                      </code>
                      <span className="px-2.5 py-1 rounded-lg font-semibold badge-solid-brand">
                        ALLOWLISTED
                      </span>
                    </div>
                  ))
                )}
              </div>

              {unlistedMerchant && (
                <div className="pt-3 border-t divider-structural space-y-2.5">
                  <div className="text-sm text-muted">
                    Interactive Judge Test: Toggle allowlist status for OpenMesh
                    Merchant (
                    <code className="font-mono text-brand-light">
                      {shortAddr(unlistedMerchant, 5)}
                    </code>
                    ) and re-run the <strong>1.20 XLM MPP</strong> call:
                  </div>
                  <button
                    onClick={toggleUnlistedMerchant}
                    disabled={policyBusy !== null}
                    className="w-full py-2.5 px-4 rounded-2xl text-sm font-semibold btn-structural disabled:opacity-50 flex items-center justify-center gap-2"
                  >
                    {policyBusy === "merchant" && (
                      <RefreshCw className="w-4 h-4 animate-spin" />
                    )}
                    {snapshot?.allowedMerchants.includes(unlistedMerchant)
                      ? "Remove OpenMesh Merchant from Allowlist"
                      : "Allowlist OpenMesh Merchant On-Chain"}
                  </button>
                </div>
              )}
            </div>

            {/* MCP Agent Server Config Card: 32px (rounded-panel) - 16px (p-4) = 16px (rounded-2xl) code block */}
            <div className="rounded-panel p-4 surface-panel space-y-3">
              <div className="px-1 pt-1 flex items-center justify-between gap-2">
                <h2 className="text-base font-bold text-on-surface-dark flex items-center gap-2">
                  <Terminal className="w-4 h-4 text-brand-main" />
                  Connect via MCP
                </h2>
                <button
                  onClick={copyMcpConfig}
                  className="inline-flex items-center gap-1.5 text-sm px-3 py-1 rounded-2xl btn-structural"
                >
                  <Copy className="w-3.5 h-3.5 text-brand-light" />
                  {copiedMcp ? "Copied!" : "Copy JSON"}
                </button>
              </div>
              <p className="px-1 text-sm text-muted">
                Add <code className="text-brand-light">@orbit-guard/mcp-server</code>{" "}
                (with Exa open-web discovery &amp; merchant verification) to Claude, Cursor, or Antigravity:
              </p>
              <pre
                tabIndex={0}
                aria-label="MCP server JSON configuration"
                className="rounded-2xl p-4 surface-nested font-mono text-sm text-brand-light overflow-x-auto"
              >
                {mcpSnippet}
              </pre>
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
