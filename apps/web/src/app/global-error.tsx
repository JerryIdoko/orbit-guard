"use client";

import React from "react";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en" className="dark">
      <body
        style={{
          backgroundColor: "#131617",
          color: "#F8FAFC",
          fontFamily: "ui-sans-serif, system-ui, sans-serif",
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "24px",
        }}
      >
        <main
          role="alert"
          style={{
            maxWidth: "512px",
            width: "100%",
            borderRadius: "24px",
            padding: "24px",
            backgroundColor: "#083C46",
            border: "1px solid rgba(20, 156, 184, 0.28)",
            textAlign: "center",
          }}
        >
          <h1 style={{ fontSize: "1.44rem", fontWeight: 700, marginBottom: "12px" }}>
            OrbitGuard Root Error Boundary (HTTP 500)
          </h1>
          <p style={{ fontSize: "1rem", opacity: 0.85, marginBottom: "20px" }}>
            {error.message || "A critical client exception occurred while rendering the application."}
          </p>
          <button
            type="button"
            onClick={() => reset()}
            style={{
              backgroundColor: "#F2D81A",
              color: "#0B0F14",
              fontWeight: 600,
              padding: "10px 20px",
              borderRadius: "8px",
              border: "none",
              cursor: "pointer",
            }}
          >
            Reload Application
          </button>
        </main>
      </body>
    </html>
  );
}
