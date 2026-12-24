import { expect, it } from "@effect/vitest";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as Colleagues from "../../../collaborator/Colleagues.fork.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ColleagueToolkitHandlersLiveFork } from "./handlers.fork.ts";
import { ColleagueToolkitFork } from "./tools.fork.ts";

const unknown = new Colleagues.ColleagueUnknownNameErrorFork({ asked: "Pat", saved: ["Jo"] });
const caller = ThreadId.make("caller");
const callerShell = {
  id: caller,
  deletedAt: null,
  archivedAt: null,
  providerInstanceId: ProviderInstanceId.make("claudeAgent"),
  activeRunId: RunId.make("run-1"),
  latestRunId: RunId.make("run-1"),
  runtimeMode: "full-access",
  interactionMode: "default",
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: caller },
} as never;
const scope: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("env-sam"),
  requestNamespace: "colleague",
  thread: {
    threadId: caller,
    providerSessionId: "session-1",
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
  },
  client: undefined,
  capabilities: new Set(["orchestration" as const]),
  issuedAt: 0,
};
const colleaguesAs = (invocation: McpInvocationContext.McpInvocationScope) =>
  Layer.mergeAll(
    Layer.mock(Colleagues.ColleaguesFork)({
      threadsOf: () => Effect.fail(unknown),
      threadOf: () => Effect.fail(unknown),
      queueFromAgent: ({ colleague, threadId }) =>
        threadId === "shared"
          ? Effect.succeed({ colleague: "Jo" })
          : threadId === "read-only"
            ? Effect.fail(new Colleagues.ColleagueThreadReadOnlyErrorFork({ colleague: "Jo" }))
            : Effect.fail(new Colleagues.ColleagueThreadRefusedErrorFork({ colleague, threadId })),
    }),
    Layer.succeed(McpInvocationContext.McpInvocationContext, invocation),
    // The user's own run, which only they wrote in.
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: () => Effect.succeed(callerShell),
      getThreadRecords: () => Effect.succeed({ thread: callerShell, messages: [] } as never),
    }),
  );
const colleagues = colleaguesAs(scope);
const toolkitWith = (layer: typeof colleagues) =>
  ColleagueToolkitFork.pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(ColleagueToolkitHandlersLiveFork).pipe(
        Layer.provide(layer),
      ),
    ),
  );

it.effect("an unknown colleague is the agent's mistake on both tools", () =>
  Effect.gen(function* () {
    const toolkit = yield* toolkitWith(colleagues);
    const threadId = ThreadId.make("shared");
    for (const failed of [
      yield* toolkit
        .handle("t3_colleague_threads", { colleague: "Pat" })
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(colleagues)),
      yield* toolkit
        .handle("t3_colleague_thread_read", { colleague: "Pat", threadId })
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(colleagues)),
    ]) {
      expect(failed).toMatchObject([
        { isFailure: true, result: { code: "invalid_request", message: unknown.message } },
      ]);
    }
  }),
);

it.effect("an agent's send queues where its user may send, and is refused plainly elsewhere", () =>
  Effect.gen(function* () {
    const send = (layer: typeof colleagues, threadId: string) =>
      toolkitWith(layer).pipe(
        Effect.flatMap((toolkit) =>
          toolkit.handle("t3_colleague_thread_send", {
            colleague: "jo",
            threadId: ThreadId.make(threadId),
            text: "hello",
          }),
        ),
        Stream.unwrap,
        Stream.runCollect,
        Effect.provide(layer),
      );
    expect(yield* send(colleagues, "shared")).toMatchObject([
      { isFailure: false, result: { colleague: "Jo", threadId: "shared" } },
    ]);
    const [refused] = yield* send(colleagues, "private");
    expect(refused).toMatchObject({ isFailure: true, result: { code: "capability_denied" } });
    const [readOnly] = yield* send(colleagues, "read-only");
    expect(readOnly).toMatchObject({ isFailure: true, result: { code: "capability_denied" } });
    // A call with no thread has no run the user can be shown to have started.
    const [threadless] = yield* send(colleaguesAs({ ...scope, thread: undefined }), "shared");
    expect(threadless).toMatchObject({ isFailure: true, result: { code: "capability_denied" } });
    const linked = { sessionId: "link-1", label: "Laptop", access: "auto", linked: true };
    const [fromLink] = yield* send(colleaguesAs({ ...scope, client: linked } as never), "shared");
    expect(fromLink).toMatchObject({ isFailure: true, result: { code: "capability_denied" } });
    // Each refusal gives its own reason; a link-limited caller hears the send's, not another tool's.
    const [notShared, onlyReads, notUsers, linkRefused] = [
      refused,
      readOnly,
      threadless,
      fromLink,
    ].map((failed) => (failed!.result as OrchestratorMcpFailure).message);
    expect(new Set([notShared, onlyReads, notUsers]).size).toBe(3);
    expect(linkRefused).toMatch(/colleague/);
  }),
);
