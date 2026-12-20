import { assert, it } from "@effect/vitest";

import {
  buildGuardInput,
  commitFilesArguments,
  parseCommitFiles,
  matchReplayCounterparts,
  squashedMembers,
  withFixupOwnerTrailers,
  resolveGuardedCommits,
} from "./fork-git-reader.ts";
import { hookGuardWarnings } from "./lib/fork-hook-guard.ts";

const RS = "";

it("pairs each commit with the files it touches", () => {
  const raw = `${RS}aaa\n\nfirst.ts\nsecond.ts\n${RS}bbb\n\nthird.ts\n`;
  assert.deepStrictEqual(
    [...parseCommitFiles(raw)],
    [
      ["aaa", ["first.ts", "second.ts"]],
      ["bbb", ["third.ts"]],
    ],
  );
  assert.deepStrictEqual(commitFilesArguments(["aaa"]).slice(2, 4), ["show", "--name-only"]);
});

it("keeps every bounded replay commit for line-level guard filtering", () => {
  const commits = [
    {
      sha: "same",
      short: "same",
      subject: "feat: same",
      domain: "example",
      tier: "core",
    },
    {
      sha: "changed",
      short: "changed",
      subject: "feat: changed",
      domain: "example",
      tier: "core",
    },
    {
      sha: "new",
      short: "new",
      subject: "feat: new",
      domain: "example",
      tier: "core",
    },
    {
      sha: "duplicate",
      short: "duplicate",
      subject: "feat: duplicate",
      domain: "example",
      tier: "core",
    },
  ];
  const git = {
    run: (args: ReadonlyArray<string>) => {
      assert.deepStrictEqual(args, ["rev-list", "since..head"]);
      return commits.map(({ sha }) => sha).join("\n");
    },
  };
  const options = {
    base: null,
    head: "head",
    target: "target",
    typecheck: false,
    since: "since",
    replayOf: "origin/rsi",
  } as const;
  const range = { base: "base", head: "head", target: "target" };

  assert.deepStrictEqual(
    resolveGuardedCommits(git, options, range, commits).map(({ sha }) => sha),
    ["same", "changed", "new", "duplicate"],
  );
});

it("credits a replayed line only once and only at its upstream rename destination", () => {
  const git = {
    run: (args: ReadonlyArray<string>) => {
      if (args[0] === "merge-base") return "old-base";
      if (args.includes("old-base..landed")) return `original\x1ffix: adapter${RS}`;
      if (args[0] === "diff" && args.slice(-2).join(" ") === "old-base target") {
        return "R093\0AdapterV2.ts\0Adapter.ts\0";
      }
      if (args.at(-1) === "original") return "+++ b/AdapterV2.ts\n+claim();";
      return "";
    },
    readBlobs: () => new Map<string, string>(),
  };
  const range = { base: "target", head: "head", target: "target" };
  const commit = { sha: "head", short: "head", subject: "fix: adapter", domain: "example" };
  const guard = buildGuardInput(
    git,
    { ...range, typecheck: false, since: null, replayOf: "landed" },
    range,
    [commit],
    new Map(),
  );
  const files = ["Adapter.ts", "Other.ts"];
  const warnings = hookGuardWarnings({
    commit,
    files,
    upstreamFiles: new Set(files),
    changedLines: new Map([
      ["Adapter.ts", { added: ["claim();", "claim();", "extra();"] }],
      ["Other.ts", { added: ["claim();"] }],
    ]),
    replayAddedLines: guard?.replayAddedLines?.get(commit.sha),
  });
  assert.include(warnings[0] ?? "", "Adapter.ts: 2 added line(s)");
  assert.include(warnings[1] ?? "", "Other.ts: 1 added line(s)");
});

it("matches duplicate replay subjects by oldest-first ordinal", () => {
  const matches = matchReplayCounterparts(
    [
      { sha: "replayed-1", subject: "duplicate" },
      { sha: "replayed-2", subject: "other" },
      { sha: "replayed-3", subject: "duplicate" },
      { sha: "replayed-surplus", subject: "duplicate" },
    ],
    new Map([
      ["duplicate", ["original-1", "original-2"]],
      ["other", ["original-other"]],
    ]),
  );
  assert.deepStrictEqual(
    [...matches],
    [
      ["replayed-1", ["original-1"]],
      ["replayed-2", ["original-other"]],
      ["replayed-3", ["original-2"]],
    ],
  );
});

it("reads the squashed members a rewrite lists, ignoring surrounding prose", () => {
  assert.deepStrictEqual(
    squashedMembers(
      "Squashes:\n\n- 9f318b69a9 fix(fork): one\n- ea63ce4dae fix(fork): two\n\nFork-Domain: distribution\n",
    ),
    [
      { sha: "9f318b69a9", line: "fix(fork): one" },
      { sha: "ea63ce4dae", line: "fix(fork): two" },
    ],
  );
  assert.deepStrictEqual(squashedMembers("Squashes: none listed\n\nFork-Domain: x\n"), []);
  assert.deepStrictEqual(squashedMembers("Fork-Domain: x\n"), []);
});

const member = (sha: string, line = "unlisted") => ({ sha, line });

