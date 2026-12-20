import { createServer } from "node:http";
import { readFile, mkdir, appendFile } from "node:fs/promises";
import { join, resolve, extname } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { planProjectCommand } from "./fork/apps/server/src/orchestration-v2/ProjectCommands.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer, DateTime, Stream, Schema } from "effect";
import {
  EventId,
  CommandId,
  MessageId,
  ThreadId,
  ProjectId,
  OrchestrationV2ThreadProjectionJson,
} from "@t3tools/contracts";
import type { ProviderAdapterTurnInput } from "@t3tools/provider-core/server/ProviderAdapter";
import { layerWithRegistry } from "./fork/apps/server/testkit/ProviderReplayHarness.ts";
import { OrchestratorV2 } from "./fork/apps/server/src/orchestration-v2/Orchestrator.ts";
import { ProjectionStoreV2 } from "./fork/apps/server/src/orchestration-v2/ProjectionStore.ts";
import { EventSinkV2 } from "./fork/apps/server/src/orchestration-v2/EventSink.ts";
import { layerFromAdapters } from "./fork/apps/server/src/orchestration-v2/ProviderAdapterRegistry.ts";
import { layerFromPath } from "./fork/apps/server/src/persistence/Sqlite.ts";
import { adapter, selection, type Driver } from "./adapter.ts";
import { ThreadManagementService } from "./fork/apps/server/src/orchestration-v2/ThreadManagementService.ts";
import { openWorkflows, exampleEvent, secondEvent } from "./workflows.ts";
import { sample } from "./scenarios.ts";
import {
  key,
  projectId,
  leadId,
  modes,
  makeExecutor,
  providerDriver,
  type Trace,
  type Lane,
} from "./intercom.ts";
import { recorder } from "./tape.ts";

