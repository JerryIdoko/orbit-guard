import assert from "node:assert/strict";
import fs from "node:fs";
import { spawn, ChildProcess } from "node:child_process";
import path from "node:path";

const CHROMIUM_CANDIDATES = [
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  "/home/jerome/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome",
  "/home/jerome/.cache/ms-playwright/chromium-1228/chrome-linux64/chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
].filter((p): p is string => Boolean(p && fs.existsSync(p)));

async function waitForHttpOk(url: string, timeoutMs = 25_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function startNextServer(port: number): Promise<ChildProcess> {
  const nextBin = path.resolve(process.cwd(), "node_modules/.bin/next");
  const child = spawn(
    nextBin,
    ["start", "-H", "127.0.0.1", "-p", String(port)],
    {
      cwd: path.resolve(process.cwd(), "apps/web"),
      stdio: ["ignore", "inherit", "inherit"],
      env: { ...process.env, PORT: String(port) },
    }
  );
  await waitForHttpOk(`http://127.0.0.1:${port}/api/health`);
  return child;
}

async function main() {
  const port = 3417;
  console.log(`==> Starting production Next.js server on port ${port} for Smoke, Device, Slow-3G & Accessibility QA...`);
  const server = await startNextServer(port);
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. HTTP Smoke Checks (/api/health, /, /api/paid/market-intel, and styled 404)
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as { status: string };
    assert.equal(healthJson.status, "ok");

    const challengeRes = await fetch(`${baseUrl}/api/paid/market-intel`);
    assert.equal(challengeRes.status, 402);
    assert.ok(challengeRes.headers.get("payment-required"));
    assert.equal(challengeRes.headers.get("x-frame-options"), "DENY");
    assert.equal(challengeRes.headers.get("x-content-type-options"), "nosniff");

    const notFoundRes = await fetch(`${baseUrl}/non-existent-route-check-404`);
    assert.equal(notFoundRes.status, 404);
    const notFoundHtml = await notFoundRes.text();
    assert.ok(notFoundHtml.includes("Requested OrbitGuard Resource Does Not Exist"));
    console.log("✓ [Smoke] /api/health (200), /api/paid/market-intel (402), security headers, and styled 404 verified");

    // 2. Playwright Multi-Device, Slow-3G & Axe-Core Accessibility Checks
    const { chromium } = await import("playwright-core");
    const axeSource = fs.readFileSync(
      path.resolve(process.cwd(), "node_modules/axe-core/axe.min.js"),
      "utf8"
    );

    const launchOpts = CHROMIUM_CANDIDATES[0]
      ? { headless: true, executablePath: CHROMIUM_CANDIDATES[0], args: ["--no-sandbox"] }
      : { headless: true, args: ["--no-sandbox"] };

    const browser = await chromium.launch(launchOpts);
    try {
      const viewports = [
        { name: "mobile", width: 375, height: 812 },
        { name: "tablet", width: 768, height: 1024 },
        { name: "desktop", width: 1440, height: 900 },
      ];

      for (const vp of viewports) {
        const context = await browser.newContext({
          viewport: { width: vp.width, height: vp.height },
        });
        const page = await context.newPage();
        await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
        await page.waitForSelector("header", { timeout: 10_000 });
        await page.waitForSelector("main", { timeout: 10_000 });

        // Verify zero horizontal layout overflow across mobile/tablet/desktop
        const overflow = await page.evaluate(() => {
          return document.documentElement.scrollWidth > window.innerWidth + 1;
        });
        assert.equal(overflow, false, `Horizontal overflow detected on ${vp.name} (${vp.width}x${vp.height})`);

        if (vp.name === "desktop") {
          // Verify keyboard navigation reaches interactive controls
          await page.keyboard.press("Tab");
          const focusedTag = await page.evaluate(() => document.activeElement?.tagName ?? "");
          assert.ok(["A", "BUTTON", "INPUT"].includes(focusedTag), `Expected focusable control on Tab, got ${focusedTag}`);

          // Inject and execute axe-core WCAG 2.1 AA audit
          await page.addScriptTag({ content: axeSource });
          const axeResults = await page.evaluate(async () => {
            // @ts-expect-error axe injected at runtime
            const res = await window.axe.run(document, {
              runOnly: { type: "tag", values: ["wcag2a", "wcag2aa"] },
            });
            return res.violations.map((v: { id: string; impact: string; description: string }) => ({
              id: v.id,
              impact: v.impact,
              description: v.description,
            }));
          });

          if (axeResults.length > 0) {
            throw new Error(`Accessibility violations found: ${JSON.stringify(axeResults, null, 2)}`);
          }
          console.log("✓ [A11y] axe-core WCAG 2.1 A/AA audit passed with 0 violations & keyboard focus verified");
        }

        await context.close();
        console.log(`✓ [Viewport] ${vp.name} (${vp.width}x${vp.height}) rendered cleanly with zero horizontal overflow`);
      }

      // 3. Throttled Slow 3G Network Verification via Chromium CDP
      const slowCtx = await browser.newContext({ viewport: { width: 375, height: 812 } });
      const slowPage = await slowCtx.newPage();
      const cdp = await slowCtx.newCDPSession(slowPage);
      await cdp.send("Network.enable");
      await cdp.send("Network.emulateNetworkConditions", {
        offline: false,
        latency: 400, // 400ms RTT (Slow 3G)
        downloadThroughput: (50 * 1024), // ~400 kbps
        uploadThroughput: (50 * 1024),
      });

      const pageErrors: string[] = [];
      slowPage.on("pageerror", (err) => pageErrors.push(err.message));

      await slowPage.goto(baseUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
      const headingText = await slowPage.locator("h1").textContent();
      assert.equal(headingText?.trim(), "OrbitGuard");
      assert.equal(pageErrors.length, 0, `Page errors on Slow 3G: ${pageErrors.join("; ")}`);

      // Also verify 404 route renders properly in real browser
      await cdp.send("Network.emulateNetworkConditions", {
        offline: false,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
      });
      await slowPage.goto(`${baseUrl}/does-not-exist-404`, { waitUntil: "domcontentloaded" });
      const h1404 = await slowPage.locator("h1").textContent();
      assert.ok(h1404?.includes("Requested OrbitGuard Resource Does Not Exist"));

      await slowCtx.close();
      console.log("✓ [Network & UX] Slow 3G (400ms RTT, 400kbps) load & browser 404 state verified with 0 errors");
    } finally {
      await browser.close();
    }
  } finally {
    server.kill("SIGTERM");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
