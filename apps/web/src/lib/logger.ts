export type LogLevel = "info" | "warn" | "error";

export function getDeployEnvironment(): "production" | "staging" | "development" {
  const vercelEnv = (process.env.VERCEL_ENV ?? "").toLowerCase();
  if (vercelEnv === "production") return "production";
  if (vercelEnv === "preview" || vercelEnv === "staging") return "staging";
  return process.env.NODE_ENV === "production" ? "production" : "development";
}

export function getOrCreateRequestId(headers?: Headers): string {
  const existing =
    headers?.get("x-request-id") ??
    headers?.get("x-correlation-id") ??
    headers?.get("x-vercel-id");
  return existing && existing.trim().length > 0 ? existing.trim() : globalThis.crypto.randomUUID();
}

export function redactSensitiveString(raw: string): string {
  return raw
    .replace(/\bS[A-Z2-7]{55}\b/g, "[REDACTED_STELLAR_SECRET]")
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED_TOKEN]")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[REDACTED_EMAIL]");
}

function sanitizeMeta(value: unknown, depth = 0): unknown {
  if (depth > 4 || value === null || value === undefined) return value;
  if (typeof value === "string") return redactSensitiveString(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactSensitiveString(value.message),
      stack: value.stack ? redactSensitiveString(value.stack.slice(0, 1200)) : undefined,
    };
  }
  if (Array.isArray(value)) {
    return value.slice(0, 25).map((item) => sanitizeMeta(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/(secret|token|password|authorization|seed|cookie)/i.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = sanitizeMeta(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

function writeStructuredLog(
  level: LogLevel,
  message: string,
  meta?: Record<string, unknown>
) {
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    service: "orbit-guard-web",
    env: getDeployEnvironment(),
    requestId: typeof meta?.requestId === "string" ? meta.requestId : globalThis.crypto.randomUUID(),
    message: redactSensitiveString(message),
    ...(meta ? (sanitizeMeta(meta) as Record<string, unknown>) : {}),
  };

  const serialized = JSON.stringify(entry);
  if (level === "error") {
    console.error(serialized);
  } else if (level === "warn") {
    console.warn(serialized);
  } else {
    console.info(serialized);
  }
}

export const logger = {
  info(message: string, meta?: Record<string, unknown>) {
    writeStructuredLog("info", message, meta);
  },
  warn(message: string, meta?: Record<string, unknown>) {
    writeStructuredLog("warn", message, meta);
  },
  error(message: string, meta?: Record<string, unknown>) {
    writeStructuredLog("error", message, meta);
  },
};

/**
 * Centralized error tracker: emits structured redacted error telemetry,
 * increments Vercel Custom Metrics, and forwards to SENTRY_WEBHOOK_URL / ERROR_TRACKING_WEBHOOK_URL if configured.
 */
export async function captureException(
  err: unknown,
  context: {
    requestId?: string;
    route?: string;
    source: "api" | "instrumentation" | "client-boundary";
    extra?: Record<string, unknown>;
  }
): Promise<void> {
  const env = getDeployEnvironment();
  if (process.env.NEXT_RUNTIME !== "edge") {
    try {
      const { metric } = await import("@vercel/functions");
      metric("orbit.errors.captured", 1, {
        env,
        source: context.source,
      });
    } catch {
      // ignore if custom metrics runtime unavailable
    }
  }

  logger.error("Captured application exception", {
    requestId: context.requestId,
    route: context.route,
    source: context.source,
    error: err,
    ...context.extra,
  });

  const webhookUrl = process.env.ERROR_TRACKING_WEBHOOK_URL ?? "";
  if (webhookUrl) {
    try {
      await fetch(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          service: "orbit-guard-web",
          environment: env,
          requestId: context.requestId,
          route: context.route,
          source: context.source,
          error: sanitizeMeta(err),
          timestamp: new Date().toISOString(),
        }),
        signal: AbortSignal.timeout(2_500),
      });
    } catch {
      // Never throw from error reporter
    }
  }
}
