"use client";

import { useReportWebVitals } from "next/web-vitals";

/**
 * Privacy-respecting Core Web Vitals reporter (zero cookies, zero user IDs or PII).
 */
export default function WebVitalsReporter() {
  useReportWebVitals((vital) => {
    const payload = JSON.stringify({
      kind: "web-vital",
      name: vital.name,
      value: vital.value,
      rating: vital.rating,
    });

    if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      const blob = new Blob([payload], { type: "application/json" });
      navigator.sendBeacon("/api/telemetry", blob);
    }
  });

  return null;
}
