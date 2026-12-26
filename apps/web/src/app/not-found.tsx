import React from "react";
import Link from "next/link";
import { ShieldAlert } from "lucide-react";

export default function NotFound() {
  return (
    <main className="min-h-screen flex items-center justify-center px-4 py-12 text-on-surface-dark">
      <section className="max-w-lg w-full rounded-panel p-4 surface-panel text-center">
        <div className="rounded-2xl p-6 surface-nested space-y-4">
          <div className="h-12 w-12 rounded-xl bg-brand-main text-on-brand-main flex items-center justify-center mx-auto">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <span className="inline-block text-sm font-mono px-2.5 py-0.5 rounded-lg badge-brand">
            HTTP 404 · Route Not Found
          </span>
          <h1 className="text-2xl font-bold text-on-surface-dark">
            Requested OrbitGuard Resource Does Not Exist
          </h1>
          <p className="text-base text-muted">
            The route or telemetry view you requested could not be located on this OrbitGuard console.
          </p>
          <div className="pt-2">
            <Link
              href="/"
              className="inline-flex items-center justify-center px-5 py-2.5 rounded-lg text-base btn-accent"
            >
              Return to Mission Control
            </Link>
          </div>
        </div>
      </section>
    </main>
  );
}
