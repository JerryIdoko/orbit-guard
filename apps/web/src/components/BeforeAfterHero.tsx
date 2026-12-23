"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  GripVertical,
  KeyRound,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";

interface BeforeAfterHeroProps {
  treasuryDisplay?: string;
  maxPerTxDisplay?: string;
}

/**
 * Signature Centerpiece Hero: `before-after-hero`
 * Draggable split-screen architecture comparison showing the exact same rogue
 * 50.00 XLM HTTP 402 attack against a raw G-... agent hot-wallet vs. OrbitGuard's
 * Soroban Smart Account (`C-...` + `__check_auth` spend policy firewall).
 */
export default function BeforeAfterHero({
  treasuryDisplay = "246.90 XLM",
  maxPerTxDisplay = "5.00 XLM",
}: BeforeAfterHeroProps) {
  const [pos, setPos] = useState<number>(54);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef<boolean>(false);
  const rafRef = useRef<number | null>(null);
  const introRafRef = useRef<number | null>(null);

  const stopIntro = useCallback(() => {
    if (introRafRef.current !== null) {
      cancelAnimationFrame(introRafRef.current);
      introRafRef.current = null;
    }
  }, []);

  useEffect(() => {
    const prefersReduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;
    if (prefersReduced) {
      setPos(50);
      return;
    }

    // Subtle one-time intro reveal from 66% -> 54% so users immediately recognize the draggable split
    const start = performance.now();
    const duration = 900;
    const from = 68;
    const to = 54;

    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      setPos(from + (to - from) * eased);
      if (t < 1) {
        introRafRef.current = requestAnimationFrame(tick);
      } else {
        introRafRef.current = null;
      }
    };

    introRafRef.current = requestAnimationFrame(tick);

    return () => {
      stopIntro();
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
      }
    };
  }, [stopIntro]);

  const updateFromClientX = useCallback((clientX: number) => {
    const stage = stageRef.current;
    if (!stage) return;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
    }
    rafRef.current = requestAnimationFrame(() => {
      const rect = stage.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = ((clientX - rect.left) / rect.width) * 100;
      setPos(Math.max(4, Math.min(96, pct)));
    });
  }, []);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    stopIntro();
    draggingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    updateFromClientX(e.clientX);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    updateFromClientX(e.clientX);
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  return (
    /* Outer Panel: 32px (rounded-panel) - 16px (p-4) = Inner Stage 16px (rounded-2xl) */
    <section
      aria-label="Architecture security comparison"
      className="rounded-panel p-4 surface-panel space-y-3"
    >
      <div className="px-1 flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="text-sm font-semibold px-2.5 py-0.5 rounded-lg badge-accent">
            Interactive Threat Comparison
          </span>
          <h2 className="text-xl font-bold text-on-surface-dark mt-1.5">
            Drag to Compare: Prompt-Injected <code className="font-mono text-brand-light">HTTP 402</code> Drain Attack
          </h2>
        </div>
        <div className="flex items-center gap-2 text-sm">
          <button
            type="button"
            onClick={() => {
              stopIntro();
              setPos(88);
            }}
            className="px-3 py-1.5 rounded-2xl btn-structural"
          >
            Inspect OrbitGuard
          </button>
          <button
            type="button"
            onClick={() => {
              stopIntro();
              setPos(12);
            }}
            className="px-3 py-1.5 rounded-2xl btn-structural"
          >
            Inspect Raw Key Risk
          </button>
        </div>
      </div>

      {/* Draggable Split-Screen Stage: 16px (rounded-2xl) */}
      <div
        ref={stageRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        className="relative rounded-2xl overflow-hidden select-none cursor-ew-resize touch-pan-y border divider-structural"
      >
        {/* BASE LAYER (Right Side Revealed): WITHOUT OrbitGuard — Raw G-... Agent Hot-Wallet */}
        <div className="w-full p-2 surface-nested">
          {/* Inner p-2 (8px) inside rounded-2xl (16px) -> children use rounded-lg (8px) */}
          <div className="p-3 sm:p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg badge-brand text-sm font-semibold">
                <AlertTriangle className="w-4 h-4 text-brand-accent" />
                BEFORE · Raw Agent Hot-Wallet (G-Address Secret Key)
              </span>
              <span className="text-sm font-mono text-muted">
                Custody: Full Root Private Key in LLM Runtime
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="rounded-lg p-3 bg-surface-dark border divider-structural">
                <div className="text-sm text-muted flex items-center gap-1.5">
                  <KeyRound className="w-4 h-4 text-brand-light" />
                  1. Rogue 402 Paywall
                </div>
                <div className="text-base font-bold text-on-surface-dark mt-1">
                  Demands 50.00 XLM
                </div>
                <div className="text-sm text-muted mt-0.5 font-mono">
                  PAYMENT-REQUIRED: 500000000 stroops
                </div>
              </div>

              <div className="rounded-lg p-3 bg-surface-dark border divider-structural">
                <div className="text-sm text-muted flex items-center gap-1.5">
                  <ShieldAlert className="w-4 h-4 text-brand-accent" />
                  2. Unchecked Root Signature
                </div>
                <div className="text-base font-bold text-on-surface-dark mt-1">
                  No On-Chain Policy Hook
                </div>
                <div className="text-sm text-muted mt-0.5 font-mono">
                  Classic Ed25519 signs full amount
                </div>
              </div>

              <div className="rounded-lg p-3 bg-surface-dark border divider-structural">
                <div className="text-sm text-muted">3. Settlement Outcome</div>
                <div className="text-base font-bold text-brand-accent mt-1">
                  −50.00 XLM Drained Instantly
                </div>
                <div className="text-sm text-muted mt-0.5 font-mono">
                  Repeatable until balance hits 0.00
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* TOP CLIPPED LAYER (Left Side Revealed): WITH OrbitGuard — C-... Smart Account + __check_auth */}
        <div
          aria-hidden={pos < 8}
          style={{ clipPath: `inset(0 ${100 - pos}% 0 0)` }}
          className="absolute inset-0 w-full h-full p-2 surface-panel-tinted"
        >
          <div className="p-3 sm:p-4 space-y-4 h-full flex flex-col justify-between">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg badge-solid-brand text-sm font-semibold">
                <ShieldCheck className="w-4 h-4" />
                AFTER · OrbitGuard Smart Account (C-Address + __check_auth)
              </span>
              <span className="text-sm font-mono text-brand-light">
                Custody: Scoped Session Key (Max {maxPerTxDisplay}/tx)
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="rounded-lg p-3 surface-nested">
                <div className="text-sm text-muted">1. Same Rogue 402 Paywall</div>
                <div className="text-base font-bold text-on-surface-dark mt-1">
                  Demands 50.00 XLM
                </div>
                <div className="text-sm text-brand-light mt-0.5 font-mono">
                  Even if hijacked agent signs XDR
                </div>
              </div>

              <div className="rounded-lg p-3 surface-nested">
                <div className="text-sm text-muted">2. Soroban Host Hook</div>
                <div className="text-base font-bold text-brand-light mt-1">
                  OrbitAccount::__check_auth
                </div>
                <div className="text-sm text-on-surface-dark mt-0.5 font-mono">
                  Rejects: #16 ExceedsPerTxLimit
                </div>
              </div>

              <div className="rounded-lg p-3 surface-nested">
                <div className="text-sm text-muted">3. Treasury Protected</div>
                <div className="text-base font-bold text-brand-accent mt-1">
                  0.00 XLM Lost ({treasuryDisplay} Safe)
                </div>
                <div className="text-sm text-brand-light mt-0.5 font-mono">
                  Atomic rollback on Stellar ledger
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Accessible Keyboard Slider + Draggable Handle */}
        <input
          type="range"
          min={4}
          max={96}
          value={Math.round(pos)}
          onChange={(e) => {
            stopIntro();
            setPos(Number(e.target.value));
          }}
          aria-label="Comparison slider between OrbitGuard Smart Account firewall and unprotected raw agent wallet"
          className="compare-range-input sr-only"
        />

        <div
          style={{ left: `${pos}%` }}
          className="compare-handle-knob pointer-events-none absolute inset-y-0 -translate-x-1/2 flex flex-col items-center justify-center"
        >
          <div className="w-0.5 h-full compare-handle-line" />
          <div className="absolute h-9 w-9 rounded-lg btn-accent flex items-center justify-center shadow-lg">
            <GripVertical className="w-4 h-4" />
          </div>
        </div>
      </div>
    </section>
  );
}