it("matches every squashed member by sha prefix, else its subject, and leaves the subject ordinal alone", () => {
  const matches = matchReplayCounterparts(
    [
      { sha: "squash", subject: "duplicate", squashes: [member("aaaa111"), member("bbbb222")] },
      { sha: "plain", subject: "duplicate" },
      { sha: "unlisted", subject: "other", squashes: [member("ffff999")] },
      {
        sha: "folded",
        subject: "feat: lead",
        squashes: [
          member("1111aaa", "feat: lead"),
          member("2222bbb", "fix: follow-up (RSI-Software/rsicode#7)"),
        ],
      },
      { sha: "later", subject: "fix: follow-up" },
    ],
    new Map([
      ["duplicate", ["aaaa1111111", "bbbb2222222"]],
      ["other", ["cccc3333333"]],
      ["feat: lead", ["dddd4444444"]],
      ["fix: follow-up", ["eeee5555555"]],
    ]),
    ["aaaa1111111", "bbbb2222222", "cccc3333333", "dddd4444444", "eeee5555555"],
  );
  // A member's subject twin never takes a later commit's own ordinal.
  assert.deepStrictEqual(
    [...matches],
    [
      ["squash", ["aaaa1111111", "bbbb2222222"]],
      ["plain", ["aaaa1111111"]],
      ["unlisted", ["cccc3333333"]],
      ["folded", ["dddd4444444", "eeee5555555"]],
      ["later", ["eeee5555555"]],
    ],
  );
});

it("adds the fixups the sync folds into an owner to its replay match", () => {
  const matches = matchReplayCounterparts(
    [
      { sha: "replayed-owner", subject: "fix: owner" },
      { sha: "replayed-squash", subject: "fix: squash", squashes: [member("aaaa111")] },
    ],
    new Map([
      ["fix: owner", ["original-owner"]],
      ["fixup! fix: owner", ["original-fixup-1", "original-fixup-2"]],
      ["fix: squash", ["aaaa1111111"]],
      ["fixup! fix: squash", ["original-squash-fixup"]],
    ]),
    ["aaaa1111111"],
  );
  assert.deepStrictEqual(
    [...matches],
    [
      ["replayed-owner", ["original-owner", "original-fixup-1", "original-fixup-2"]],
      ["replayed-squash", ["aaaa1111111", "original-squash-fixup"]],
    ],
  );
});

it("reads a squash-landed fixup as the owner it names", () => {
  const matches = matchReplayCounterparts(
    [
      { sha: "replayed-owner", subject: "fix: owner" },
      { sha: "replayed-numbered", subject: "fix: numbered (#219)" },
    ],
    new Map([
      ["fix: owner", ["original-owner"]],
      ["fixup! fix: owner (#1600)", ["landed-fixup"]],
      ["fix: numbered (#219)", ["original-numbered"]],
      ["fixup! fix: numbered (#219)", ["direct-fixup"]],
      ["fixup! fix: numbered (#219) (#1601)", ["landed-numbered-fixup"]],
    ]),
  );
  assert.deepStrictEqual(
    [...matches],
    [
      ["replayed-owner", ["original-owner", "landed-fixup"]],
      ["replayed-numbered", ["original-numbered", "direct-fixup", "landed-numbered-fixup"]],
    ],
  );
  assert.deepStrictEqual(
    withFixupOwnerTrailers([
      { sha: "owner", short: "owner", subject: "fix: owner", domain: "example", tier: "core" },
      { sha: "fixup", short: "fixup", subject: "fixup! fix: owner (#1600)" },
    ]).map(({ sha, domain, tier }) => ({ sha, domain, tier })),
    [
      { sha: "owner", domain: "example", tier: "core" },
      { sha: "fixup", domain: "example", tier: "core" },
    ],
  );
});

it("scans a trailer-free fixup as the commit it names", () => {
  assert.deepStrictEqual(
    withFixupOwnerTrailers([
      { sha: "owner", short: "owner", subject: "fix: owner", domain: "example", tier: "core" },
      { sha: "fixup", short: "fixup", subject: "fixup! fix: owner" },
      { sha: "orphan", short: "orphan", subject: "fixup! fix: missing" },
    ]).map(({ sha, domain, tier }) => ({ sha, domain, tier })),
    [
      { sha: "owner", domain: "example", tier: "core" },
      { sha: "fixup", domain: "example", tier: "core" },
      { sha: "orphan", domain: undefined, tier: undefined },
    ],
  );
});

it("guards every bounded commit without --replay-of", () => {
  const commits = [
    {
      sha: "abc1234",
      short: "abc1234",
      subject: "feat: thing",
      domain: "example",
      tier: "core",
    },
  ];
  const git = { run: (args: ReadonlyArray<string>) => (args[0] === "rev-list" ? "abc1234\n" : "") };
  assert.deepStrictEqual(
    resolveGuardedCommits(
      git,
      {
        base: null,
        head: "head",
        target: "target",
        typecheck: false,
        since: "since",
        replayOf: null,
      },
      { base: "base", head: "head", target: "target" },
      commits,
    ),
    commits,
  );
});
