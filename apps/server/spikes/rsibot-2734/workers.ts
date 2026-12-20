import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { guidance, toolsFor, type LaneTurn } from "./provider-tools.ts";

type ChildTurn = LaneTurn & { provider: "claude" | "codex" };

function argsFor(input: ChildTurn, url: string, names: string[]) {
  const instructions =
    guidance(input) +
    "\nAfter all requested tool calls, report your complete answer exactly once by calling t3_thread_send with text only, omitting target. Then reply Done.";
  const { provider } = input;
  if (provider === "claude") {
    return [
      "--bare",
      "--no-session-persistence",
      "--strict-mcp-config",
      "--tools",
      "",
      "--allowedTools",
      ...names.map((name) => "mcp__t3-code__" + name),
      "--permission-mode",
      "dontAsk",
      "--mcp-config",
      JSON.stringify({ mcpServers: { "t3-code": { type: "http", url } } }),
      "--system-prompt",
      instructions,
      "--model",
      "claude-sonnet-5-5",
      "--effort",
      "low",
      "-p",
    ];
  }
  return [
    "exec",
    "--ephemeral",
    "--ignore-user-config",
    "--skip-git-repo-check",
    "--disable",
    "shell_tool",
    "--disable",
    "plugins",
    "--enable",
    "skip_host_skill_discovery",
    "--no-subagents",
    "-s",
    "read-only",
    "-m",
    "gpt-6-luna",
    "-c",
    'model_reasoning_effort="low"',
    "-c",
    'web_search="disabled"',
    "-c",
    "project_doc_max_bytes=0",
    "-c",
    "developer_instructions=" + JSON.stringify(instructions),
    "-c",
    "mcp_servers.t3-code={url=" +
      JSON.stringify(url) +
      ',required=true,omit_tools_from=["code_mode","deferred"],' +
      names.map((name) => "tools." + name + '.approval_mode="approve"').join(",") +
      ",enabled_tools=" +
      JSON.stringify(names) +
      "}",
    "--json",
    "-",
  ];
}

export async function worker(
  input: ChildTurn,
  command: [string, ...string[]] = ["rsi"],
): Promise<string> {
  input.signal.throwIfAborted();
  const { provider, dir } = input;
  const scope = "/" + randomUUID();
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(90000)]);
  const tools = toolsFor(input, true);
  let report: { text: string; receipt: Promise<string> } | undefined;
  const forward = async (name: string, args: Record<string, unknown>) => {
    signal.throwIfAborted();
    if (name === "t3_thread_send" && !("target" in args)) {
      const text = String(args.text);
      if (report && report.text !== text) throw Error("Final report already submitted");
      report ??= { text, receipt: input.call(name, args) };
      return report.receipt;
    }
    if (report) throw Error("This turn has already submitted a final report");
    return input.call(name, args);
  };
  const http = createServer(async (req, res) => {
    if (req.url !== scope || req.method !== "POST" || req.headers.origin) {
      res.writeHead(404).end();
      return;
    }
    const mcp = new McpServer({ name: "t3-code", version: "1" });
    for (const { name, description, inputSchema } of tools) {
      mcp.registerTool(
        name,
        { description, inputSchema },
        async (args: Record<string, unknown>) => ({
          content: [{ type: "text" as const, text: await forward(name, args) }],
        }),
      );
    }
    const stream = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on("close", () => void mcp.close());
    try {
      await mcp.connect(stream);
      await stream.handleRequest(req, res);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  await mkdir(dir, { recursive: true });
  const cwd = await mkdtemp(join(resolve(dir), "worker-"));
  try {
    http.listen(0, "127.0.0.1");
    await once(http, "listening");
    const addr = http.address();
    if (!addr || typeof addr === "string") throw new Error("Missing worker MCP port");
    const url = "http://127.0.0.1:" + addr.port + scope;
    signal.throwIfAborted();
    const child = spawn(
      command[0],
      [
        ...command.slice(1),
        "cliproxy",
        "run",
        provider,
        "--",
        ...argsFor(
          input,
          url,
          tools.map((t) => t.name),
        ),
      ],
      {
        cwd,
        detached: true,
        stdio: ["pipe", "ignore", "ignore"],
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          LANG: "en_US.UTF-8",
          CODEX_HOME: cwd,
          CLAUDE_CONFIG_DIR: cwd,
        },
      },
    );
    const stop = () => {
      if (child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {}
      }
    };
    signal.addEventListener("abort", stop, { once: true });
    child.stdin.on("error", () => {});
    child.stdin.end(input.text);
    try {
      const [code] = await once(child, "close");
      signal.throwIfAborted();
      if (!report)
        throw new Error(provider + " exited " + code + " without sending a final report");
      await report.receipt;
      if (code !== 0) throw new Error(provider + " exited " + code + " after reporting");
      return report.text;
    } finally {
      signal.removeEventListener("abort", stop);
    }
  } finally {
    http.close();
    http.closeAllConnections();
    await rm(cwd, { recursive: true, force: true });
  }
}
