import React from "react";

export default function LoadingDashboard() {
  return (
    <div
      role="status"
      aria-label="Loading OrbitGuard telemetry"
      className="min-h-screen text-on-surface-dark"
    >
      <div className="surface-nav py-4">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="h-11 w-11 rounded-xl surface-panel animate-pulse" />
            <div className="space-y-2">
              <div className="h-5 w-40 rounded-lg surface-panel animate-pulse" />
              <div className="h-4 w-64 rounded-lg surface-panel animate-pulse" />
            </div>
          </div>
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-28 rounded-xl surface-panel animate-pulse" />
            <div className="h-9 w-36 rounded-xl surface-panel animate-pulse" />
          </div>
        </div>
      </div>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        <div className="rounded-panel p-4 surface-panel space-y-3">
          <div className="h-6 w-72 rounded-lg surface-nested animate-pulse" />
          <div className="h-40 w-full rounded-2xl surface-nested animate-pulse" />
        </div>

        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[0, 1, 2, 3].map((idx) => (
            <div key={idx} className="rounded-kpi p-4 surface-panel space-y-3">
              <div className="h-4 w-28 rounded-lg surface-nested animate-pulse" />
              <div className="h-7 w-36 rounded-lg surface-nested animate-pulse" />
              <div className="h-4 w-full rounded-lg surface-nested animate-pulse" />
            </div>
          ))}
        </section>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 rounded-panel p-4 surface-panel space-y-4">
            <div className="h-6 w-64 rounded-lg surface-nested animate-pulse" />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {[0, 1, 2, 3].map((idx) => (
                <div key={idx} className="h-44 rounded-2xl surface-nested animate-pulse" />
              ))}
            </div>
          </div>
          <div className="lg:col-span-5 rounded-panel p-4 surface-panel space-y-4">
            <div className="h-6 w-56 rounded-lg surface-nested animate-pulse" />
            <div className="h-64 rounded-2xl surface-nested animate-pulse" />
          </div>
        </div>
      </main>
    </div>
  );
}