const live = process.env.INFERENCE === "live";
const mode = live ? "live" : "simulation";
if (live && process.env.REPLAY) throw Error("Choose replay or live");
const space = "Garden calendar";
const port = Number(process.env.PORT ?? (live ? 43736 : 43735));
const dir = resolve(process.env.SPACE_DIR ?? mode);
await mkdir(dir, { recursive: true, mode: 0o700 });
const log = join(dir, "mcp.jsonl");
const activity: Trace[] = (await readFile(log, "utf8").catch(() => ""))
  .trim()
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line));
const clients = new Set<(seq: number) => void>();
let seq = 0;
const ping = () => {
  seq++;
  for (const client of clients) client(seq);
};
async function record(entry: Trace) {
  await appendFile(log, JSON.stringify(entry) + "\n");
  activity.push(entry);
  ping();
}
const encode = Schema.encodeSync(OrchestrationV2ThreadProjectionJson);
const run = Effect.runPromise;
const drivers: Driver[] = ["pi", "claudeAgent", "codex"];
let execute: (d: Driver, turn: ProviderAdapterTurnInput, signal: AbortSignal) => Promise<string>;
const adapters = drivers.map((d) => adapter(d, (turn, signal) => execute(d, turn, signal)));
const runtime = layerWithRegistry({ name: "space-2734" }, layerFromAdapters(adapters), {
  databaseLayer: layerFromPath(join(dir, "v2.sqlite")).pipe(Layer.provide(NodeServices.layer)),
  recoverOnStartup: true,
  settings: {
    providerInstances: Object.fromEntries(
      adapters.map(({ driver }) => [driver, { driver, enabled: true }]),
    ),
  },
});
const start = Effect.gen(function* () {
  const v2 = yield* OrchestratorV2;
  const store = yield* ProjectionStoreV2;
  const sink = yield* EventSinkV2;
  const read = (id: ThreadId) => run(store.getThreadProjection(id));
  const management = yield* ThreadManagementService;
  const workspaceRoot = join(dir, "empty");
  yield* Effect.promise(() => mkdir(workspaceRoot, { recursive: true }));
  const now = yield* DateTime.now;

  const commandId = CommandId.make("create-space-project");
  const planned = planProjectCommand({
    command: { type: "project.create", commandId, projectId, title: space, workspaceRoot },
    state: { project: undefined, workspaceOwner: undefined },
    eventId: EventId.make("space-created"),
    now,
  });
  if (planned._tag === "Failure") throw planned.failure;
  yield* sink.commitProjectCommand({
    commandId,
    projectId,
    commandType: "project.create",
    event: planned.success,
    acceptedAt: now,
  });
  if (!(yield* store.findThread(leadId)))
    yield* v2.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-space"),
      threadId: leadId,
      projectId,
      title: "Space lead",
      modelSelection: selection("pi"),
      ...modes,
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
  const workflowId = (id: string) => ThreadId.make("workflow:" + id);
  const flows = openWorkflows(dir, async ({ id, title, text, provider }) => {
    const threadId = workflowId(id);
    await run(
      v2.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create:" + id),
        threadId,
        projectId,
        title,
        modelSelection: selection(providerDriver(provider)),
        ...modes,
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      }),
    );
    await run(
      v2.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("start:" + id),
        messageId: MessageId.make("event:" + id),
        threadId,
        text,
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "server",
      }),
    );
    if (!live && process.env.CRASH_AFTER_ACCEPT === id) process.kill(process.pid, "SIGKILL");
    return threadId;
  });
  const tree = async () => {
    const rows: Lane[] = [];
    const visit = async (
      id: ThreadId,
      lane: string,
      parentId: ThreadId | null,
      depth: number,
      group: string,
      kind: Lane["kind"],
    ) => {
      if (rows.some((r) => r.id === id)) return;
      const p = await read(id);
      if (p.thread.projectId !== projectId || p.thread.lineage.parentThreadId !== parentId)
        throw Error("Unexpected lineage");
      rows.push({ id, lane, parentId, depth, group, kind, p });
      for (const task of p.subagents) {
        if (task.childThreadId && task.title)
          await visit(
            task.childThreadId,
            task.title,
            id,
            depth + 1,
            depth === 0 ? task.runId! : group,
            "agent",
          );
      }
    };
    await visit(leadId, "lead", null, 0, "lead", "lead");
    for (const row of flows.list()) {
      const id = workflowId(row.id);
      if (row.threadId || (row.status === "dispatching" && (await run(store.findThread(id)))))
        await visit(id, "workflow", null, 0, row.id, "workflow");
    }
    return rows;
  };
  const snapshot = async () => {
    const sequence = seq;
    const threads = (await tree()).map(({ p, ...lane }) => {
      const driver = p.thread.providerInstanceId;
      return {
        ...lane,
        provider: driver === "claudeAgent" ? "claude" : driver,
        title: p.thread.title,
        status: p.runs.at(-1)?.status ?? "idle",
        projection: encode(p),
      };
    });
    const workflows = flows
      .list()
      .map((w) => ({ ...w, status: threads.find((t) => t.id === w.threadId)?.status ?? w.status }));
    return {
      space,
      leadId,
      mode,
      sequence,
      sample,
      threads,
      workflows,
      exampleEvent,
      secondEvent,
      activity,
    };
  };
  execute = makeExecutor({
    dir,
    live,
    tree,
    record,
    management,
    v2,
    read,
    capture: recorder(process.env.RECORD, process.env.REPLAY),
  });
  yield* Effect.promise(() => flows.recover());
  seq = yield* sink.latestSequence();
  yield* sink.stream({ afterSequence: seq }).pipe(
    Stream.runForEach(() => Effect.sync(ping)),
    Effect.forkScoped,
  );
  const http = createServer(async (req, res) => {
    const path = req.url ?? "/";
    const host = req.headers.host;
    if (
      !["127.0.0.1:" + port, "localhost:" + port].includes(host ?? "") ||
      (req.headers.origin && req.headers.origin !== "http://" + host)
    )
      return res.writeHead(403).end();
    res.setHeader("Cache-Control", "no-store");
    try {
      if (path === "/api/events") {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        const send = (n: number) => res.write("data: " + n + "\n\n");
        clients.add(send);
        send(seq);
        res.on("close", () => clients.delete(send));
        return;
      }
      if (path === "/api/state")
        return res
          .writeHead(200, { "Content-Type": "application/json" })
          .end(JSON.stringify(await snapshot()));
      if (
        ["/api/send", "/api/stop", "/api/retry", "/api/workflow"].includes(path) &&
        req.method === "POST" &&
        req.headers["content-type"]?.includes("application/json")
      ) {
        let body = "";
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 16384) throw Error("Input too long");
        }
        const data = JSON.parse(body);
        const json = (value: unknown) =>
          res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(value));
        if (path === "/api/workflow") {
          const receipt = await flows.ingest(data);
          ping();
          return json(receipt);
        }
        const id = ThreadId.make(z.string().parse(data.threadId));
        const row = (await tree()).find((t) => t.id === id);
        if (!row) return res.writeHead(403).end('{"error":"Unknown thread"}');
        if (path === "/api/stop") {
          if (data.runId && row.p.runs.at(-1)?.id !== data.runId)
            return res.writeHead(409).end('{"error":"Run changed"}');
          await run(
            v2.dispatch({
              type: "thread.stop",
              threadId: id,
              commandId: CommandId.make(randomUUID()),
              stopDelegatedTasks: true,
            }),
          );
          return json({ ok: true });
        }
        if (path === "/api/retry") {
          const last = row.p.runs.at(-1);
          const original = row.p.messages[0];
          if (
            row.kind !== "workflow" ||
            !original ||
            !last ||
            last.id !== data.runId ||
            !["cancelled", "interrupted", "failed"].includes(last.status)
          )
            return res.writeHead(409).end('{"error":"No matching stopped workflow"}');
          const retry = "retry:" + key(row.id, last.id);
          await run(
            v2.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(retry),
              messageId: MessageId.make(retry),
              threadId: id,
              text: original.text,
              attachments: [],
              dispatchMode: { type: "start_immediately" },
              createdBy: "agent",
              creationSource: "server",
            }),
          );
          return json({ ok: true });
        }
        if (row.kind === "workflow")
          return res.writeHead(403).end('{"error":"Workflow input is event-only"}');
        const text = z.string().trim().min(1).max(4000).parse(data.text);
        const ref = key(id, z.string().max(120).optional().parse(data.requestId) ?? randomUUID());
        const messageId = MessageId.make("ask:" + ref);
        const prior = row.p.messages.find((m) => m.id === messageId);
        if (prior && prior.text !== text)
          return res.writeHead(409).end('{"error":"Request ID already used"}');
        await run(
          v2.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("ask:" + ref),
            threadId: id,
            messageId,
            text,
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
            createdBy: "user",
            creationSource: "web",
          }),
        );
        const accepted = (await read(id)).messages.find((m) => m.id === messageId);
        if (!accepted || accepted.text !== text)
          return res.writeHead(409).end('{"error":"Request ID already used"}');
        return json({ ok: true, messageId });
      }
      const file = path === "/" ? "/index.html" : path;
      if (!/^\/(assets\/)?[\w.-]+\.(js|css|html|svg|woff2|png)$/.test(file))
        return res.writeHead(404).end();
      const data = await readFile(join("web/dist", file));
      const type = {
        ".js": "text/javascript",
        ".css": "text/css",
        ".html": "text/html",
        ".svg": "image/svg+xml",
        ".woff2": "font/woff2",
        ".png": "image/png",
      }[extname(file)];
      res.writeHead(200, { "Content-Type": type ?? "application/octet-stream" }).end(data);
    } catch (error) {
      console.error(error);
      if (!res.headersSent) res.writeHead(400, { "Content-Type": "application/json" });
      res.end('{"error":"Could not complete this request. Check the local runner."}');
    }
  });
  http.listen(port, "127.0.0.1", () => console.log("Listening", port));
  yield* Effect.promise(
    () =>
      new Promise<void>((done) => {
        const stop = () => {
          flows.close();
          http.closeAllConnections();
          http.close(() => done());
        };
        process.once("SIGTERM", stop);
        process.once("SIGINT", stop);
      }),
  );
});
await run(start.pipe(Effect.scoped, Effect.provide(runtime)));
