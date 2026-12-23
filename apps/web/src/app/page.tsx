"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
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

  // Optional Freighter connection
  const [freighterAddr, setFreighterAddr] = useState<string | null>(null);

  const fetchState = useCallback(async (syncForm = false) => {
    try {
      setLoadingState(true);
      const res = await fetch("/api/state", { cache: "no-store" });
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
        text: "Freighter browser extension not detected — Judge Sandbox mode remains active for 1-click Testnet actions.",
      });
    }
  };

  const runScenario = async (slug: string) => {
    setRunningSlug(slug);
    try {
      const res = await fetch("/api/agent-run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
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
        headers: { "Content-Type": "application/json" },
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
        headers: { "Content-Type": "application/json" },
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
        headers: { "Content-Type": "application/json" },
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

  const activeTrace =
    traces.find((t) => t.id === selectedTraceId) ?? traces[0] ?? null;

  const dailyLimitNum = snapshot?.agentPolicy
    ? stroopsToXlm(snapshot.agentPolicy.dailyLimit)
    : 25;
  const spentNum = snapshot ? stroopsToXlm(snapshot.agentSpend.spentInWindow) : 0;
  const spendPct =
    dailyLimitNum > 0 ? Math.min(100, (spentNum / dailyLimitNum) * 100) : 0;

  return (
    <div className="min-h-screen text-slate-100">
      {/* Top Navigation Bar */}
      <header className="border-b border-slate-800/80 bg-slate-950/70 backdrop-blur-md sticky top-0 z-30">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-gradient-to-br from-cyan-400/20 via-blue-500/20 to-indigo-500/30 border border-cyan-400/40 flex items-center justify-center shadow-lg shadow-cyan-950/50">
              <Shield className="w-5 h-5 text-cyan-300" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-lg font-bold tracking-tight text-white">
                  OrbitGuard
                </h1>
                <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                  Soroban Smart Account Firewall
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Cryptographic <code className="text-cyan-300">__check_auth</code> spend policies for{" "}
                <span className="text-slate-200 font-medium">x402 v2</span> &{" "}
                <span className="text-slate-200 font-medium">MPP</span> AI Agents on Stellar
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            {snapshot && (
              <a
                href={`https://stellar.expert/explorer/testnet/contract/${snapshot.accountId}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700/80 text-slate-300 hover:border-cyan-400/50 hover:text-cyan-200 transition"
              >
                <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
                Testnet <code className="font-mono">{shortAddr(snapshot.accountId)}</code>
                <ExternalLink className="w-3.5 h-3.5 opacity-75" />
              </a>
            )}

            <button
              onClick={() => fetchState(false)}
              disabled={loadingState}
              className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700/80 text-slate-300 hover:bg-slate-800 transition"
              title="Refresh live Soroban RPC state"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingState ? "animate-spin" : ""}`} />
              Sync RPC
            </button>

            <button
              onClick={connectFreighter}
              className="inline-flex items-center gap-1.5 text-xs font-medium px-3.5 py-1.5 rounded-lg bg-indigo-500/20 border border-indigo-400/40 text-indigo-200 hover:bg-indigo-500/30 transition"
            >
              <Wallet className="w-3.5 h-3.5" />
              {freighterAddr ? shortAddr(freighterAddr) : "Freighter / Sandbox"}
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        {stateError && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-950/40 p-4 text-sm text-rose-200 flex items-center gap-3">
            <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0" />
            <div>{stateError}</div>
          </div>
        )}

        {policyBanner && (
          <div
            className={`rounded-xl border p-3.5 text-xs sm:text-sm flex flex-wrap items-center justify-between gap-3 ${
              policyBanner.type === "ok"
                ? "border-emerald-500/40 bg-emerald-950/30 text-emerald-200"
                : "border-amber-500/40 bg-amber-950/30 text-amber-200"
            }`}
          >
            <div className="flex items-center gap-2.5">
              {policyBanner.type === "ok" ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
              )}
              <span>{policyBanner.text}</span>
            </div>
            {policyBanner.txUrl && (
              <a
                href={policyBanner.txUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium underline hover:text-white"
              >
                Verify Tx on Stellar Expert <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
          </div>
        )}

        {/* Top 4 KPI Telemetry Cards */}
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400 mb-1.5">
              <span>Smart Account Treasury</span>
              <span className="font-mono text-[11px] text-cyan-300">SEP-41 SAC</span>
            </div>
            <div className="text-2xl font-bold text-white">
              {snapshot ? `${formatXlm(snapshot.treasuryBalanceStroops)} XLM` : "—"}
            </div>
            <div className="mt-2 text-[11px] text-slate-400 font-mono truncate">
              {snapshot ? snapshot.accountId : "Loading C-Address..."}
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400 mb-1.5">
              <span>24h Rolling Agent Spend</span>
              <span className="text-[11px] text-slate-300">
                {snapshot ? `${snapshot.agentSpend.txCount} settled txs` : "—"}
              </span>
            </div>
            <div className="text-2xl font-bold text-white">
              {snapshot
                ? `${formatXlm(snapshot.agentSpend.spentInWindow)} / ${
                    snapshot.agentPolicy ? formatXlm(snapshot.agentPolicy.dailyLimit) : "0"
                  } XLM`
                : "—"}
            </div>
            <div className="mt-2.5 w-full h-2 rounded-full bg-slate-800 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-cyan-400 to-blue-500 transition-all duration-500"
                style={{ width: `${spendPct}%` }}
              />
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="flex items-center justify-between text-xs text-slate-400 mb-1.5">
              <span>Delegated Agent Session</span>
              <span
                className={`text-[11px] px-2 py-0.5 rounded-full font-medium ${
                  snapshot?.agentPolicy?.active
                    ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                    : "bg-rose-500/15 text-rose-300 border border-rose-500/30"
                }`}
              >
                {snapshot?.agentPolicy?.active ? "SESSION ACTIVE" : "REVOKED"}
              </span>
            </div>
            <div className="text-base font-semibold text-white truncate">
              {snapshot?.agentPolicy?.name ?? "alpha-research-agent"}
            </div>
            <div className="mt-2 text-[11px] text-slate-400 font-mono truncate">
              Ed25519: {agentHex ? shortAddr(agentHex, 8) : "—"}
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 flex flex-col justify-between">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Firewall Kill-Switch</span>
              <span
                className={`inline-flex items-center gap-1 text-[11px] font-semibold ${
                  snapshot?.config.paused ? "text-rose-400" : "text-emerald-400"
                }`}
              >
                {snapshot?.config.paused ? (
                  <>
                    <Lock className="w-3 h-3" /> FROZEN
                  </>
                ) : (
                  <>
                    <ShieldCheck className="w-3.5 h-3.5" /> ARMED
                  </>
                )}
              </span>
            </div>
            <button
              onClick={toggleEmergencyFreeze}
              disabled={!snapshot || policyBusy !== null}
              className={`mt-3 w-full py-2 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 transition border ${
                snapshot?.config.paused
                  ? "bg-emerald-500/20 border-emerald-400/40 text-emerald-200 hover:bg-emerald-500/30"
                  : "bg-rose-500/15 border-rose-500/40 text-rose-200 hover:bg-rose-500/25"
              } disabled:opacity-50`}
            >
              {policyBusy === "pause" ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : snapshot?.config.paused ? (
                <Unlock className="w-3.5 h-3.5" />
              ) : (
                <Lock className="w-3.5 h-3.5" />
              )}
              {snapshot?.config.paused
                ? "Unfreeze Smart Account On-Chain"
                : "Emergency Freeze All Agents"}
            </button>
          </div>
        </section>

        {/* Main Two-Column Console */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left Column (7 cols): Live HTTP 402 Agent Execution Playground */}
          <section className="lg:col-span-7 space-y-5">
            <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
              <div className="flex items-center justify-between gap-2 mb-4">
                <div>
                  <h2 className="text-base font-semibold text-white flex items-center gap-2">
                    <Zap className="w-4 h-4 text-cyan-400" />
                    Live HTTP 402 Agent Execution Playground
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Trigger real HTTP <code className="text-slate-200">402 Payment Required</code>{" "}
                    handshakes settled or blocked live by Soroban{" "}
                    <code className="text-cyan-300">__check_auth</code> on Stellar Testnet.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                {endpoints.map((ep) => {
                  const isRunning = runningSlug === ep.slug;
                  const isUnlistedAllowed =
                    unlistedMerchant &&
                    ep.requirement.payTo === unlistedMerchant &&
                    snapshot?.allowedMerchants.includes(unlistedMerchant);

                  const outcomeStyle =
                    ep.expectedOutcome === "approved" ||
                    (ep.slug === "unlisted-overcap" && isUnlistedAllowed)
                      ? "border-emerald-500/30 hover:border-emerald-400/60"
                      : ep.expectedOutcome === "discovery"
                      ? "border-cyan-500/30 hover:border-cyan-400/60"
                      : "border-rose-500/30 hover:border-rose-400/60";

                  return (
                    <div
                      key={ep.slug}
                      className={`rounded-xl border bg-slate-950/70 p-4 flex flex-col justify-between transition ${outcomeStyle}`}
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2 mb-2">
                          <span
                            className={`text-[10px] uppercase tracking-wider font-semibold px-2 py-0.5 rounded-md ${
                              ep.expectedOutcome === "blocked" && !isUnlistedAllowed
                                ? "bg-rose-500/15 text-rose-300 border border-rose-500/30"
                                : ep.expectedOutcome === "discovery"
                                ? "bg-cyan-500/15 text-cyan-300 border border-cyan-500/30"
                                : "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                            }`}
                          >
                            {ep.badge}
                          </span>
                        </div>
                        <h3 className="text-sm font-semibold text-white">{ep.title}</h3>
                        <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                          {ep.requirement.description}
                        </p>
                      </div>

                      <div className="mt-4 pt-3 border-t border-slate-800/80 flex items-center justify-between gap-2">
                        <span className="text-[11px] font-mono text-slate-400">
                          payTo: {shortAddr(ep.requirement.payTo, 4)}
                        </span>
                        <button
                          onClick={() => runScenario(ep.slug)}
                          disabled={runningSlug !== null}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-cyan-500/20 text-cyan-200 border border-cyan-400/40 hover:bg-cyan-500/30 disabled:opacity-50 transition"
                        >
                          {isRunning ? (
                            <>
                              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                              Settling...
                            </>
                          ) : (
                            <>
                              <Play className="w-3.5 h-3.5" />
                              Run 402 Call
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Deep Protocol & Soroban Auth-Entry Inspector */}
            <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                  <Terminal className="w-4 h-4 text-indigo-400" />
                  HTTP 402 & Soroban Auth-Entry Inspector
                </h2>
                {traces.length > 1 && (
                  <div className="flex items-center gap-1.5 overflow-x-auto">
                    {traces.slice(0, 4).map((t) => (
                      <button
                        key={t.id}
                        onClick={() => setSelectedTraceId(t.id)}
                        className={`text-[11px] px-2.5 py-1 rounded-md border transition ${
                          activeTrace?.id === t.id
                            ? "bg-slate-800 border-cyan-400/50 text-white"
                            : "bg-slate-950 border-slate-800 text-slate-400"
                        }`}
                      >
                        {t.timestamp} · {t.httpStatus}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {!activeTrace ? (
                <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/50 p-8 text-center">
                  <Sparkles className="w-6 h-6 text-cyan-400/70 mx-auto mb-2" />
                  <p className="text-sm text-slate-300 font-medium">
                    Click any scenario above to inspect a live HTTP 402 handshake
                  </p>
                  <p className="text-xs text-slate-500 mt-1">
                    Displays the 402 challenge headers, signed{" "}
                    <code>SorobanAuthorizationEntry</code> XDR, and on-chain{" "}
                    <code>__check_auth</code> verdict.
                  </p>
                </div>
              ) : (
                <div className="space-y-3.5 text-xs">
                  {/* Verdict Banner */}
                  <div
                    className={`rounded-xl border p-4 flex flex-wrap items-center justify-between gap-3 ${
                      activeTrace.settlement?.settled
                        ? "border-emerald-500/40 bg-emerald-950/30"
                        : "border-rose-500/40 bg-rose-950/30"
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      {activeTrace.settlement?.settled ? (
                        <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                      ) : (
                        <ShieldAlert className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                      )}
                      <div>
                        <div className="font-semibold text-sm text-white">
                          {activeTrace.settlement?.settled
                            ? `HTTP 200 OK — Settled on Stellar Testnet (${activeTrace.latencyMs}ms)`
                            : `HTTP 402 Blocked — Rejected by Soroban __check_auth (${activeTrace.settlement?.firewallError?.name})`}
                        </div>
                        <p className="text-slate-300 mt-0.5">
                          {activeTrace.settlement?.settled
                            ? `Authorized ${formatXlm(
                                activeTrace.signedPayload?.amount ?? "0"
                              )} XLM transfer from ${shortAddr(
                                activeTrace.signedPayload?.payer ?? ""
                              )} in ledger #${activeTrace.settlement.ledger}.`
                            : `${
                                activeTrace.settlement?.firewallError?.description ??
                                "On-chain policy check blocked unauthorized spend."
                              } (0.00 XLM lost even though agent signed the auth entry!)`}
                        </p>
                      </div>
                    </div>

                    {activeTrace.settlement?.explorerUrl && (
                      <a
                        href={activeTrace.settlement.explorerUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/20 border border-emerald-400/40 text-emerald-200 font-semibold hover:bg-emerald-500/30"
                      >
                        Stellar Expert Tx <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}
                  </div>

                  {/* 3-Stage Trace Breakdown */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3.5">
                      <div className="text-[11px] font-semibold text-cyan-300 mb-1.5">
                        1. Signed Soroban Auth Entry ({activeTrace.signedPayload?.protocol.toUpperCase()})
                      </div>
                      <div className="space-y-1 font-mono text-[11px] text-slate-300">
                        <div>Payer (C-Addr): {shortAddr(activeTrace.signedPayload?.payer ?? "", 8)}</div>
                        <div>Agent PubKey:   {shortAddr(activeTrace.signedPayload?.agentPublicKeyHex ?? "", 8)}</div>
                        <div>Expiry Ledger:  #{activeTrace.signedPayload?.expirationLedger}</div>
                        <div className="pt-1 text-slate-400 break-all">
                          XDR: {activeTrace.signedPayload?.signedAuthEntryXdr.slice(0, 88)}...
                        </div>
                      </div>
                    </div>

                    <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3.5">
                      <div className="text-[11px] font-semibold text-indigo-300 mb-1.5">
                        2. Response Payload / Firewall Diagnostic
                      </div>
                      <pre className="font-mono text-[11px] text-slate-300 whitespace-pre-wrap break-all max-h-32 overflow-y-auto">
                        {JSON.stringify(activeTrace.responseBody, null, 2)}
                      </pre>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* Right Column (5 cols): Owner Policy Configurator & Merchant Allowlist */}
          <section className="lg:col-span-5 space-y-5">
            <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
              <div className="flex items-center justify-between mb-3">
                <div>
                  <h2 className="text-base font-semibold text-white flex items-center gap-2">
                    <Activity className="w-4 h-4 text-emerald-400" />
                    On-Chain Spend Policy Firewall
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Enforced inside <code className="text-cyan-300">OrbitAccount::__check_auth</code>{" "}
                    on every SAC transfer.
                  </p>
                </div>
              </div>

              <form onSubmit={savePolicyOnChain} className="space-y-3.5">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">
                      Max Per-Tx Cap (XLM)
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      value={maxPerTxXlm}
                      onChange={(e) => setMaxPerTxXlm(e.target.value)}
                      className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white focus:outline-none focus:border-cyan-400"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">
                      24h Rolling Limit (XLM)
                    </label>
                    <input
                      type="number"
                      step="0.1"
                      min="0.01"
                      value={dailyLimitXlm}
                      onChange={(e) => setDailyLimitXlm(e.target.value)}
                      className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white focus:outline-none focus:border-cyan-400"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs text-slate-300 mb-1">
                    Bounded Open-Web Discovery Cap (XLM){" "}
                    <span className="text-slate-500">(0 = strict allowlist only)</span>
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={discoveryMaxXlm}
                    onChange={(e) => setDiscoveryMaxXlm(e.target.value)}
                    className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white focus:outline-none focus:border-cyan-400"
                  />
                </div>

                <label className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-950/60 px-3.5 py-2.5 cursor-pointer">
                  <div>
                    <div className="text-xs font-medium text-white">
                      Agent Session Key Enabled
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Uncheck to revoke agent key (#4 AgentRevoked) without losing spend history
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={agentActiveInput}
                    onChange={(e) => setAgentActiveInput(e.target.checked)}
                    className="h-4 w-4 accent-cyan-400"
                  />
                </label>

                <button
                  type="submit"
                  disabled={policyBusy !== null || !snapshot}
                  className="w-full py-2.5 px-4 rounded-xl text-xs font-semibold bg-gradient-to-r from-cyan-500 to-blue-600 text-slate-950 hover:opacity-95 disabled:opacity-50 transition flex items-center justify-center gap-2"
                >
                  {policyBusy === "policy" && (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  )}
                  Commit Policy Update to Stellar Testnet
                </button>
              </form>
            </div>

            {/* Merchant Allowlist Firewall */}
            <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 space-y-3.5">
              <div>
                <h2 className="text-sm font-semibold text-white">
                  Approved Merchant Allowlist (<code className="text-cyan-300">payTo</code>)
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Allowlisted merchants can receive up to{" "}
                  <span className="text-slate-200">{maxPerTxXlm} XLM/tx</span>. Unlisted
                  merchants are capped at{" "}
                  <span className="text-slate-200">{discoveryMaxXlm} XLM/tx</span>.
                </p>
              </div>

              <div className="space-y-2">
                {snapshot?.allowedMerchants.map((m) => (
                  <div
                    key={m}
                    className="rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 flex items-center justify-between text-xs"
                  >
                    <code className="font-mono text-slate-300">{shortAddr(m, 8)}</code>
                    <span className="text-[10px] px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                      ALLOWLISTED
                    </span>
                  </div>
                ))}
              </div>

              {unlistedMerchant && (
                <div className="pt-2 border-t border-slate-800/80">
                  <div className="text-[11px] text-slate-400 mb-2">
                    Interactive Judge Test: Toggle allowlist status for OpenMesh Merchant (
                    <code className="font-mono text-slate-300">
                      {shortAddr(unlistedMerchant, 5)}
                    </code>
                    ) and re-run the <strong>1.20 XLM MPP</strong> call:
                  </div>
                  <button
                    onClick={toggleUnlistedMerchant}
                    disabled={policyBusy !== null}
                    className="w-full py-2 px-3 rounded-xl text-xs font-semibold border border-indigo-400/40 bg-indigo-500/15 text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-50 transition flex items-center justify-center gap-2"
                  >
                    {policyBusy === "merchant" && (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    )}
                    {snapshot?.allowedMerchants.includes(unlistedMerchant)
                      ? "Remove OpenMesh Merchant from Allowlist"
                      : "Allowlist OpenMesh Merchant On-Chain"}
                  </button>
                </div>
              )}
            </div>

            {/* MCP Agent Server Config Card */}
            <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 space-y-2.5">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                  <Terminal className="w-4 h-4 text-cyan-400" />
                  Connect Claude / Cursor / Antigravity via MCP
                </h2>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                  @orbit-guard/mcp-server
                </span>
              </div>
              <p className="text-xs text-slate-400">
                Drop into <code className="text-slate-200">mcp_config.json</code> to give any AI agent{" "}
                <code>orbit_get_budget_status</code>, <code>orbit_preflight_payment</code>, and{" "}
                <code>orbit_fetch_paid_resource</code> backed by this Smart Account:
              </p>
              <pre className="rounded-xl border border-slate-800 bg-slate-950/90 p-3 font-mono text-[11px] text-cyan-200 overflow-x-auto">
{JSON.stringify(
  {
    mcpServers: {
      "orbit-guard": {
        command: "node",
        args: ["./packages/mcp-server/dist/index.js"],
        env: {
          ORBIT_ACCOUNT_ID: snapshot?.accountId ?? "CANFUXLJ74UQ5KHDEWMA6G7AWP3ORPMY55CJOTAEWEP2YRVFVHZ4NCV4",
          ORBIT_TOKEN_SAC: snapshot?.tokenId ?? "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
          ORBIT_AGENT_SECRET_KEY: "S...SCOPED_SESSION_KEY_ONLY",
        },
      },
    },
  },
  null,
  2
)}
              </pre>
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
