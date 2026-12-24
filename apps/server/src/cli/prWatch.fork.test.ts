import type { PullRequestComment } from "@t3tools/contracts/pullRequest";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import { pullRequestWatchStep, type PullRequestWatchStepInput } from "./prWatch.fork.ts";

const START = Date.parse("2026-11-30T00:00:00.000Z");

const reply = (login: string, minutes: number): PullRequestComment => ({
  id: `${login}-${minutes}`,
  kind: "issue-comment",
  author: { login, name: null, avatarUrl: null },
  body: `${login} reviewed this.`,
  createdAt: DateTime.formatIso(DateTime.makeUnsafe(START + minutes * 60_000)),
  url: `https://github.com/o/r/pull/1#${login}`,
  path: null,
  reviewState: null,
});

const pass = (
  remarks: ReadonlyArray<PullRequestComment>,
  minutes: number,
  watch?: PullRequestWatchStepInput["watch"],
  checks: PullRequestWatchStepInput["detail"]["checks"] = [
    { name: "ci", status: "pending", description: null, url: null },
  ],
) =>
  pullRequestWatchStep({
    ...(watch !== undefined && { watch }),
    detail: {
      capabilities: {
        diff: true,
        comment: true,
        actions: [],
        mergeMethods: [],
        search: false,
        review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
        reviewers: { request: false, listCandidates: false },
        checksAlwaysReport: true,
      },
      headSha: "aaaaaaaaaa",
      checks,
      mergeability: "mergeable",
      viewer: "agent-user",
      author: { login: "agent-user", name: null, avatarUrl: null },
      baseBranch: "main",
    },
    remarks,
    now: START + minutes * 60_000,
  });

const replied = (lines: ReadonlyArray<string>) =>
  ["old-bot", "coderabbitai", "macroscopeapp"].filter((login) =>
    lines.some((line) => line.includes(`https://github.com/o/r/pull/1#${login}`)),
  );

describe("pullRequestWatchStep", () => {
  it("wakes once per bot reply when the caller keeps next between passes", () => {
    const start = pass([reply("old-bot", -5)], 0);
    assert.deepStrictEqual(start.lines, []);

    const first = pass([reply("old-bot", -5), reply("coderabbitai", 2)], 2, start.next);
    assert.deepStrictEqual(replied(first.lines), ["coderabbitai"]);

    const second = pass(
      [reply("old-bot", -5), reply("coderabbitai", 2), reply("macroscopeapp", 4)],
      4,
      first.next,
    );
    assert.deepStrictEqual(replied(second.lines), ["macroscopeapp"]);
  });

  it("keeps a failure from before the watch quiet while other checks run", () => {
    const start = pass([], 0, undefined, [
      { name: "lint", status: "failure", description: null, url: null },
      { name: "ci", status: "pending", description: null, url: null },
    ]);
    assert.deepStrictEqual(start.lines, []);
  });
});
