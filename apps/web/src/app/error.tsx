"use client";

import React, { useEffect } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";

export default function GlobalRouteError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      const payload = JSON.stringify({
        kind: "client-error",
        message: error.message,
        digest: error.digest,
      });
      navigator.sendBeacon("/api/telemetry", new Blob([payload], { type: "application/json" }));
    }
  }, [error]);

  return (
    <main className="min-h-screen flex items-center justify-center px-4 py-12 text-on-surface-dark">
      <section
        role="alert"
        className="max-w-lg w-full rounded-panel p-4 surface-panel-tinted text-center"
      >
        <div className="rounded-2xl p-6 surface-nested space-y-4">
          <div className="h-12 w-12 rounded-xl badge-accent flex items-center justify-center mx-auto">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <span className="inline-block text-sm font-mono px-2.5 py-0.5 rounded-lg badge-brand">
            HTTP 500 · Application Error Boundary
          </span>
          <h1 className="text-2xl font-bold text-on-surface-dark">
            Telemetry Console Encountered an Unexpected Fault
          </h1>
          <p className="text-base text-muted">
            {error.message || "An unexpected client or Soroban RPC error interrupted rendering."}
          </p>
          <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => reset()}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg text-base btn-accent"
            >
              <RefreshCw className="w-4 h-4" />
              Retry Console View
            </button>
          </div>
        </div>
      </section>
    </main>
  );
}
