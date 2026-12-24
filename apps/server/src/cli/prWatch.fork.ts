// `t3 pr-watch-step`: one pass of the PR watch wake rule for callers outside the server, such as
// `rsi pr watch`. The caller reads the host, keeps `next` between passes, and wakes on `lines`.
import { PullRequestComment, PullRequestDetail } from "@t3tools/contracts/pullRequest";
import { ThreadPullRequestWatch } from "@t3tools/contracts/threadPullRequest";
import { rollupCheckStatuses } from "@t3tools/source-control-core/server/pullRequestChecks";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import * as Struct from "effect/Struct";
import * as Command from "effect/cli/Command";

import { changeLines, evaluatePullRequestWatch } from "../orchestration-v2/pullRequestWatch.ts";

export const PullRequestWatchStepInput = Schema.Struct({
  /** The last pass's `next`; absent starts a watch, and that pass is its baseline. */
  watch: Schema.optional(ThreadPullRequestWatch),
  detail: PullRequestDetail.mapFields(
    Struct.pick([
      "capabilities",
      "headSha",
      "checks",
      "mergeability",
      "viewer",
      "author",
      "rebaseRequired",
      "mergeQueueRemoval",
      "baseBranch",
    ]),
  ),
  /** Every remark the host lists; null when the read was incomplete, so none advance. */
  remarks: Schema.NullOr(Schema.Array(PullRequestComment)),
  now: Schema.Number,
});
export type PullRequestWatchStepInput = typeof PullRequestWatchStepInput.Type;

/** A start watch matching the server's: earlier remarks and green checks are history. */
const startWatch = (input: PullRequestWatchStepInput): ThreadPullRequestWatch => {
  const startedAt = DateTime.formatIso(DateTime.makeUnsafe(input.now));
  return {
    startedAt,
    headSha: null,
    failedChecks: [],
    passed: false,
    passedChecks: [],
    conflicting: false,
    awaitingBaseline: "all",
    // The server seeds from the host's rollup, where a failure outranks pending.
    ...(rollupCheckStatuses(
      input.detail.checks
        .filter((check) => check.placeholder !== true)
        .map((check) => check.status),
    ) === "pending" && { checksPending: true }),
    remarksThrough: startedAt,
    remarkIds: [],
    wakes: 0,
  };
};

export function pullRequestWatchStep(input: PullRequestWatchStepInput) {
  const report = evaluatePullRequestWatch(
    input.watch ?? startWatch(input),
    input.detail,
    input.remarks,
    input.now,
  );
  // The server's change lines, without its wake framing: that tells a T3 thread how T3 wakes it.
  const context = {
    baseBranch: input.detail.baseBranch,
    commit: report.next.headSha === null ? "" : ` on ${report.next.headSha.slice(0, 7)}`,
  };
  const lines = report.changes.flatMap((change) => changeLines(change, context));
  return { next: report.next, exhausted: report.exhausted, lines };
}

const PullRequestWatchStepOutput = Schema.Struct({
  next: ThreadPullRequestWatch,
  exhausted: Schema.Boolean,
  lines: Schema.Array(Schema.String),
});

const decodeInput = Schema.decodeUnknownEffect(Schema.fromJsonString(PullRequestWatchStepInput));
const encodeOutput = Schema.encodeEffect(Schema.fromJsonString(PullRequestWatchStepOutput));

const runStep = Effect.fn("cli.prWatchStep.run")(function* () {
  const stdio = yield* Stdio.Stdio;
  const input = yield* decodeInput(yield* stdio.stdin.pipe(Stream.decodeText(), Stream.mkString));
  const output = yield* encodeOutput(pullRequestWatchStep(input));
  yield* Stream.make(`${output}\n`).pipe(Stream.run(stdio.stdout()));
});

export const pullRequestWatchStepCommand = Command.make("pr-watch-step").pipe(
  Command.withDescription(
    "Read one PR watch pass as JSON on stdin; print its next watch and wake lines as JSON.",
  ),
  Command.unlisted,
  Command.withHandler(runStep),
);
