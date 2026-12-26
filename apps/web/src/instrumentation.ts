export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { logger } = await import("@/lib/logger");
    logger.info("OrbitGuard server instrumentation registered", {
      runtime: "nodejs",
    });
  }
}

export async function onRequestError(
  err: unknown,
  request: {
    path: string;
    method: string;
    headers: Record<string, string | string[] | undefined>;
  }
) {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { captureException } = await import("@/lib/logger");
    const reqIdHeader =
      request.headers["x-request-id"] ?? request.headers["x-vercel-id"];
    const requestId = Array.isArray(reqIdHeader) ? reqIdHeader[0] : reqIdHeader;

    await captureException(err, {
      requestId,
      route: `${request.method} ${request.path}`,
      source: "instrumentation",
    });
  }
}
