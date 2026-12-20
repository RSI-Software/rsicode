// Fork-owned handlers for the thread watch MCP tools (thread-watch). A thread watches as itself;
// an outside client as its session, and polls the `thread.watch` event for what its watches find.
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { linkedEnvironmentsOff } from "../../../peer/PeerForwarding.ts";
import { clientWatcherId } from "../../../threadWatch/ThreadWatchOutbox.fork.ts";
import {
  ThreadWatchServiceFork,
  type Watcher,
} from "../../../threadWatch/ThreadWatchService.fork.ts";
import { assertNotLinked } from "../../linkOrigin.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  assertLiveCaller,
  loadCaller,
  readCaller,
  threadNotFound,
  unavailable,
} from "../../threadAccess.ts";
import { ThreadWatchToolkitFork } from "./tools.fork.ts";

const watcherOf = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (scope.thread !== undefined) {
    yield* loadCaller().pipe(Effect.flatMap(assertLiveCaller));
    return { kind: "thread", id: scope.thread.threadId } satisfies Watcher;
  }
  const client = clientWatcherId(scope);
  if (client === undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Only an agent in a T3 thread or a signed-in MCP client can watch threads.",
    });
  }
  return { kind: "client", id: client } satisfies Watcher;
});

export const ThreadWatchToolkitHandlersLiveFork = McpToolAccess.toLayer(ThreadWatchToolkitFork, {
  t3_thread_watch: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const watcher = yield* watcherOf;
      // The caller must be able to read the thread it watches.
      const caller = yield* readCaller();
      const { threads, scope } = caller;
      if (input.environmentId !== undefined && input.environmentId !== scope.environmentId) {
        if (scope.linkedEnvironments === false) return yield* linkedEnvironmentsOff;
        yield* assertNotLinked(caller, "watch threads in linked environments");
      } else {
        const shell = yield* threads
          .getThreadShell(input.threadId)
          .pipe(Effect.mapError(unavailable));
        if (shell === null || shell.deletedAt !== null)
          return yield* threadNotFound(threads, scope, input.threadId, "The thread was not found.");
      }
      return yield* ThreadWatchServiceFork.use((watches) => watches.watch(watcher, input));
    }),
  ),
  t3_thread_unwatch: McpToolAccess.reads((input) =>
    watcherOf.pipe(
      Effect.flatMap((watcher) =>
        ThreadWatchServiceFork.use((watches) => watches.unwatch(watcher, input)),
      ),
    ),
  ),
  t3_thread_watches: McpToolAccess.reads(() =>
    watcherOf.pipe(
      Effect.flatMap((watcher) => ThreadWatchServiceFork.use((watches) => watches.list(watcher))),
    ),
  ),
  // On the watched machine: a linked environment's follower asks what changed. It reads as the
  // link, with the same thread rule as `t3_thread_wait`; a thread it cannot see comes back gone.
  t3_thread_changes: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { scope } = yield* readCaller();
      if (scope.client?.linked !== true)
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Only a linked environment following its thread watches can ask this.",
        });
      return yield* ThreadWatchServiceFork.use((watches) => watches.changes(input));
    }),
  ),
});
