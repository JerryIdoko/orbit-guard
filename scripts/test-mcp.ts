import { spawn } from "node:child_process";
import path from "node:path";
import readline from "node:readline";

async function main() {
  console.log("==> Testing @orbit-guard/mcp-server over stdio JSON-RPC 2.0...");
  const serverEntry = path.resolve(process.cwd(), "packages/mcp-server/src/index.ts");
  const child = spawn("npx", ["tsx", serverEntry], {
    cwd: process.cwd(),
    stdio: ["pipe", "pipe", "inherit"],
  });

  const rl = readline.createInterface({ input: child.stdout! });
  const pending = new Map<number, (val: Record<string, unknown>) => void>();

  rl.on("line", (line) => {
    const msg = JSON.parse(line) as { id?: number } & Record<string, unknown>;
    if (typeof msg.id === "number" && pending.has(msg.id)) {
      const resolve = pending.get(msg.id)!;
      pending.delete(msg.id);
      resolve(msg);
    }
  });

  function rpcCall(id: number, method: string, params?: Record<string, unknown>) {
    return new Promise<Record<string, unknown>>((resolve) => {
      pending.set(id, resolve);
      child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  try {
    const initRes = await rpcCall(1, "initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "orbit-mcp-smoke-test", version: "0.1.0" },
    });
    console.log("✓ [1/4] MCP initialize:", JSON.stringify((initRes.result as Record<string, unknown>)?.serverInfo));

    const toolsRes = await rpcCall(2, "tools/list");
    const tools = ((toolsRes.result as { tools: Array<{ name: string }> })?.tools ?? []).map(
      (t) => t.name
    );
    console.log("✓ [2/4] MCP tools/list:", tools.join(", "));

    const budgetRes = await rpcCall(3, "tools/call", {
      name: "orbit_get_budget_status",
      arguments: {},
    });
    const budgetText = (
      (budgetRes.result as { content: Array<{ text: string }> })?.content?.[0]?.text ?? "{}"
    );
    const budgetJson = JSON.parse(budgetText);
    console.log(
      `✓ [3/4] MCP orbit_get_budget_status: Treasury=${budgetJson.treasuryBalance} | Spent=${budgetJson.rollingWindowSpend?.spent} | Remaining=${budgetJson.rollingWindowSpend?.remaining}`
    );

    const preflightBlock = await rpcCall(4, "tools/call", {
      name: "orbit_preflight_payment",
      arguments: {
        payTo: budgetJson.allowedMerchants[0],
        amountTokens: "50.00",
      },
    });
    const preflightJson = JSON.parse(
      (preflightBlock.result as { content: Array<{ text: string }> })?.content?.[0]?.text ?? "{}"
    );
    console.log(
      `✓ [4/4] MCP orbit_preflight_payment (50.00 XLM): allowed=${preflightJson.allowed} (${preflightJson.reason?.name} #${preflightJson.reason?.code})`
    );
  } finally {
    child.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
