import { strict as assert } from "node:assert";
import { mkdtemp, rm, readdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { worker } from "./workers.ts";
const task = { lane: "scout", provider: "pi", task: "Check wording" };
const peer = { target: "review", text: "Please check this" };
const final = { text: "Finished" };
const read = { threadId: "scout" };

async function mockCli() {
  const [proxy, action, provider, sep, ...args] = process.argv.slice(2);
  assert.deepEqual([proxy, action, sep], ["cliproxy", "run", "--"]);
  let request = "";
  for await (const chunk of process.stdin) request += chunk;
  const enabled = request === "full";
  const tools = enabled
    ? ["delegate_task", "t3_thread_read", "t3_thread_send"]
    : ["t3_thread_read", "t3_thread_send"];
  let url: string;
  if (provider === "claude") {
    assert(args.includes("--bare") && args.includes("--strict-mcp-config"));
    assert.equal(args[args.indexOf("--tools") + 1], "");
    assert.deepEqual(
      args.filter((arg) => arg.startsWith("mcp__")).sort(),
      tools.map((n) => "mcp__t3-code__" + n),
    );
    url = JSON.parse(args[args.indexOf("--mcp-config") + 1]!).mcpServers["t3-code"].url;
  } else {
    assert.equal(provider, "codex");
    assert(args.includes("--ignore-user-config") && args.includes("read-only"));
    const config = args.find((a) => a.startsWith("mcp_servers.t3-code="))!;
    assert.deepEqual(JSON.parse(config.match(/enabled_tools=(\[[^\]]+\])/)![1]!).sort(), tools);
    for (const name of tools) assert(config.includes("tools." + name + '.approval_mode="approve"'));
    url = JSON.parse(config.match(/url=("[^"]+")/)![1]!);
  }
  const client = new Client({ name: provider, version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  try {
    assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), tools);
    const call = async (name: string, args: Record<string, unknown>, denied = false) => {
      const response = await client.callTool({ name, arguments: args });
      assert.equal(Boolean(response.isError), denied, JSON.stringify(response.content));
    };
    if (request === "interrupt") {
      await call("t3_thread_read", read);
      await new Promise(() => {});
    }
    await call("delegate_task", task, !enabled);
    await call("t3_thread_send", peer, !enabled);
    if (request === "missing") return;
    await call("t3_thread_read", read);
    await call("t3_thread_send", final);
    await call("t3_thread_send", final);
    await call("t3_thread_send", { text: "Different answer" }, true);
    if (request === "crash") process.exitCode = 8;
  } finally {
    await client.close();
  }
}

if (process.argv[2] === "cliproxy") {
  await mockCli();
} else {
  for (const provider of ["claude", "codex"] as const) {
    test(
      provider + " uses only scoped MCP tools, reports once, and cleans up after interruption",
      async (t) => {
        const dir = await mkdtemp(join(tmpdir(), "rsibot-workers-"));
        t.after(() => rm(dir, { recursive: true, force: true }));
        const calls: unknown[] = [];
        const ask = (text: string) => {
          const controller = new AbortController();
          return worker(
            {
              provider,
              dir,
              text,
              lane: "editor",
              threadId: "test-editor",
              canDelegate: text === "full",
              canSend: text === "full",
              signal: AbortSignal.any([controller.signal, AbortSignal.timeout(9000)]),
              async call(name, args) {
                calls.push([name, args]);
                if (text === "interrupt") controller.abort();
                return JSON.stringify({ ok: true });
              },
            },
            [process.execPath, import.meta.filename],
          );
        };
        assert.equal(await ask("full"), "Finished");
        assert.deepEqual(calls, [
          ["delegate_task", task],
          ["t3_thread_send", peer],
          ["t3_thread_read", read],
          ["t3_thread_send", final],
        ]);
        calls.length = 0;
        assert.equal(await ask("restricted"), "Finished");
        assert.deepEqual(calls, [
          ["t3_thread_read", read],
          ["t3_thread_send", final],
        ]);
        await assert.rejects(ask("missing"), /exited 0 without sending a final report/);
        await assert.rejects(ask("crash"), /exited 8 after reporting/);
        await assert.rejects(ask("interrupt"), { name: "AbortError" });
        assert.deepEqual(await readdir(dir), []);
      },
    );
  }
}
