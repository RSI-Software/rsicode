import { createHash, randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tsImport } from "./node_modules/rsi-source/node_modules/.bun/node_modules/tsx/dist/esm/api/index.mjs";
import { poolKey } from "./node_modules/rsi-source/packages/cliproxy/src/core/secrets.ts";
import { cliproxyPaths } from "./node_modules/rsi-source/packages/cliproxy/src/core/paths.ts";
import { POOL_ORIGIN } from "./node_modules/rsi-source/packages/cliproxy/src/core/endpoints.ts";
import { defineTool } from "./node_modules/rsi-source/apps/rsi-agent/node_modules/@earendil-works/pi-durable/dist/index.js";
import { openNodeSqliteStorage } from "./node_modules/rsi-source/apps/rsi-agent/node_modules/@earendil-works/pi-durable/dist/storage/sqlite/node.js";
import { z } from "zod";
import { guidance, toolsFor, type LaneTurn } from "./provider-tools.ts";
type Chat = typeof import("./node_modules/rsi-source/apps/rsi-agent/server/discord/chat/agent.ts");
const chat: Promise<Chat> = tsImport(
  "./node_modules/rsi-source/apps/rsi-agent/server/discord/chat/agent.ts",
  import.meta.url,
);

type AgentModel = Parameters<Chat["openAgent"]>[1];

async function liveModel(): Promise<AgentModel> {
  const { poolModel } = await chat;
  const key = poolKey(cliproxyPaths(process.env), process.env);
  if (!key) throw new Error("Configure the RSI model pool to run the Space lead.");
  const route = "openai/luna";
  const model = await poolModel(route, key, "pi@rsibot/local-spike", POOL_ORIGIN);
  if (!model) throw new Error(`The RSI model pool does not route ${route}.`);
  return { model, key, thinking: "low" };
}

export async function lead(
  input: LaneTurn & { requestId?: string },
  use?: AgentModel,
): Promise<string> {
  const { threadId, text, dir, call, signal, requestId = randomUUID() } = input;
  signal.throwIfAborted();
  const { openAgent } = await chat;
  const selection = use ?? (await liveModel());
  const root = ["lead", "pi", "root"].includes(input.lane);
  const db = join(dir, "pi-" + createHash("sha256").update(threadId).digest("hex") + ".sqlite");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  signal.throwIfAborted();
  const agent = await openAgent(await openNodeSqliteStorage(db), selection, {
    prompt: () =>
      [
        root
          ? "You are the Pi Durable lead."
          : "You are a Pi Durable child. Return the result of your own task directly to your parent as plain text.",
        guidance(input),
        "Do not send messages or launch new work in response to completion reports. For those reports, summarise only the new result. Never include internal IDs in a human answer.",
        "Read a thread only when the task calls for it. Use the lane name if the ID is unavailable.",
      ].join("\n"),
    tools: () =>
      toolsFor(input, false).map(({ name, description, inputSchema }) =>
        defineTool({
          name,
          description,
          parameters: z.toJSONSchema(inputSchema, { target: "draft-7" }),
          execute: async (args) => {
            signal.throwIfAborted();
            return {
              output: [{ type: "text" as const, text: await call(name, inputSchema.parse(args)) }],
            };
          },
        }),
      ),
  });
  const interrupt = () => void agent.stop(threadId, requestId).catch(() => {});
  signal.addEventListener("abort", interrupt, { once: true });
  try {
    signal.throwIfAborted();
    const owner = { id: "owner", name: "Owner", place: threadId, space: threadId };
    const answer = await agent.ask(threadId, owner, requestId, text, false);
    signal.throwIfAborted();
    if ("text" in answer) return answer.text;
    throw new Error("failed" in answer ? answer.failed : "The lead model is unavailable.");
  } finally {
    signal.removeEventListener("abort", interrupt);
    await agent.close();
  }
}
