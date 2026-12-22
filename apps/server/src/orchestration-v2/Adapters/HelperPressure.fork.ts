import type { HookCallback, HookInput } from "@anthropic-ai/claude-agent-sdk";
import type { ThreadId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";

import {
  type HelperPressureNotice,
  helperPressureNotice,
} from "../../mcp/helperPressureNotice.fork.ts";
import type { ClaudeAgentSdkQueryOptions } from "./ClaudeAdapterSupport.ts";

const BATCH_MAX_AGE_MS = 60_000;

const starterOf = (input: HookInput) => input.agent_id ?? "main";

/**
 * Claude reads hook context only once the whole tool batch ends, which for a foreground `Agent` is
 * after its work. So when another machine has room, the batch's starts are held once with the
 * notice as the reason, and the same call starts here when repeated.
 */
function claudeHelperPressureHooks(
  read: (starter: string) => Promise<HelperPressureNotice | undefined>,
  currentTime: () => Promise<number>,
) {
  const batches = new Map<
    string,
    {
      readonly openedAt: number;
      readonly notice: Promise<HelperPressureNotice | undefined>;
      readonly held: Set<string>;
    }
  >();
  const onStart: HookCallback = async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const starter = starterOf(input);
    const now = await currentTime();
    const last = batches.get(starter);
    // Claude Code without PostToolBatch never ends a batch, so age or a repeated call ends it too.
    const open = last !== undefined && now - last.openedAt < BATCH_MAX_AGE_MS ? last : undefined;
    const batch = open ?? { openedAt: now, notice: read(starter), held: new Set<string>() };
    if (open === undefined) batches.set(starter, batch);
    const notice = await batch.notice;
    const call = JSON.stringify(input.tool_input);
    if (notice?.hasRoomElsewhere !== true || batch.held.has(call)) {
      batches.delete(starter);
      return notice === undefined || notice.hasRoomElsewhere || open !== undefined
        ? {}
        : { hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: notice.text } };
    }
    batch.held.add(call);
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: `Not started yet. ${notice.text} To start it here, make the same call again.`,
      },
    };
  };
  const onBatchEnd: HookCallback = async (input) => {
    batches.delete(starterOf(input));
    return {};
  };
  return {
    PreToolUse: [{ matcher: "Agent|Task", hooks: [onStart] }],
    PostToolBatch: [{ hooks: [onBatchEnd] }],
  };
}

export function applyClaudeHelperPressure(
  options: ClaudeAgentSdkQueryOptions,
  threadId: ThreadId,
  runPromise: <A>(effect: Effect.Effect<A>) => Promise<A>,
): void {
  options.hooks = {
    ...options.hooks,
    ...claudeHelperPressureHooks(
      (starter) => runPromise(helperPressureNotice(threadId, starter)),
      () => runPromise(Clock.currentTimeMillis),
    ),
  };
}

/** Codex's `spawn_agent` returns while the child works, so a note in the parent's history is in time. */
export const noteCodexHelperPressure = Effect.fn("HelperPressure.noteCodex")(function* <E>(
  input: {
    readonly threadId: ThreadId;
    readonly parentNativeThreadId: string | null | undefined;
    readonly resumed: boolean | undefined;
  },
  inject: (params: {
    readonly threadId: string;
    readonly items: ReadonlyArray<Schema.Json>;
  }) => Effect.Effect<unknown, E>,
) {
  const parent = input.parentNativeThreadId;
  if (parent == null || input.resumed === true) return;
  const notice = yield* helperPressureNotice(input.threadId, parent);
  if (notice === undefined) return;
  yield* inject({
    threadId: parent,
    items: [
      {
        type: "message",
        role: "developer",
        content: [
          {
            type: "input_text",
            text: `<host_pressure>Started here. ${notice.text}</host_pressure>`,
          },
        ],
      },
    ],
  }).pipe(
    Effect.timeout("10 seconds"),
    Effect.catch((cause) => Effect.logWarning("Failed to note host pressure to Codex.", { cause })),
  );
});
