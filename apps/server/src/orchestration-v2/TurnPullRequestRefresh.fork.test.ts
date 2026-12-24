import { assert, it } from "@effect/vitest";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type {
  OrchestrationV2ThreadShell,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestRefreshEvent } from "@t3tools/contracts/pullRequest";
import { fakePullRequestProvider } from "@t3tools/source-control-testing/fakeSourceControlDriver";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { makePullRequestServiceHarness } from "../../testkit/PullRequestServiceHarness.ts";
import { mayWriteToHostFork, refreshAfterTurnFork } from "./TurnPullRequestRefresh.fork.ts";

const github = fakePullRequestProvider("github");
const projectId = ProjectId.make("p1");
const repository = "acme/web";
const project: OrchestrationProjectShell = {
  id: projectId,
  title: "web",
  workspaceRoot: "/a",
  repositoryIdentity: {
    canonicalKey: `github.com/${repository}`,
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: `https://github.com/${repository}.git`,
    },
    provider: github.kind,
    displayName: repository,
  },
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-07-01T00:00:00Z",
  updatedAt: "2026-07-01T00:00:00Z",
};
const reference = (number: number) => ({ projectId, host: "github.com", repository, number });

const openPullRequest = (number: number) => ({
  number,
  title: `Change ${number}`,
  url: `https://github.com/${repository}/pull/${number}`,
  state: "open" as const,
  isDraft: false,
  author: { login: "octocat", name: null, avatarUrl: null },
  headBranch: `change-${number}`,
  baseBranch: "main",
  createdAt: "2026-07-02T00:00:00Z",
  updatedAt: "2026-07-02T00:00:00Z",
  additions: 1,
  deletions: 1,
  mergeability: "mergeable" as const,
  reviewRequestLogins: [],
  labels: [],
  body: "",
  changedFiles: 1,
  mergedAt: null,
  closedAt: null,
  reviewers: [],
  checks: [],
  mergeCapabilities: { merge: true, squash: true, rebase: true },
  viewerPermissions: {
    actions: ["merge"] as const,
    comment: true,
    resolve: true,
    verdicts: ["comment"] as const,
    requestReviewers: true,
  },
});

/** Every detail and checks read is one PullRequestCore query, which GitHub bills at one point. */
const makeLane = Effect.fn(function* (
  linksOf: (thread: string) => ReadonlyArray<number>,
  latency: Effect.Effect<void> = Effect.void,
) {
  const reads: number[] = [];
  const { service } = yield* makePullRequestServiceHarness({
    projects: [project],
    providers: [
      fakePullRequestProvider("github", {
        getChangeRequest: ({ number }) =>
          Effect.sync(() => reads.push(number)).pipe(
            Effect.andThen(latency),
            Effect.as(openPullRequest(number)),
          ),
        getChangeRequestChecks: ({ number }) =>
          Effect.sync(() => reads.push(number)).pipe(
            Effect.andThen(latency),
            Effect.as({ state: "open" as const, checks: [] }),
          ),
      }),
    ],
  });
  const events: PullRequestRefreshEvent[] = [];
  yield* service.subscribeRefreshEvents.pipe(
    Stream.runForEach((event) => Effect.sync(() => events.push(event))),
    Effect.forkScoped({ startImmediately: true }),
  );
  let command = "";
  const refresh = refreshAfterTurnFork({
    pullRequests: service,
    projections: {
      getTurnItemTail: () =>
        Effect.succeed([{ type: "command_execution", input: command } as OrchestrationV2TurnItem]),
      getThreadShell: (threadId) =>
        Effect.succeed({
          pullRequests: linksOf(threadId).map((number) => ({
            ...reference(number),
            url: `https://github.com/${repository}/pull/${number}`,
            source: "agent",
            snapshot: null,
          })),
        } as unknown as OrchestrationV2ThreadShell),
    },
  });
  return {
    service,
    reads,
    events,
    endTurn: (thread: string, ran: string) => {
      command = ran;
      return refresh(projectId, { threadId: ThreadId.make(thread), id: RunId.make("run") });
    },
  };
});

const matches = (event: PullRequestRefreshEvent, number: number) =>
  event.scope?.reference === undefined || event.scope.reference.number === number;

it.effect("a finished turn re-reads its own pull request, and every one after a host write", () =>
  Effect.gen(function* () {
    const lane = yield* makeLane((thread) => (thread === "one" ? [1] : [2]));
    const read = Effect.forEach([1, 2], (number) =>
      lane.service.detail({ ...reference(number), allowStale: false }),
    );
    yield* read;
    lane.reads.length = 0;

    yield* lane.endTurn("one", "gh pr view 2 && git status");
    yield* read;
    assert.deepStrictEqual(lane.reads, [1]);
    lane.reads.length = 0;

    yield* lane.endTurn("one", "gh pr edit 2 --title New");
    yield* read;
    assert.deepStrictEqual(lane.reads, [1, 2]);
  }),
);

/**
 * One hour with 30 open pull requests, one lane each, and a parent lane linked to the 8 that are
 * on screen. 300 turns end, one in eight after a host write. Readers poll as the client does.
 */
const hourOfReads = Effect.fn(function* (scoped: boolean) {
  const shown = [1, 2, 3, 4, 5, 6, 7, 8];
  const lane = yield* makeLane(
    (thread) => (thread === "0" ? shown : [Number(thread)]),
    Effect.sleep("900 millis"),
  );
  const due = shown.map((number) => ({ number, detail: 0, checks: 0 }));
  for (let second = 0, turn = 0; second < 3_600; second++) {
    if (second % 12 === 6) {
      yield* scoped
        ? lane.endTurn(String(turn % 31), turn % 8 === 0 ? "gh pr edit 9 --title New" : "ls")
        : lane.service.refreshAfterTurn(projectId);
      turn++;
    }
    yield* TestClock.adjust("1 second");
    const events = lane.events.splice(0);
    yield* Effect.forEach(
      due,
      (row) => {
        const refreshed = events.some((event) => matches(event, row.number));
        const detail = refreshed || second >= row.detail;
        const checks = refreshed || second >= row.checks;
        if (detail) row.detail = second + 65;
        if (checks) row.checks = second + 60;
        return Effect.all(
          [
            detail ? lane.service.detail(reference(row.number)) : Effect.void,
            checks ? lane.service.checks(reference(row.number)) : Effect.void,
          ],
          { concurrency: "unbounded", discard: true },
        );
      },
      { concurrency: "unbounded", discard: true },
    ).pipe(Effect.forkScoped({ startImmediately: true }));
  }
  return lane.reads.length;
});

it.effect("finished turns do not spend the shared host quota on other lanes' pull requests", () =>
  Effect.gen(function* () {
    const before = yield* hourOfReads(false);
    const after = yield* hourOfReads(true);
    const points = `${before} points an hour when every turn refreshes everything, ${after} now`;
    assert.isBelow(after, before / 2, points);
  }),
);

it.each([
  ["gh pr view 12 --json state && gh -R a/b run watch 3", false],
  ["/bin/zsh -lc 'gh api repos/a/b/pulls/1 --jq .state'", false],
  ["cat high/ghost.txt", false],
  ["gh pr merge 12 --squash", true],
  ["gh pr view 12; gh -R a/b pr edit 12", true],
  ["gh api repos/a/b/pulls/1 --jq '.a | .b' -X PATCH", true],
])("%s may write to the host: %s", (command, expected) => {
  assert.strictEqual(mayWriteToHostFork(command), expected);
});
