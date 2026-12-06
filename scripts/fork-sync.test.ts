// @effect-diagnostics nodeBuiltinImport:off globalDate:off - The sync driver is Git plumbing; fixtures need real repositories and fixed clocks.

import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, it, vi } from "@effect/vitest";

import type { FoldCommit } from "./fork-fold.ts";
import {
  attentionIssueBody,
  blockingShaMarker,
  candidateCi,
  checkFailureDetail,
  closeBlocks,
  failureMarker,
  foldSyncMessages,
  lostHooks,
  refuseDroppedLinks,
  resolveFixups,
  publishAttention,
  rebaseOnto,
  readReport,
  REGENERATION_ROUTES,
  resolverText,
  renderReport,
  reportPath,
  run,
  syncRefs,
  type ForkSyncReport,
} from "./fork-sync.ts";
import { runCommand, type CommandResult } from "./lib/fork-command.ts";
import { driverSticky } from "./lib/fork-sync-sticky.ts";
import { GENERATED_HOOK_PATH } from "./lib/fork-hook-guard.ts";
import { realRunner, type CommandRunner } from "./lib/fork-sync-git.ts";
import { FOLD_MESSAGES_ENV, placeFixups, sequenceEditor } from "./lib/fork-sync-todo.ts";

const ok = (stdout = ""): CommandResult => ({ status: 0, stdout, stderr: "" });
const refused = (stderr: string): CommandResult => ({ status: 1, stdout: "", stderr });

interface Fixture {
  readonly root: string;
  readonly worktree: string;
  readonly git: (args: ReadonlyArray<string>, cwd?: string) => string;
}

const fixture = (options: {
  readonly forkContent: string;
  readonly upstreamContent: string;
  /** Base file both sides start from; defaults to the legacy line fixture. */
  readonly baseContent?: string;
  /** Further files the base commit carries, by repo-relative path. */
  readonly baseFiles?: Readonly<Record<string, string>>;
  /** The fork branches from the tagged upstream commit instead of its base. */
  readonly forkOnTag?: boolean;
  readonly nightlyTag?: boolean;
  /** The base commit's t3.json worktree setup command; a no-op by default, as every fork checkout declares one. */
  readonly setup?: string;
}): Fixture => {
  const base = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fork-sync-test-"));
  const git = (args: ReadonlyArray<string>, cwd = base): string => {
    const result = runCommand("git", args, { cwd, maxBuffer: 64 * 1024 * 1024 });
    if (result.status !== 0)
      throw new Error(`git ${args.join(" ")} in ${cwd}: ${result.stderr.trim() || "failed"}`);
    return result.stdout.trim();
  };
  const configure = (cwd: string): void => {
    git(["config", "user.email", "fork@example.invalid"], cwd);
    git(["config", "user.name", "fork"], cwd);
  };
  const upstream = NodePath.join(base, "upstream.git");
  const origin = NodePath.join(base, "origin.git");
  const repo = NodePath.join(base, "repo");
  git(["init", "--quiet", "--bare", "--initial-branch", "main", upstream]);
  git(["init", "--quiet", "--bare", "--initial-branch", "main", origin]);
  git(["init", "--quiet", "--initial-branch", "main", repo]);
  configure(repo);
  NodeFS.writeFileSync(
    NodePath.join(repo, "shared.txt"),
    options.baseContent ?? "line1\nline2\nline3\n",
  );
  NodeFS.writeFileSync(
    NodePath.join(repo, "t3.json"),
    JSON.stringify({
      scripts: [
        { name: "Setup Worktree", command: options.setup ?? "true", runOnWorktreeCreate: true },
      ],
    }),
  );
  for (const [path, content] of Object.entries(options.baseFiles ?? {}))
    NodeFS.writeFileSync(NodePath.join(repo, path), content);
  git(["add", "."], repo);
  git(["commit", "--quiet", "-m", "base"], repo);
  git(["remote", "add", "origin", origin], repo);
  git(["remote", "add", "upstream", upstream], repo);
  git(["push", "--quiet", "origin", "main"], repo);
  git(["push", "--quiet", "upstream", "main"], repo);

  const tagUpstream = (): void => {
    git(["checkout", "--quiet", "main"], repo);
    NodeFS.writeFileSync(NodePath.join(repo, "shared.txt"), options.upstreamContent);
    git(["commit", "--quiet", "-am", "upstream change"], repo);
    git(["tag", "v1.0.0"], repo);
    if (options.nightlyTag === true) {
      NodeFS.writeFileSync(
        NodePath.join(repo, "shared.txt"),
        `${options.upstreamContent}upstream more\n`,
      );
      git(["commit", "--quiet", "-am", "upstream nightly"], repo);
      git(["tag", "v1.0.1-nightly.20260901.1"], repo);
    }
    git(
      [
        "push",
        "--quiet",
        "upstream",
        "main",
        "v1.0.0",
        ...(options.nightlyTag === true ? ["v1.0.1-nightly.20260901.1"] : []),
      ],
      repo,
    );
  };

  // The fork branches from the base, or from the tag itself when it already sits on it.
  if (options.forkOnTag === true) tagUpstream();
  git(
    ["checkout", "--quiet", "-b", "hyprws", options.forkOnTag === true ? "v1.0.0" : "main"],
    repo,
  );
  NodeFS.writeFileSync(NodePath.join(repo, "shared.txt"), options.forkContent);
  git(["commit", "--quiet", "-am", "fork change"], repo);
  git(["push", "--quiet", "origin", "hyprws"], repo);
  if (options.forkOnTag !== true) {
    git(["checkout", "--quiet", "main"], repo);
    tagUpstream();
    git(["checkout", "--quiet", "hyprws"], repo);
  }
  return {
    root: repo,
    worktree: NodePath.join(repo, ".t3", "fork-sync", "worktree"),
    git,
  };
};

const withFixture = (
  options: Parameters<typeof fixture>[0],
  effect: (fixture: Fixture) => void,
): void => {
  const f = fixture(options);
  try {
    effect(f);
  } finally {
    NodeFS.rmSync(NodePath.dirname(f.root), { recursive: true, force: true });
  }
};

interface Recording {
  readonly runner: CommandRunner;
  readonly calls: ReadonlyArray<{ readonly command: string; readonly args: ReadonlyArray<string> }>;
}

const RUN_URL = "https://github.com/RSI-Software/t3code-hyprws/actions/runs/7";
// The candidate pushes hyprws CI runs on, in every trunk since October; a trial replays an old one.
const CANDIDATE_PUSH = /^([0-9a-f]{40}):refs\/heads\/(?:sync\/candidate|release\/.+)$/;

/** hyprws CI as the fake GitHub runs it: one run per pushed candidate sha. */
interface CiFake {
  /** The run's conclusion; its `Test Server 2` job carries the same one. */
  readonly conclusion?: string;
  /** Polls that see the run in progress before it completes. */
  readonly pending?: number;
  /** Shas that already have a run, as if a previous driver pushed them. */
  readonly known?: ReadonlyArray<string>;
  /** A candidate push starts no run. */
  readonly silent?: boolean;
  /** Each red job's failed log; set, the run also carries hyprws CI's red `CI` summary job. */
  readonly log?: string;
  /** The run's attempt before any rerun. */
  readonly attempt?: number;
  /** The conclusion a `gh run rerun --failed` attempt ends in. */
  readonly rerun?: string;
  /** Its `merge-tree` job's conclusion; red, the run and its `CI` summary job are red too. */
  readonly mergeTree?: string;
}

const exec = (
  handlers: {
    readonly vp?: (args: ReadonlyArray<string>) => CommandResult;
    readonly gh?: (args: ReadonlyArray<string>) => CommandResult;
    readonly ci?: CiFake;
  } = {},
): Recording => {
  const calls: Array<{ command: string; args: ReadonlyArray<string> }> = [];
  const candidates = new Set(handlers.ci?.known ?? []);
  const log = handlers.ci?.log;
  const mergeTree = handlers.ci?.mergeTree;
  let conclusion = handlers.ci?.conclusion ?? "success";
  let attempt = handlers.ci?.attempt ?? 1;
  let pending = handlers.ci?.pending ?? 0;
  // Right after a rerun, GitHub still lists the replaced attempt as completed.
  let replaced: string | null = null;
  const runConclusion = () =>
    mergeTree === undefined || mergeTree === "success" ? conclusion : "failure";
  const fakeCi = (args: ReadonlyArray<string>): CommandResult => {
    if (args[1] === "rerun") {
      replaced = conclusion;
      conclusion = handlers.ci?.rerun ?? conclusion;
      attempt += 1;
      return ok();
    }
    if (args.includes("--log-failed"))
      return ok(args[args.indexOf("--job") + 1] === "3" ? "test_server: failure" : (log ?? ""));
    if (args[1] === "view")
      return ok(
        JSON.stringify({
          jobs: [
            { name: "Check", conclusion: "success", url: `${RUN_URL}/job/1`, status: "completed" },
            { name: "Test Server 2", conclusion, url: `${RUN_URL}/job/2`, status: "completed" },
            ...(mergeTree === undefined
              ? []
              : [{ name: "merge-tree", conclusion: mergeTree, url: `${RUN_URL}/job/4` }]),
            ...(log === undefined && mergeTree === undefined
              ? []
              : [{ name: "CI", conclusion: runConclusion(), url: `${RUN_URL}/job/3` }]),
          ],
        }),
      );
    if (!candidates.has(args[args.indexOf("--commit") + 1] ?? "")) return ok("[]");
    const done = pending <= 0;
    pending -= 1;
    const run = {
      databaseId: 7,
      attempt,
      status: "completed",
      conclusion: runConclusion(),
      url: RUN_URL,
    };
    if (replaced !== null) {
      const stale = { ...run, attempt: attempt - 1, conclusion: replaced };
      replaced = null;
      return ok(JSON.stringify([stale]));
    }
    return ok(JSON.stringify([done ? run : { ...run, status: "in_progress", conclusion: "" }]));
  };
  return {
    calls,
    runner: {
      run: (command, args, spec) => {
        calls.push({ command, args });
        if (command === "vp") return handlers.vp?.(args) ?? ok();
        if (command === "sleep") return ok();
        if (command === "gh" && args[0] === "run") return fakeCi(args);
        if (command === "gh") return handlers.gh?.(args) ?? ok("[]");
        const result = runCommand(command, args, {
          cwd: spec.cwd,
          ...(spec.env === undefined ? {} : { env: spec.env }),
          ...(spec.stream === undefined ? {} : { stream: spec.stream }),
          ...(spec.input === undefined ? {} : { input: spec.input }),
        });
        // Like GitHub, only a push that moves the candidate ref starts a run.
        const candidate = command === "git" ? CANDIDATE_PUSH.exec(args.at(-1) ?? "") : null;
        if (
          candidate !== null &&
          handlers.ci?.silent !== true &&
          !result.stderr.includes("Everything up-to-date")
        )
          candidates.add(candidate[1]!);
        return result;
      },
    },
  };
};

const isLeasePush = ({
  command,
  args,
}: {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}): boolean =>
  command === "git" &&
  args[0] === "push" &&
  args.some((argument) => argument.startsWith("--force-with-lease="));

const capture = <T>(effect: () => T): { readonly output: string; readonly value: T } => {
  const chunks: string[] = [];
  const original = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    chunks.push(chunk.toString());
    return true;
  }) as typeof process.stdout.write;
  try {
    const value = effect();
    return { output: chunks.join(""), value };
  } finally {
    process.stdout.write = original;
  }
};

/** A `--land` run, which the driver refuses outside GitHub Actions. */
const land = (argv: ReadonlyArray<string>, options: Parameters<typeof run>[1]): number => {
  vi.stubEnv("GITHUB_ACTIONS", "true");
  try {
    return run([...argv, "--land"], options);
  } finally {
    vi.unstubAllEnvs();
  }
};

const SHARED_CONFLICT = {
  forkContent: "line1\nline2 fork\nline3\n",
  upstreamContent: "line1\nline2 upstream\nline3\n",
} as const;

const resolveShared = (f: Fixture): void => {
  NodeFS.writeFileSync(NodePath.join(f.worktree, "shared.txt"), "line1\nline2 resolved\nline3\n");
  f.git(["add", "shared.txt"], f.worktree);
};

/** Hand the session's marker to origin, then drop every local trace of the session. */
const handOff = (f: Fixture): void => {
  f.git(
    [
      "push",
      "--quiet",
      "--force",
      "origin",
      "refs/fork-sync/resolution:refs/heads/sync/resolution",
    ],
    f.root,
  );
  f.git(["worktree", "remove", "--force", f.worktree], f.root);
  NodeFS.rmSync(NodePath.join(f.root, ".t3", "fork-sync", "worktree.json"));
  NodeFS.rmSync(NodePath.join(f.root, ".t3", "fork-sync", "v1.0.0.decisions.md"), { force: true });
  f.git(["update-ref", "-d", "refs/fork-sync/resolution"], f.root);
};

const CLEAN = {
  forkContent: "fork line1\nline2\nline3\n",
  upstreamContent: "line1\nline2\nline3 upstream\n",
} as const;

const session = (f: Fixture, tag = "v1.0.0") =>
  capture(() => run([tag], { runner: exec().runner, root: f.root }));

const forkShas = (f: Fixture): { readonly fork: string; readonly upstream: string } => ({
  fork: f.git(["rev-parse", "hyprws"], f.root),
  upstream: f.git(["rev-parse", "upstream/main"], f.root),
});

it("stops at a conflict rerere and hooks cannot resolve, then rebases after a hand resolution", () => {
  withFixture(SHARED_CONFLICT, (f) => {
    const shas = forkShas(f);
    const { runner, calls } = exec();

    // first run: blocked, exit non-zero, one report with the conflict table
    const first = capture(() => run(["v1.0.0"], { runner, root: f.root }));
    assert.strictEqual(first.value, 1);
    const blocked = readReport(f.root, "v1.0.0");
    assert.strictEqual(blocked.outcome, "blocked");
    assert.strictEqual(blocked.land, false);
    assert.match(blocked.decision.resume, /# or hand off the partial: git push --force origin/);
    // a session files nothing
    assert.isFalse(calls.some(({ command }) => command === "gh"));
    assert.strictEqual(blocked.target.tag, "v1.0.0");
    assert.strictEqual(blocked.trunk.after, null);
    assert.strictEqual(blocked.conflicts.length, 1);
    const row = blocked.conflicts[0]!;
    assert.strictEqual(row.path, "shared.txt");
    assert.strictEqual(row.via, "manual");
    assert.strictEqual(row.forkCommit, shas.fork);
    assert.strictEqual(row.upstreamCommit, shas.upstream);
    assert.deepEqual(blocked.decision.paths, ["shared.txt"]);
    assert.notMatch(blocked.decision.resume, /rebase --continue/);
    assert.match(first.output, /\| Path \| Fork commit \| Upstream commit \|/);

    // the report is the authority; the worktree it names holds the stop
    assert.strictEqual(NodeFS.existsSync(NodePath.join(f.worktree, "shared.txt")), true);

    // hand resolution, exactly as the decision route says
    resolveShared(f);

    // rerun: adopts the kept rebase and continues it; a session stops at rebased
    const second = exec();
    const rebased = capture(() => run(["v1.0.0"], { runner: second.runner, root: f.root }));
    assert.strictEqual(rebased.value, 0);
    const report = readReport(f.root, "v1.0.0");
    assert.strictEqual(report.outcome, "rebased");
    assert.strictEqual(report.trunk.before, blocked.trunk.before);
    assert.notStrictEqual(report.trunk.after, report.trunk.before);
    assert.strictEqual(report.marker?.tip, report.trunk.after);
    assert.isTrue(report.marker?.finished);
    // the hand-finished stop still reports its row
    assert.deepEqual(report.conflicts, blocked.conflicts);
    // no CI, no push: the trunk is untouched
    assert.strictEqual(report.ci, null);
    assert.strictEqual(report.push.pushed, false);
    assert.isFalse(
      second.calls.some(({ command, args }) => command === "gh" || isLeasePush({ command, args })),
    );
    assert.strictEqual(f.git(["rev-parse", "origin/hyprws"], f.root), shas.fork);
  });
});

it("runs from a checkout whose git dir lives elsewhere, as an rsi-agent job's does", () => {
  withFixture(SHARED_CONFLICT, (f) => {
    f.git(
      ["init", "--quiet", `--separate-git-dir=${NodePath.join(f.root, "..", "gitdir")}`],
      f.root,
    );
    const resolve = (): number =>
      capture(() => run(["v1.0.0"], { runner: exec().runner, root: f.root })).value;
    assert.strictEqual(resolve(), 1);
    assert.strictEqual(readReport(f.root, "v1.0.0").outcome, "blocked");
    resolveShared(f);
    assert.strictEqual(resolve(), 0);
    assert.strictEqual(readReport(f.root, "v1.0.0").outcome, "rebased");
  });
});

it("resumes a handed-off partial marker in a fresh checkout and finishes it", () => {
  withFixture(
    {
      baseContent: "a\nb\nc\nd\n",
      upstreamContent: "a\nb up\nc\nd\n",
      forkContent: "a\nb\nc\nd fork\n",
    },
    (f) => {
      // The owner replays cleanly; its fixup conflicts, so the partial todo opens on a fixup.
      f.git(["commit", "--quiet", "--amend", "-m", "feat(fork): owned change"], f.root);
      NodeFS.writeFileSync(NodePath.join(f.root, "shared.txt"), "a\nb fix\nc\nd fork\n");
      f.git(["commit", "--quiet", "-am", "fixup! feat(fork): owned change"], f.root);
      f.git(["push", "--quiet", "--force", "origin", "hyprws"], f.root);

      assert.strictEqual(session(f).value, 1);
      const partial = readReport(f.root, "v1.0.0").marker!;
      assert.isFalse(partial.finished);
      handOff(f);

      // A fresh checkout starts from the marker's tip, never from the trunk.
      const resumed = session(f);
      assert.strictEqual(resumed.value, 1);
      assert.match(
        resumed.output,
        new RegExp(`starting from marker ${partial.commit.slice(0, 7)}`),
      );
      assert.strictEqual(readReport(f.root, "v1.0.0").outcome, "blocked");
      NodeFS.writeFileSync(NodePath.join(f.worktree, "shared.txt"), "a\nb both\nc\nd fork\n");
      f.git(["add", "shared.txt"], f.worktree);
      assert.strictEqual(session(f).value, 0);

      const report = readReport(f.root, "v1.0.0");
      assert.strictEqual(report.outcome, "rebased");
      assert.isTrue(report.marker?.finished);
      const tip = report.trunk.after!;
      // the fixup folded into its already-replayed owner: one fork commit on the tag
      assert.strictEqual(f.git(["rev-list", "--count", `v1.0.0..${tip}`], f.root), "1");
      assert.strictEqual(
        f.git(["log", "-1", "--format=%s", tip], f.root),
        "feat(fork): owned change",
      );
      assert.strictEqual(f.git(["show", `${tip}:shared.txt`], f.root), "a\nb both\nc\nd fork");
    },
  );
});

it("lands a handed-off finished marker's tip without rebasing again, then files its decisions", () => {
  for (const refuse of [false, true])
    withFixture(CLEAN, (f) => {
      session(f);
      const decisions = ["Panel: .md stays read-only; alternative: rich editor", "Retired X"];
      NodeFS.writeFileSync(
        NodePath.join(f.root, ".t3", "fork-sync", "v1.0.0.decisions.md"),
        `- ${decisions[0]}\n\n* ${decisions[1]}\n- ${decisions[1]}\n`,
      );
      session(f);
      const finished = readReport(f.root, "v1.0.0").marker!;
      assert.deepEqual(finished.decisions, decisions);
      handOff(f);
      const filed: string[] = [];
      const landing = exec({
        gh: (args) => {
          if (args[1] !== "create") return ok("[]");
          filed.push(args[args.indexOf("--title") + 1]!);
          filed.push(NodeFS.readFileSync(args[args.indexOf("--body-file") + 1]!, "utf8"));
          return refuse
            ? { status: 1, stdout: "", stderr: "HTTP 403" }
            : ok("https://github.com/RSI-Software/t3code-hyprws/issues/9");
        },
      });
      // A refused post keeps the landing but fails the run, so the summary shows it.
      assert.strictEqual(
        capture(() => land(["v1.0.0"], { runner: landing.runner, root: f.root })).value,
        refuse ? 1 : 0,
      );
      const report = readReport(f.root, "v1.0.0");
      assert.strictEqual(report.outcome, "applied");
      assert.isTrue(report.push.pushed);
      assert.strictEqual(
        report.error?.startsWith("filing the decision issue failed") ?? false,
        refuse,
      );
      assert.strictEqual(report.trunk.after, finished.tip);
      assert.strictEqual(report.marker?.commit, finished.commit);
      assert.strictEqual(filed[0], "hyprws sync landed v1.0.0: 2 decisions to review");
      assert.include(filed[1], `- [ ] ${decisions[0]}\n- [ ] ${decisions[1]}`);
      assert.strictEqual(f.git(["rev-parse", "origin/hyprws"], f.root), finished.tip);
      assert.isFalse(
        landing.calls.some(({ command, args }) => command === "git" && args.includes("rebase")),
      );
    });
});

it("lands a tree-equal refold of an applied tag; an unfolded marker stays already applied", () => {
  withFixture(
    {
      forkContent: "line1\nline2 fork\nline3\n",
      upstreamContent: "line1\nline2 upstream\nline3\n",
      forkOnTag: true,
    },
    (f) => {
      const trunk = f.git(["rev-parse", "hyprws"], f.root);
      const refold = () =>
        capture(() => run(["v1.0.0", "--refold"], { runner: exec().runner, root: f.root })).value;
      assert.strictEqual(refold(), 0);
      assert.strictEqual(readReport(f.root, "v1.0.0").marker?.tip, trunk);
      handOff(f);
      // The unfolded marker changes nothing, so the land run stops before it.
      capture(() => land(["v1.0.0"], { runner: exec().runner, root: f.root }));
      assert.strictEqual(readReport(f.root, "v1.0.0").outcome, "already-applied");
      assert.strictEqual(refold(), 0);
      f.git(["commit", "--quiet", "--amend", "-m", "fork change, folded"], f.worktree);
      const folded = f.git(["rev-parse", "HEAD"], f.worktree);
      assert.strictEqual(refold(), 0);
      handOff(f);
      assert.strictEqual(
        capture(() => land(["v1.0.0"], { runner: exec().runner, root: f.root })).value,
        0,
      );
      const report = readReport(f.root, "v1.0.0");
      assert.strictEqual(report.outcome, "applied");
      assert.strictEqual(f.git(["rev-parse", "origin/hyprws"], f.root), folded);
    },
  );
});

it("blocks a land run on a partial marker and never pushes the trunk", () => {
  withFixture(SHARED_CONFLICT, (f) => {
    const shas = forkShas(f);
    session(f);
    handOff(f);
    const landing = exec();
    assert.strictEqual(
      capture(() => land(["v1.0.0"], { runner: landing.runner, root: f.root })).value,
      1,
    );
    const report = readReport(f.root, "v1.0.0");
    assert.strictEqual(report.outcome, "blocked");
    assert.isFalse(report.marker?.finished);
    assert.match(report.error ?? "", /^partial marker [0-9a-f]{7}: 1 fork commit left$/);
    assert.isFalse(landing.calls.some(isLeasePush));
    assert.isTrue(
      landing.calls.some(({ command, args }) => command === "gh" && args[1] === "create"),
    );
    assert.strictEqual(f.git(["rev-parse", "origin/hyprws"], f.root), shas.fork);
  });
});

it("ignores a marker for another tag, another tree, or a lease the trunk dropped, and rebases fresh", () => {
  withFixture({ ...CLEAN, nightlyTag: true }, (f) => {
    session(f);
    const marker = readReport(f.root, "v1.0.0").marker!;
    handOff(f);
    // a finished marker over a day old stops pinning its tag; the newest wins
    const later = new Date("2100-01-01T00:00:00.000Z");
    const stale = capture(() => run([], { runner: exec().runner, root: f.root, now: () => later }));
    assert.strictEqual(stale.value, 0);
    assert.include(stale.output, `marker ${marker.commit.slice(0, 7)} is over 24h old`);
    assert.match(stale.output, /Run: .* v1\.0\.1-nightly\.20260901\.1@/);
    const offer = (commit: string): void => {
      f.git(
        ["push", "--quiet", "--force", "origin", `${commit}:refs/heads/sync/resolution`],
        f.root,
      );
    };
    const ignored = (tag: string, commit: string, why: string): void => {
      const { output, value } = session(f, tag);
      assert.strictEqual(value, 0);
      assert.include(output, `ignoring marker ${commit.slice(0, 7)}: ${why}`);
      assert.notInclude(output, "starting from marker");
      assert.strictEqual(readReport(f.root, tag).outcome, "rebased");
    };

    ignored("v1.0.1-nightly.20260901.1", marker.commit, "it targets v1.0.0");

    // the same marker message over the tip's tree, whose push would run its workflow files
    const message = f.git(["log", "-1", "--format=%B", marker.commit], f.root);
    const foreignTree = f.git(
      ["commit-tree", `${marker.tip}^{tree}`, "-p", marker.tip, "-m", message],
      f.root,
    );
    offer(foreignTree);
    ignored("v1.0.0", foreignTree, "its tree is not its lease's");

    f.git(["commit", "--quiet", "--amend", "-m", "fork change, rewritten"], f.root);
    f.git(["push", "--quiet", "--force", "origin", "hyprws"], f.root);
    offer(marker.commit);
    ignored(
      "v1.0.0",
      marker.commit,
      `its lease ${marker.lease.slice(0, 7)} is not in origin/hyprws`,
    );

    // with no tag named and no kept worktree, a marker the run ignores never picks its older tag
    NodeFS.rmSync(NodePath.join(f.root, ".t3", "fork-sync", "worktree.json"));
    const newest = capture(() => run([], { runner: exec().runner, root: f.root }));
    assert.strictEqual(newest.value, 0);
    assert.include(newest.output, `ignoring marker ${marker.commit.slice(0, 7)}`);
    assert.match(newest.output, /Run: .* v1\.0\.1-nightly\.20260901\.1@/);
  });
});

it("runs the repo's worktree setup once, so the first stop already has its dependencies", () => {
  withFixture(
    {
      forkContent: "line1\nline2 fork\nline3\n",
      upstreamContent: "line1\nline2 upstream\nline3\n",
      setup: "mkdir -p node_modules/.bin && touch node_modules/.bin/tsc",
    },
    (f) => {
      const first = exec();
      capture(() => run(["v1.0.0"], { runner: first.runner, root: f.root }));
      assert.strictEqual(readReport(f.root, "v1.0.0").outcome, "blocked");
      assert.strictEqual(first.calls.filter(({ command }) => command === "sh").length, 1);
      assert.strictEqual(
        NodeFS.existsSync(NodePath.join(f.worktree, "node_modules/.bin/tsc")),
        true,
      );

      resolveShared(f);

      // the adopted rerun skips setup, which refuses an unpublished HEAD
      const second = exec();
      assert.strictEqual(
        capture(() => run(["v1.0.0"], { runner: second.runner, root: f.root })).value,
        0,
      );
      assert.isFalse(second.calls.some(({ command }) => command === "sh"));
    },
  );
});

it("leaves the trunk alone and names the red jobs when hyprws CI is red on the candidate", () => {
  withFixture(
    {
      forkContent: "fork line1\nline2\nline3\n",
      upstreamContent: "line1\nline2\nline3 upstream\n",
    },
    (f) => {
      const shas = forkShas(f);
      // the wait outlasts the first red job, so the report names every one
      const recording = exec({ ci: { conclusion: "failure", pending: 3 } });
      const printed = capture(() => land(["v1.0.0"], { runner: recording.runner, root: f.root }));
      assert.strictEqual(recording.calls.filter(({ command }) => command === "sleep").length, 4);
      assert.strictEqual(printed.value, 1);
      const report = readReport(f.root, "v1.0.0");
      assert.strictEqual(report.outcome, "failed");
      assert.strictEqual(report.failure?.step, "ci");
      const tip = report.decision.tip!;
      // the rebase finished, so the report names its tip; the printed trunk line stays unchanged
      assert.strictEqual(report.trunk.after, tip);
      assert.strictEqual(
        report.error,
        `hyprws CI failure on candidate ${tip.slice(0, 7)}: Test Server 2 (${RUN_URL})`,
      );
      assert.deepStrictEqual(report.ci, {
        run: RUN_URL,
        conclusion: "failure",
        jobs: [
          { name: "Check", conclusion: "success", url: `${RUN_URL}/job/1` },
          { name: "Test Server 2", conclusion: "failure", url: `${RUN_URL}/job/2` },
        ],
      });
      assert.match(printed.output, /Trunk: [0-9a-f]{7} → unchanged/);
      assert.match(printed.output, /❌ Test Server 2 — https:\/\/github\.com\/.+\/job\/2/);
      // the red tip is the finished marker's, and the kept worktree a rerun adopts
      assert.strictEqual(report.marker?.tip, tip);
      assert.strictEqual(f.git(["rev-parse", "HEAD"], f.worktree), tip);
      assert.match(
        report.decision.resume,
        /gh run rerun 7 --failed --repo RSI-Software\/t3code-hyprws/,
      );
      // the candidate went out; the trunk never did
      assert.strictEqual(f.git(["rev-parse", "origin/sync/candidate"], f.root), tip);
      assert.strictEqual(recording.calls.some(isLeasePush), false);
      assert.strictEqual(f.git(["rev-parse", "origin/hyprws"], f.root), shas.fork);
    },
  );
});

const FLAKE_LOG =
  "Error: [vitest] Browser connection was closed while running tests. Was the page closed unexpectedly?";

it.each([
  { case: "a first attempt red only on a flake", log: FLAKE_LOG, attempt: 1, reruns: 1 },
  { case: "a real failure", log: "FAIL src/thread.test.ts > keeps order", attempt: 1, reruns: 0 },
  { case: "a second attempt red on a flake", log: FLAKE_LOG, attempt: 2, reruns: 0 },
])("reruns $case $reruns time(s) and reports the attempt it waited out", (row) => {
  const sha = "a".repeat(40);
  const recording = exec({
    ci: { known: [sha], conclusion: "failure", rerun: "success", ...row },
  });
  const { value } = capture(() =>
    candidateCi(recording.runner, NodeOS.tmpdir(), sha, syncRefs(null)),
  );
  const reruns = recording.calls.filter(({ args }) => args[1] === "rerun");
  assert.strictEqual(reruns.length, row.reruns);
  assert.strictEqual(value.conclusion, row.reruns === 0 ? "failure" : "success");
  if (row.reruns === 1)
    assert.deepStrictEqual(reruns[0]?.args, [
      "run",
      "rerun",
      "7",
      "--failed",
      "--repo",
      "RSI-Software/t3code-hyprws",
    ]);
});

it.each([
  { case: "a green run with no counted jobs", run: "success", jobs: [] },
  {
    case: "a skipped counted job beside a red merge-tree and summary",
    run: "failure",
    jobs: [
      { name: "Check", conclusion: "success", url: `${RUN_URL}/job/1` },
      { name: "Test Scripts", conclusion: "skipped", url: `${RUN_URL}/job/5` },
      { name: "merge-tree", conclusion: "failure", url: `${RUN_URL}/job/4` },
      { name: "CI", conclusion: "failure", url: `${RUN_URL}/job/3` },
    ],
  },
])("never reads $case as a green trial", ({ run: conclusion, jobs }) => {
  const sha = "a".repeat(40);
  const run = { databaseId: 7, attempt: 1, status: "completed", conclusion };
  const runner: CommandRunner = {
    run: (_command, args) =>
      ok(JSON.stringify(args[1] === "view" ? { jobs } : [{ ...run, url: RUN_URL }])),
  };
  const { value } = capture(() => candidateCi(runner, NodeOS.tmpdir(), sha, syncRefs("t1")));
  assert.strictEqual(value.conclusion, "failure");
});

it("refuses the candidate push when the local fork:ci battery is red", () => {
  withFixture(
    {
      forkContent: "fork line1\nline2\nline3\n",
      upstreamContent: "line1\nline2\nline3 upstream\n",
    },
    (f) => {
      const recording = exec({ vp: (args) => (args[1] === "fork:ci" ? refused("lint") : ok()) });
      capture(() => land(["v1.0.0"], { runner: recording.runner, root: f.root }));
      const report = readReport(f.root, "v1.0.0");
      assert.strictEqual(report.failure?.step, "ci");
      assert.deepStrictEqual(report.ci, {
        run: "",
        conclusion: "skipped: local fork:ci failed (exit 1)",
        jobs: [],
      });
      assert.strictEqual(
        recording.calls.some(({ args }) => args.some((arg) => CANDIDATE_PUSH.test(arg))),
        false,
      );
    },
  );
});

it("refuses a session's hand-off while the local fork:ci battery is red on its tip", () => {
  withFixture(CLEAN, (f) => {
    const recording = exec({ vp: (args) => (args[1] === "fork:ci" ? refused("fmt") : ok()) });
    const { value } = capture(() => run(["v1.0.0"], { runner: recording.runner, root: f.root }));
    assert.strictEqual(value, 1);
    const report = readReport(f.root, "v1.0.0");
    assert.strictEqual(report.outcome, "failed");
    assert.strictEqual(report.failure?.step, "check");
    assert.strictEqual(report.ci?.conclusion, "skipped: local fork:ci failed (exit 1)");
    assert.notInclude(report.decision.resume, "sync/resolution");
  });
});

it("names a hook the tip carries fewer marked lines of, unless a tip commit retires it", () => {
  withFixture(CLEAN, (f) => {
    const write = (lines: ReadonlyArray<string>, message: string): string => {
      NodeFS.mkdirSync(NodePath.join(f.root, "apps"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(f.root, "apps", "a.ts"), lines.join("\n"));
      f.git(["add", "apps"], f.root);
      f.git(["commit", "--quiet", "-m", message], f.root);
      return f.git(["rev-parse", "HEAD"], f.root);
    };
    const trunk = write(["a(); // fork-hook: d/call", "b(); // fork-hook: d/call"], "hook");
    const tip = write(["a(); // fork-hook: d/call"], "drop one");
    assert.deepStrictEqual(lostHooks(realRunner, f.root, trunk, tip), ["d/call (2→1)"]);
    const retired = write(["a();"], "retire\n\nFork-Hook-Retired: d/call");
    assert.deepStrictEqual(lostHooks(realRunner, f.root, trunk, retired), []);

    // A landed trailer's rebased copy retires nothing in a later sync.
    const kept = ["a(); // fork-hook: d/call"];
    const message = "keep one\n\nFork-Hook-Retired: d/call";
    const landed = write(kept, message);
    f.git(["checkout", "--quiet", "--detach", retired], f.root);
    write(kept, message);
    const rebased = write(["a();"], "drop the last");
    assert.deepStrictEqual(lostHooks(realRunner, f.root, landed, rebased), ["d/call (1→0)"]);
  });
});

const redThenGreen = (): { readonly red: Recording; readonly green: Recording } => ({
  red: exec({ ci: { conclusion: "failure" } }),
  green: exec(),
});

it("carries a reshape extra committed in the kept worktree into the pushed tip", () => {
  withFixture(
    {
      forkContent: "fork line1\nline2\nline3\n",
      upstreamContent: "line1\nline2\nline3 upstream\n",
    },
    (f) => {
      const { red, green } = redThenGreen();
      capture(() => land(["v1.0.0"], { runner: red.runner, root: f.root }));
      NodeFS.writeFileSync(NodePath.join(f.worktree, "extra.txt"), "reshape\n");
      f.git(["add", "extra.txt"], f.worktree);
      f.git(["commit", "--quiet", "-m", "reshape extra"], f.worktree);
      const tip = f.git(["rev-parse", "HEAD"], f.worktree);
      const code = capture(() => land(["v1.0.0"], { runner: green.runner, root: f.root })).value;
      assert.strictEqual(code, 0);
      const report = readReport(f.root, "v1.0.0");
      assert.strictEqual(report.trunk.after, tip);
      assert.strictEqual(f.git(["rev-parse", "origin/hyprws"], f.root), tip);
      // adoption never replays the rebase
      assert.strictEqual(
        green.calls.some(({ command, args }) => command === "git" && args.includes("rebase")),
        false,
      );
      assert.strictEqual(NodeFS.existsSync(f.worktree), false);
    },
  );
});

it("recreates when a killed removal left the worktree state behind", () => {
  withFixture(CLEAN, (f) => {
    session(f);
    f.git(["worktree", "remove", "--force", f.worktree], f.root);
    assert.strictEqual(session(f).value, 0);
    assert.strictEqual(readReport(f.root, "v1.0.0").outcome, "rebased");
  });
});

it("refuses to adopt a kept HEAD without the target and keeps the worktree", () => {
  withFixture(CLEAN, (f) => {
    session(f);
    f.git(["reset", "--quiet", "--hard", "origin/hyprws"], f.worktree);
    assert.strictEqual(session(f).value, 1);
    assert.match(readReport(f.root, "v1.0.0").error ?? "", /does not contain v1\.0\.0/);
    assert.strictEqual(NodeFS.existsSync(f.worktree), true);
    assert.strictEqual(
      NodeFS.existsSync(NodePath.join(f.root, ".t3", "fork-sync", "worktree.json")),
      true,
    );
  });
});

it("carries a trunk that moved after the lease onto the finished tip, through a carry conflict", () => {
  withFixture(CLEAN, (f) => {
    const commit = (cwd: string, content: string, subject: string): void => {
      NodeFS.writeFileSync(NodePath.join(cwd, "clash.txt"), content);
      f.git(["add", "clash.txt"], cwd);
      f.git(["commit", "--quiet", "-m", subject], cwd);
    };
    session(f);
    commit(f.worktree, "tip\n", "tip clash");
    commit(f.root, "trunk\n", "trunk clash");
    f.git(["push", "--quiet", "origin", "hyprws"], f.root);
    const trunk = f.git(["rev-parse", "hyprws"], f.root);

    // the carried pick stops; the session keeps it for a hand resolution
    assert.strictEqual(session(f).value, 1);
    const stopped = readReport(f.root, "v1.0.0");
    assert.strictEqual(stopped.failure?.step, "carry");
    assert.match(stopped.error ?? "", /stops on a conflict/);
    NodeFS.writeFileSync(NodePath.join(f.worktree, "clash.txt"), "resolved\n");
    f.git(["add", "clash.txt"], f.worktree);

    const rerun = exec();
    assert.strictEqual(
      capture(() => run(["v1.0.0"], { runner: rerun.runner, root: f.root })).value,
      0,
    );
    const report = readReport(f.root, "v1.0.0");
    assert.strictEqual(report.outcome, "rebased");
    assert.strictEqual(report.lease.expectedOld, trunk);
    assert.strictEqual(report.marker?.lease, trunk);
    const tip = report.trunk.after!;
    assert.deepEqual(f.git(["log", "-2", "--format=%s", tip], f.root).split("\n"), [
      "trunk clash",
      "tip clash",
    ]);
    assert.strictEqual(f.git(["show", `${tip}:clash.txt`], f.root), "resolved");
    // never a second rebase
    assert.isFalse(
      rerun.calls.some(({ command, args }) => command === "git" && args.includes("rebase")),
    );
  });
});

it("restarts a carry killed before it picked, keeping a commit the tip already holds", () => {
  withFixture(CLEAN, (f) => {
    const commit = (cwd: string, file: string, subject: string): void => {
      NodeFS.writeFileSync(NodePath.join(cwd, file), "same\n");
      f.git(["add", file], cwd);
      f.git(["commit", "--quiet", "-m", subject], cwd);
    };
    session(f);
    commit(f.worktree, "dup.txt", "tip dup");
    commit(f.root, "dup.txt", "trunk dup (#77)");
    commit(f.root, "extra.txt", "trunk extra");
    f.git(["push", "--quiet", "origin", "hyprws"], f.root);
    const trunk = f.git(["rev-parse", "hyprws"], f.root);

    const statePath = NodePath.join(f.root, ".t3", "fork-sync", "worktree.json");
    const state = JSON.parse(NodeFS.readFileSync(statePath, "utf8"));
    const from = f.git(["rev-parse", "HEAD"], f.worktree);
    NodeFS.writeFileSync(statePath, JSON.stringify({ ...state, carry: { trunk, from } }));

    assert.strictEqual(session(f).value, 0);
    const report = readReport(f.root, "v1.0.0");
    assert.strictEqual(report.marker?.lease, trunk);
    const tip = report.trunk.after!;
    assert.deepEqual(f.git(["log", "-3", "--format=%s", tip], f.root).split("\n"), [
      "trunk extra",
      "trunk dup (#77)",
      "tip dup",
    ]);
  });
});

it("blocks again on a rerun while the kept rebase still has unresolved paths", () => {
  withFixture(
    {
      forkContent: "line1\nline2 fork\nline3\n",
      upstreamContent: "line1\nline2 upstream\nline3\n",
      nightlyTag: true,
    },
    (f) => {
      const first = exec();
      capture(() => run(["v1.0.0"], { runner: first.runner, root: f.root }));
      // a no-tag rerun keeps the kept worktree's tag over a newer release
      const second = exec();
      const code = capture(() => run([], { runner: second.runner, root: f.root })).value;
      assert.strictEqual(code, 1);
      const report = readReport(f.root, "v1.0.0");
      assert.strictEqual(report.outcome, "blocked");
      assert.deepEqual(report.decision.paths, ["shared.txt"]);
      // the stop is re-read, never rebuilt
      assert.strictEqual(
        second.calls.some(({ command, args }) => command === "git" && args[0] === "worktree"),
        false,
      );
    },
  );
});

it("pushes the candidate, waits for hyprws CI, then lease-pushes the same sha", () => {
  withFixture(
    {
      forkContent: "fork line1\nline2\nline3\n",
      upstreamContent: "line1\nline2\nline3 upstream\n",
    },
    (f) => {
      const recording = exec({ ci: { pending: 2 } });
      const code = capture(() =>
        land(["v1.0.0"], { runner: recording.runner, root: f.root }),
      ).value;
      assert.strictEqual(code, 0);
      const report = readReport(f.root, "v1.0.0");
      const tip = report.trunk.after!;
      assert.strictEqual(report.outcome, "applied");
      assert.strictEqual(report.push.pushed, true);
      assert.strictEqual(report.ci?.run, RUN_URL);
      assert.strictEqual(report.ci?.conclusion, "success");
      // candidate push, polls until the run completes, then the lease push
      const steps = recording.calls
        .filter(
          ({ command, args }) =>
            command === "sleep" ||
            command === "vp" ||
            (command === "git" && args[0] === "push") ||
            (command === "gh" && args[0] === "run"),
        )
        .map(({ command, args }) =>
          command === "git"
            ? args.at(-1)!
            : command === "sleep"
              ? `sleep ${args[0]}`
              : `${command} ${args[1]}`,
        );
      // the local battery, on the rebased lockfile, gates the candidate push; the jobs are read once, at completion
      assert.deepStrictEqual(steps, [
        "gh list",
        "vp --frozen-lockfile",
        "vp fork:ci",
        `${tip}:refs/heads/sync/candidate`,
        "sleep 30",
        "gh list",
        "sleep 30",
        "gh list",
        "sleep 30",
        "gh list",
        "gh view",
        `--force-with-lease=hyprws:${report.lease.expectedOld}`,
      ]);
      const lease = recording.calls.find(isLeasePush);
      assert.include(lease!.args, `${tip}:hyprws`);
      assert.strictEqual(f.git(["rev-parse", "origin/hyprws"], f.root), tip);
      // The clean local trunk follows, checkout included.
      assert.strictEqual(f.git(["rev-parse", "hyprws"], f.root), tip);
      assert.strictEqual(f.git(["status", "--porcelain", "--untracked-files=no"], f.root), "");
      // A marker without decision items files nothing.
      assert.isFalse(
        recording.calls.some(({ command, args }) => command === "gh" && args[1] === "create"),
      );
    },
  );
});

it("runs a trial's land, fix session, and land again on its own branches and state, filing nothing", () => {
  assert.throws(() => syncRefs("a/b"), /--trial a\/b/);
  assert.throws(() => syncRefs(".."), /--trial \.\./);
  withFixture(SHARED_CONFLICT, (f) => {
    const fork = f.git(["rev-parse", "hyprws"], f.root);
    f.git(["push", "--quiet", "origin", "hyprws:refs/heads/trial/t1/hyprws"], f.root);
    // A live session stopped on the seam: the trial must leave all of its local state alone.
    assert.strictEqual(
      capture(() => run(["v1.0.0"], { runner: exec().runner, root: f.root })).value,
      1,
    );
    const liveState = (): ReadonlyArray<string> => [
      NodeFS.readFileSync(reportPath(f.root, "v1.0.0"), "utf8"),
      NodeFS.readFileSync(`${f.worktree}.json`, "utf8"),
      f.git(["rev-parse", "refs/fork-sync/resolution"], f.root),
      f.git(["status", "--porcelain"], f.worktree),
    ];
    const live = liveState();
    const refs = (): Record<string, string> =>
      Object.fromEntries(
        f
          .git(["ls-remote", "origin"], f.root)
          .split("\n")
          .map((line) => line.split("\t").toReversed()),
      );
    const before = refs();
    // A past tag's own fork:ci and merge-tree job judge it against today's upstream: always red.
    const recording = exec({
      gh: () => ok(JSON.stringify([{ number: 9, title: "hyprws sync failed at ci", body: "" }])),
      vp: (args) => (args[1] === "fork:ci" ? refused("merge-tree") : ok()),
      ci: { mergeTree: "failure" },
    });
    const trial = (...argv: string[]) =>
      capture(() =>
        run(["v1.0.0", ...argv, "--trial", "t1"], { runner: recording.runner, root: f.root }),
      );

    // The land run stops on the seam outside Actions; its resume keeps the trial.
    assert.strictEqual(trial("--land").value, 1);
    const blocked = readReport(f.root, "v1.0.0", "t1");
    assert.strictEqual(blocked.outcome, "blocked");
    assert.strictEqual(blocked.trial, "t1");
    assert.include(blocked.decision.resume, "vp run fork:sync v1.0.0 --trial t1");
    assert.deepStrictEqual(liveState(), live);

    // The fix is a session on the trial trunk; it hands off to the trial's resolution.
    const trialWorktree = NodePath.join(f.root, ".t3/fork-sync/trial/t1/worktree");
    const clash = (cwd: string, content: string): void => {
      NodeFS.writeFileSync(NodePath.join(cwd, "clash.txt"), content);
      f.git(["add", "clash.txt"], cwd);
      f.git(["commit", "--quiet", "-m", `${content.trim()} clash`], cwd);
    };
    resolveShared({ ...f, worktree: trialWorktree });
    assert.strictEqual(trial().value, 0);
    clash(trialWorktree, "tip\n");
    assert.strictEqual(trial().value, 0);
    const rebased = readReport(f.root, "v1.0.0", "t1");
    assert.strictEqual(rebased.outcome, "rebased");
    assert.isFalse(rebased.land);
    assert.include(
      rebased.decision.resume,
      "refs/fork-sync/trial/t1/resolution:refs/heads/trial/t1/resolution",
    );
    f.git(
      [
        "push",
        "--quiet",
        "origin",
        "refs/fork-sync/trial/t1/resolution:refs/heads/trial/t1/resolution",
      ],
      f.root,
    );
    const handedOff = f.git(["rev-parse", "refs/fork-sync/trial/t1/resolution"], f.root);

    // The trial trunk moves; the land run again, in the same checkout, starts from that marker
    // and stops carrying the new trunk commit onto its tip.
    clash(f.root, "trunk\n");
    f.git(["push", "--quiet", "origin", "HEAD:refs/heads/trial/t1/hyprws"], f.root);
    const moved = f.git(["rev-parse", "HEAD"], f.root);
    f.git(["reset", "--quiet", "--hard", fork], f.root);
    const carry = trial("--land");
    assert.strictEqual(carry.value, 1);
    assert.match(carry.output, /starting from marker/);
    const carried = readReport(f.root, "v1.0.0", "t1");
    assert.strictEqual(carried.failure?.step, "carry");
    assert.include(carried.decision.resume, "vp run fork:sync v1.0.0 --land --trial t1");

    // A land retry keeps the staged resolution; a refused push prints a land retry.
    NodeFS.writeFileSync(NodePath.join(trialWorktree, "clash.txt"), "resolved\n");
    f.git(["add", "clash.txt"], trialWorktree);
    const refusing: CommandRunner = {
      run: (command, args, spec) =>
        isLeasePush({ command, args })
          ? refused("! [rejected] (stale info)\n")
          : recording.runner.run(command, args, spec),
    };
    assert.strictEqual(
      capture(() => run(["v1.0.0", "--land", "--trial", "t1"], { runner: refusing, root: f.root }))
        .value,
      1,
    );
    const refusedPush = readReport(f.root, "v1.0.0", "t1");
    assert.strictEqual(refusedPush.failure?.step, "push");
    assert.strictEqual(refusedPush.decision.resume, "vp run fork:sync v1.0.0 --land --trial t1");

    const landed = trial("--land");
    assert.strictEqual(landed.value, 0);
    const report = readReport(f.root, "v1.0.0", "t1");
    const tip = report.trunk.after!;
    assert.strictEqual(report.outcome, "applied");
    assert.strictEqual(report.lease.expectedOld, moved);
    assert.strictEqual(f.git(["show", `${tip}:clash.txt`], f.root), "resolved");
    // Candidate CI judges the trial; merge-tree and the summary it reds are named, not counted.
    assert.isFalse(recording.calls.some(({ args }) => args[1] === "fork:ci"));
    assert.deepStrictEqual(report.ci, {
      run: RUN_URL,
      conclusion: "success",
      jobs: [
        { name: "Check", conclusion: "success", url: `${RUN_URL}/job/1` },
        { name: "Test Server 2", conclusion: "success", url: `${RUN_URL}/job/2` },
      ],
      uncounted: [
        { name: "merge-tree", conclusion: "failure", url: `${RUN_URL}/job/4` },
        { name: "CI", conclusion: "failure", url: `${RUN_URL}/job/3` },
      ],
    });
    assert.match(landed.output, /Not counted in a trial: ❌ merge-tree, ❌ CI/);
    // The candidate sits under `release/**`, which an old trunk's hyprws CI already runs on push.
    assert.deepStrictEqual(refs(), {
      ...before,
      "refs/heads/trial/t1/hyprws": tip,
      "refs/heads/release/trial/t1/candidate": tip,
      "refs/heads/trial/t1/resolution": handedOff,
    });
    assert.deepStrictEqual(liveState(), live);
    assert.strictEqual(f.git(["rev-parse", "hyprws"], f.root), fork);
    assert.isTrue(
      recording.calls
        .filter(({ command }) => command === "gh")
        .every(({ args }) => args[0] === "run"),
    );
  });
});

it("keeps the green tip on a refused push, and a rerun on the same lease publishes it", () => {
  withFixture(
    {
      forkContent: "fork line1\nline2\nline3\n",
      upstreamContent: "line1\nline2\nline3 upstream\n",
    },
    (f) => {
      const shas = forkShas(f);
      const green = exec();
      const refusing: CommandRunner = {
        run: (command, args, spec) =>
          isLeasePush({ command, args })
            ? refused("! [rejected] hyprws (stale info)\n")
            : green.runner.run(command, args, spec),
      };
      assert.strictEqual(
        capture(() => land(["v1.0.0"], { runner: refusing, root: f.root })).value,
        1,
      );
      const report = readReport(f.root, "v1.0.0");
      assert.strictEqual(report.outcome, "failed");
      assert.match(report.error ?? "", /push refused: .*stale info/);
      const tip = report.decision.tip;
      assert.notStrictEqual(tip, undefined);
      assert.strictEqual(f.git(["rev-parse", "HEAD"], f.worktree), tip);
      assert.strictEqual(f.git(["rev-parse", "origin/hyprws"], f.root), shas.fork);

      // A dirty trunk checkout keeps local hyprws where it was and says so. The
      // rerun starts inside the kept worktree it then drops.
      NodeFS.writeFileSync(NodePath.join(f.root, "shared.txt"), "local edit\n");
      const { output, value: code } = capture(() =>
        land(["v1.0.0"], { runner: exec().runner, root: f.worktree }),
      );
      assert.strictEqual(code, 0);
      const pushed = readReport(f.root, "v1.0.0");
      assert.strictEqual(pushed.outcome, "applied");
      assert.strictEqual(pushed.trunk.after, tip);
      assert.strictEqual(f.git(["rev-parse", "origin/hyprws"], f.root), tip);
      assert.strictEqual(f.git(["rev-parse", "hyprws"], f.root), shas.fork);
      assert.match(output, /local hyprws kept at .*: its checkout .* has local changes/);
      assert.isFalse(NodeFS.existsSync(f.worktree));
    },
  );
});

it("resolves a marked hook seam by re-applying the hook", () => {
  withFixture(
    {
      baseContent: 'import { a } from "a";\n',
      forkContent:
        'import { a } from "a";\nimport { forkThing } from "fork"; // fork-hook: fork-meta/test\n',
      upstreamContent: 'import { a } from "a";\nimport { b } from "b";\n',
    },
    (f) => {
      const { runner } = exec();
      const code = capture(() => run(["v1.0.0"], { runner, root: f.root })).value;
      assert.strictEqual(code, 0);
      const report = readReport(f.root, "v1.0.0");
      assert.strictEqual(report.outcome, "rebased");
      assert.strictEqual(report.conflicts.length, 1);
      const row = report.conflicts[0]!;
      assert.strictEqual(row.via, "hook");
      assert.deepEqual(row.hooksReapplied, ["fork-meta/test"]);
    },
  );
});

it("re-applies a second commit's hook when the first commit's hook is already in the base", () => {
  const lines = ["const l1 = 1;", "const l2 = 2;", "const l3 = 3;", "const l4 = 4;"];
  withFixture(
    {
      baseContent: `${lines.join("\n")}\nconst l5 = 5;\n`,
      forkContent: `${lines[0]}\nconst one = 1; // fork-hook: fork-meta/one\n${lines.slice(1).join("\n")}\nconst l5 = 5;\n`,
      upstreamContent: `${lines.join("\n")}\nconst up = 0;\nconst l5 = 5;\n`,
    },
    (f) => {
      const file = NodePath.join(f.root, "shared.txt");
      const content = NodeFS.readFileSync(file, "utf8");
      NodeFS.writeFileSync(
        file,
        content.replace(
          "const l5 = 5;",
          "const two = 2; // fork-hook: fork-meta/two\nconst l5 = 5;",
        ),
      );
      f.git(["commit", "--quiet", "-am", "fork adds a second hook"], f.root);
      f.git(["push", "--quiet", "origin", "hyprws"], f.root);
      const { runner } = exec();
      const code = capture(() => run(["v1.0.0"], { runner, root: f.root })).value;
      assert.strictEqual(code, 0);
      const report = readReport(f.root, "v1.0.0");
      assert.strictEqual(report.outcome, "rebased");
      assert.deepEqual(
        report.conflicts.map((row) => [row.via, row.hooksReapplied]),
        [["hook", ["fork-meta/two"]]],
      );
    },
  );
});

it("refuses a commit that edits an earlier hook, even beside a new one", () => {
  withFixture(
    {
      baseContent: 'import { a } from "a";\n',
      forkContent:
        'import { a } from "a";\nimport { forkOne } from "fork"; // fork-hook: fork-meta/one\n',
      upstreamContent: 'import { a } from "a";\nimport { b } from "b";\n',
    },
    (f) => {
      NodeFS.writeFileSync(
        NodePath.join(f.root, "shared.txt"),
        'import { a } from "a";\nimport { forkOne, more } from "fork"; // fork-hook: fork-meta/one\nimport { forkTwo } from "fork"; // fork-hook: fork-meta/two\n',
      );
      f.git(["commit", "--quiet", "-am", "fork edits the hook"], f.root);
      f.git(["push", "--quiet", "origin", "hyprws"], f.root);
      const { runner } = exec();
      assert.strictEqual(capture(() => run(["v1.0.0"], { runner, root: f.root })).value, 1);
      const report = readReport(f.root, "v1.0.0");
      assert.strictEqual(report.outcome, "blocked");
      assert.deepEqual(
        report.conflicts.map((row) => row.via),
        ["hook", "manual"],
      );
    },
  );
});

it("refuses a marked hook beside an unmarked edit and files one keyed block", () => {
  withFixture(
    {
      baseContent: 'import { a } from "a";\n',
      forkContent:
        'import { changed } from "fork";\nimport { a } from "a";\nimport { forkThing } from "fork"; // fork-hook: fork-meta/test\n',
      upstreamContent: 'import { a } from "upstream";\nimport { b } from "b";\n',
    },
    (f) => {
      const { runner } = exec();
      const first = capture(() => run(["v1.0.0"], { runner, root: f.root }));
      assert.strictEqual(first.value, 1);
      const report = readReport(f.root, "v1.0.0");
      assert.strictEqual(report.outcome, "blocked");
      assert.strictEqual(report.conflicts.length, 1);
      const row = report.conflicts[0]!;
      assert.strictEqual(row.path, "shared.txt");
      assert.strictEqual(row.via, "manual");
      assert.deepStrictEqual(row.hooksReapplied, []);
      assert.match(
        row.refuseReason ?? "",
        /not a fully marked insertion: the base stage differs outside the marked region/,
      );
      assert.deepStrictEqual(report.decision.paths, ["shared.txt"]);
      const body = attentionIssueBody(report);
      assert.match(body, /shared\.txt/);
      assert.match(body, /not a fully marked insertion/);
      const worktreeContent = NodeFS.readFileSync(NodePath.join(f.worktree, "shared.txt"), "utf8");
      // The stop is the proof of never re-applying: the walk writes nothing
      // and leaves git's conflict markers for a manual resolution.
      assert.match(worktreeContent, /<{7} /);
      assert.match(worktreeContent, /={7}\n/);
      assert.deepStrictEqual(report.decision.paths, ["shared.txt"]);
    },
  );
});

it("accepts an upstream delete whose fork edit is net-zero and continues the rebase", () => {
  withFixture(
    {
      forkContent: "line1\nline2 fork\nline3\n",
      upstreamContent: "line1\nline2 upstream\nline3\n",
    },
    (f) => {
      // The fork modifies the file, then restores the base content: net-zero.
      NodeFS.writeFileSync(NodePath.join(f.root, "shared.txt"), "line1\nline2\nline3\n");
      f.git(["commit", "--quiet", "-am", "fork restores"], f.root);
      f.git(["push", "--quiet", "origin", "hyprws"], f.root);
      // Upstream deletes the file in the new release tag.
      f.git(["checkout", "--quiet", "main"], f.root);
      f.git(["rm", "--quiet", "shared.txt"], f.root);
      f.git(["commit", "--quiet", "-m", "upstream deletes shared"], f.root);
      f.git(["tag", "v2.0.0"], f.root);
      f.git(["push", "--quiet", "upstream", "main", "v2.0.0"], f.root);
      f.git(["checkout", "--quiet", "hyprws"], f.root);

      const { runner, calls } = exec();
      const applied = capture(() => run(["v2.0.0"], { runner, root: f.root }));
      assert.strictEqual(applied.value, 0);
      const report = readReport(f.root, "v2.0.0");
      assert.strictEqual(report.outcome, "rebased");
      assert.notStrictEqual(report.trunk.after, null);
      assert.strictEqual(report.conflicts.length, 2);
      // Auto maintenance detached by a sequencer commit would race the next
      // pick for MERGE_RR.lock (RSI-Software/t3code-hyprws#1459).
      const rebases = calls.filter(
        ({ command, args }) => command === "git" && args.includes("rebase"),
      );
      assert.isTrue(rebases.some(({ args }) => args.includes("--continue")));
      for (const { args } of rebases) assert.include(args, "maintenance.auto=false");
      for (const row of report.conflicts) {
        assert.strictEqual(row.path, "shared.txt");
        assert.strictEqual(row.via, "net-zero-delete");
        assert.strictEqual(row.reason, "upstream deleted; fork edit is net-zero");
        assert.deepStrictEqual(row.hooksReapplied, []);
      }
      // The rebased trunk agrees with upstream: the file stays deleted.
      assert.strictEqual(
        f.git(["ls-tree", "--name-only", report.trunk.after!, "--", "shared.txt"], f.root),
        "",
      );
    },
  );
});

it("blocks a delete/modify whose fork edit is not net-zero", () => {
  withFixture(
    {
      forkContent: "line1\nline2 fork\nline3\n",
      upstreamContent: "line1\nline2 upstream\nline3\n",
    },
    (f) => {
      f.git(["checkout", "--quiet", "main"], f.root);
      f.git(["rm", "--quiet", "shared.txt"], f.root);
      f.git(["commit", "--quiet", "-m", "upstream deletes shared"], f.root);
      f.git(["tag", "v2.0.0"], f.root);
      f.git(["push", "--quiet", "upstream", "main", "v2.0.0"], f.root);
      f.git(["checkout", "--quiet", "hyprws"], f.root);

      const { runner } = exec();
      const blockedRun = capture(() => run(["v2.0.0"], { runner, root: f.root }));
      assert.strictEqual(blockedRun.value, 1);
      const report = readReport(f.root, "v2.0.0");
      assert.strictEqual(report.outcome, "blocked");
      assert.strictEqual(report.conflicts.length, 1);
      const row = report.conflicts[0]!;
      assert.strictEqual(row.path, "shared.txt");
      assert.strictEqual(row.via, "manual");
      assert.deepStrictEqual(report.decision.paths, ["shared.txt"]);
      // The modified text still stands in the worktree, awaiting a manual resolution.
      assert.strictEqual(NodeFS.existsSync(NodePath.join(f.worktree, "shared.txt")), true);
    },
  );
});

it("still blocks when the fork side deleted the path and upstream modified it", () => {
  withFixture(
    {
      forkContent: "line1\nline2 fork\nline3\n",
      upstreamContent: "line1\nline2 upstream\nline3\n",
    },
    (f) => {
      // The fork trunk's one commit deletes the file outright.
      f.git(["rm", "--quiet", "shared.txt"], f.root);
      f.git(["commit", "--quiet", "--amend", "-m", "fork deletes"], f.root);
      f.git(["push", "--quiet", "--force", "origin", "hyprws"], f.root);

      const { runner } = exec();
      const blockedRun = capture(() => run(["v1.0.0"], { runner, root: f.root }));
      assert.strictEqual(blockedRun.value, 1);
      const report = readReport(f.root, "v1.0.0");
      assert.strictEqual(report.outcome, "blocked");
      assert.strictEqual(report.conflicts.length, 1);
      const row = report.conflicts[0]!;
      assert.strictEqual(row.path, "shared.txt");
      assert.strictEqual(row.via, "manual");
      // Upstream's text stands; nothing was removed on the fork's behalf.
      assert.strictEqual(NodeFS.existsSync(NodePath.join(f.worktree, "shared.txt")), true);
    },
  );
});

const LOCKFILE = "pnpm-lock.yaml";

const lockfileFixture = (shared: { readonly fork: string; readonly upstream: string }) =>
  ({
    forkContent: shared.fork,
    upstreamContent: shared.upstream,
    baseFiles: { [LOCKFILE]: "lock: base\n" },
  }) as const;

/** The fork's newest commit and a new upstream tag `v2.0.0` each rewrite `path`. */
const changeBothSides = (
  f: Fixture,
  path: string,
  sides: { readonly fork: string; readonly upstream: string },
): void => {
  NodeFS.writeFileSync(NodePath.join(f.root, path), sides.fork);
  f.git(["commit", "--quiet", "--amend", "--no-edit", "-a"], f.root);
  f.git(["push", "--quiet", "--force", "origin", "hyprws"], f.root);
  f.git(["checkout", "--quiet", "main"], f.root);
  NodeFS.writeFileSync(NodePath.join(f.root, path), sides.upstream);
  f.git(["commit", "--quiet", "-am", `upstream rewrites ${path}`], f.root);
  f.git(["tag", "v2.0.0"], f.root);
  f.git(["push", "--quiet", "upstream", "main", "v2.0.0"], f.root);
  f.git(["checkout", "--quiet", "hyprws"], f.root);
};

const relockBothSides = (f: Fixture): void =>
  changeBothSides(f, LOCKFILE, { fork: "lock: fork\n", upstream: "lock: upstream\n" });

/** A lockfile generator stub that records the text it regenerated from. */
const lockfileGenerator = (f: Fixture, seen: string[]) => (args: ReadonlyArray<string>) => {
  if (args[0] !== "install" || args[1] !== "--lockfile-only") return ok();
  const path = NodePath.join(f.worktree, LOCKFILE);
  seen.push(NodeFS.readFileSync(path, "utf8"));
  NodeFS.writeFileSync(path, "lock: regenerated\n");
  return ok();
};

it("regenerates a conflicted lockfile from HEAD and continues the rebase", () => {
  withFixture(
    lockfileFixture({ fork: "fork line1\nline2\nline3\n", upstream: "line1\nline2\nline3 up\n" }),
    (f) => {
      relockBothSides(f);
      const seen: string[] = [];
      const { runner } = exec({ vp: lockfileGenerator(f, seen) });
      const code = capture(() => run(["v2.0.0"], { runner, root: f.root })).value;
      assert.strictEqual(code, 0);
      const report = readReport(f.root, "v2.0.0");
      assert.strictEqual(report.outcome, "rebased");
      assert.deepStrictEqual(
        report.conflicts.map(({ path, via, reason }) => ({ path, via, reason })),
        [
          {
            path: LOCKFILE,
            via: "regenerate",
            reason: "regenerated by vp install --lockfile-only",
          },
        ],
      );
      // The generator ran over upstream's lockfile, never a merged one.
      assert.deepStrictEqual(seen, ["lock: upstream\n"]);
      assert.strictEqual(
        f.git(["show", `${report.trunk.after}:${LOCKFILE}`], f.root),
        "lock: regenerated",
      );
    },
  );
});

it("holds a generated path until the stop's manual paths resolve, then regenerates it", () => {
  withFixture(
    lockfileFixture({ fork: "line1\nline2 fork\nline3\n", upstream: "line1\nline2 up\nline3\n" }),
    (f) => {
      relockBothSides(f);
      const seen: string[] = [];
      const first = exec({ vp: lockfileGenerator(f, seen) });
      assert.strictEqual(
        capture(() => run(["v2.0.0"], { runner: first.runner, root: f.root })).value,
        1,
      );
      const blocked = readReport(f.root, "v2.0.0");
      assert.deepStrictEqual(blocked.decision.paths, ["shared.txt"]);
      assert.notMatch(blocked.decision.resume, /rebase --continue/);
      assert.deepStrictEqual(seen, []);

      NodeFS.writeFileSync(NodePath.join(f.worktree, "shared.txt"), "line1\nline2 both\nline3\n");
      f.git(["add", "shared.txt"], f.worktree);
      const second = exec({ vp: lockfileGenerator(f, seen) });
      assert.strictEqual(
        capture(() => run(["v2.0.0"], { runner: second.runner, root: f.root })).value,
        0,
      );
      const applied = readReport(f.root, "v2.0.0");
      assert.deepStrictEqual(
        applied.conflicts.map(({ path, via }) => ({ path, via })),
        [
          { path: "shared.txt", via: "manual" },
          { path: LOCKFILE, via: "regenerate" },
        ],
      );
      assert.strictEqual(
        f.git(["show", `${applied.trunk.after}:${LOCKFILE}`], f.root),
        "lock: regenerated",
      );
    },
  );
});

it("blocks on a generated path whose generator fails, naming the failure", () => {
  withFixture(
    lockfileFixture({ fork: "fork line1\nline2\nline3\n", upstream: "line1\nline2\nline3 up\n" }),
    (f) => {
      relockBothSides(f);
      const { runner } = exec({
        vp: (args) =>
          args[1] === "--lockfile-only" ? refused("ERR_PNPM_NO_MATCHING_VERSION") : ok(),
      });
      assert.strictEqual(capture(() => run(["v2.0.0"], { runner, root: f.root })).value, 1);
      const report = readReport(f.root, "v2.0.0");
      assert.deepStrictEqual(report.decision.paths, [LOCKFILE]);
      const row = report.conflicts[0]!;
      assert.strictEqual(row.via, "manual");
      assert.match(row.refuseReason ?? "", /^vp install --lockfile-only failed: ERR_PNPM/);
    },
  );
});

const LICENSES = "third-party-licenses.config.json";

const licenseList = (...names: ReadonlyArray<string>): string =>
  `${JSON.stringify({ customNotices: names.map((name) => ({ name, license: "MIT" })) }, null, 2)}\n`;

it("merges both sides' license list appends by package name and continues the rebase", () => {
  withFixture(
    {
      forkContent: "fork line1\nline2\nline3\n",
      upstreamContent: "line1\nline2\nline3 up\n",
      baseFiles: { [LICENSES]: licenseList("base") },
    },
    (f) => {
      changeBothSides(f, LICENSES, {
        fork: licenseList("base", "fork-added"),
        upstream: licenseList("base", "upstream-added"),
      });
      const formatted: string[] = [];
      const { runner } = exec({
        vp: (args) => {
          if (args[0] === "fmt") formatted.push(args[1] ?? "");
          return ok();
        },
      });
      assert.strictEqual(capture(() => run(["v2.0.0"], { runner, root: f.root })).value, 0);
      const report = readReport(f.root, "v2.0.0");
      assert.deepStrictEqual(
        report.conflicts.map(({ path, via, reason }) => ({ path, via, reason })),
        [{ path: LICENSES, via: "regenerate", reason: "merged by package name" }],
      );
      assert.deepStrictEqual(formatted, [LICENSES]);
      assert.strictEqual(
        f.git(["show", `${report.trunk.after}:${LICENSES}`], f.root) + "\n",
        licenseList("base", "upstream-added", "fork-added"),
      );
    },
  );
});

it("routes every generated path the fork carries", () => {
  const root = NodePath.join(import.meta.dirname, "..");
  const git = (args: ReadonlyArray<string>): string => {
    const result = runCommand("git", args, { cwd: root });
    if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.trim()}`);
    return result.stdout.trim();
  };
  const base = git(["merge-base", "HEAD", "upstream/main"]);
  const routed = new Set(REGENERATION_ROUTES.map(({ path }) => path));
  const unrouted = git(["diff", "--name-only", "--no-renames", base, "HEAD"])
    .split("\n")
    .filter((path) => GENERATED_HOOK_PATH.test(path) && !routed.has(path));
  assert.deepStrictEqual(unrouted, []);
});

it("lists every regeneration route in the runbook, in run order", () => {
  const runbook = NodeFS.readFileSync(
    NodePath.join(import.meta.dirname, "../docs/fork/operations/fork-sync.md"),
    "utf8",
  );
  const section = runbook.split("## Regenerable files")[1]?.split("\n## ")[0] ?? "";
  const rows = [...section.matchAll(/^\| `([^`]+)` +\| (`[^`]+`|[^|`]+?) +\|/gm)].map(
    ([, path, resolver]) => ({ path, resolver: resolver?.replaceAll("`", "") }),
  );
  assert.deepStrictEqual(
    rows,
    REGENERATION_ROUTES.map((route) => ({ path: route.path, resolver: resolverText(route) })),
  );
});

it("exits 0 with already applied when the fork sits on the tag", () => {
  withFixture(
    {
      forkContent: "line1\nline2 fork\nline3\n",
      upstreamContent: "line1\nline2 upstream\nline3\n",
      forkOnTag: true,
    },
    (f) => {
      const { runner } = exec();
      const code = capture(() => run(["v1.0.0"], { runner, root: f.root })).value;
      assert.strictEqual(code, 0);
      const report = readReport(f.root, "v1.0.0");
      assert.strictEqual(report.outcome, "already-applied");
      assert.strictEqual(report.conflicts.length, 0);
      assert.strictEqual(report.trunk.after, report.trunk.before);
    },
  );
});

it("adds the upstream remote a fresh partial clone lacks, fetches it with the clone's filter, then syncs", () => {
  withFixture(
    {
      forkContent: "line1\nline2 fork\nline3\n",
      upstreamContent: "line1\nline2 upstream\nline3\n",
      forkOnTag: true,
    },
    (f) => {
      const local = f.git(["remote", "get-url", "upstream"], f.root);
      f.git(["remote", "remove", "upstream"], f.root);
      // Route the real upstream URL to the fixture's bare repository.
      f.git(
        ["config", `url.${local}.insteadOf`, "https://github.com/pingdotgg/t3code.git"],
        f.root,
      );
      f.git(["config", "remote.origin.partialclonefilter", "blob:none"], f.root);
      const { runner, calls } = exec();
      const code = capture(() => run(["v1.0.0"], { runner, root: f.root })).value;
      assert.strictEqual(code, 0);
      assert.isTrue(
        calls.some(
          ({ command, args }) =>
            command === "git" &&
            args.includes("fetch") &&
            args.includes("--filter=blob:none") &&
            args.at(-1) === "upstream",
        ),
      );
      assert.strictEqual(readReport(f.root, "v1.0.0").outcome, "already-applied");
      assert.strictEqual(
        f.git(["config", "remote.upstream.url"], f.root),
        "https://github.com/pingdotgg/t3code.git",
      );
    },
  );
});

it("picks the newest upstream release tag when no tag is given", () => {
  withFixture(
    {
      forkContent: "fork line1\nline2\nline3\n",
      upstreamContent: "line1\nline2\nline3 upstream\n",
      nightlyTag: true,
    },
    (f) => {
      const { runner } = exec();
      const code = capture(() => run([], { runner, root: f.root })).value;
      assert.strictEqual(code, 0);
      const report = readReport(f.root, "v1.0.1-nightly.20260901.1");
      assert.strictEqual(report.target.tag, "v1.0.1-nightly.20260901.1");
      assert.strictEqual(report.outcome, "rebased");
      assert.strictEqual(report.conflicts.length, 0);
    },
  );
});

it("refuses a target that is not a release tag on upstream", () => {
  withFixture(
    {
      forkContent: "line1\nline2 fork\nline3\n",
      upstreamContent: "line1\nline2 upstream\nline3\n",
    },
    (f) => {
      const created: Array<{ readonly title: string; readonly body: string }> = [];
      const recording = exec({
        gh: (args) => {
          if (args[0] === "issue" && args[1] === "create") {
            created.push({
              title: args[args.indexOf("--title") + 1] ?? "",
              body: NodeFS.readFileSync(args[args.indexOf("--body-file") + 1] ?? "", "utf8"),
            });
            return ok("https://github.com/RSI-Software/t3code-hyprws/issues/45\n");
          }
          return ok("[]");
        },
      });
      const code = capture(() =>
        land(["v9.9.9"], { runner: recording.runner, root: f.root }),
      ).value;
      assert.strictEqual(code, 1);
      const report = JSON.parse(
        NodeFS.readFileSync(reportPath(f.root, "v9.9.9"), "utf8"),
      ) as ForkSyncReport;
      assert.strictEqual(report.outcome, "failed");
      assert.match(report.error ?? "", /not a release tag/);
      // the named target keys the failure issue even though it never resolved
      assert.strictEqual(created[0]?.title, "hyprws sync failed at target (v9.9.9)");
      assert.include(created[0]?.body ?? "", failureMarker("target", "v9.9.9"));
    },
  );
});

const blockedReport = (blockingSha: string): ForkSyncReport => ({
  schema: "fork.sync-report.v3",
  outcome: "blocked",
  land: true,
  startedAt: "2026-09-21T10:00:00.000Z",
  finishedAt: "2026-09-21T10:01:00.000Z",
  repository: "RSI-Software/t3code-hyprws",
  target: { tag: "v1.0.0", sha: "1".repeat(40) },
  lease: { expectedOld: "2".repeat(40) },
  trunk: { before: "2".repeat(40), after: null },
  base: "3".repeat(40),
  conflicts: [
    {
      path: "apps/web/src/page.tsx",
      forkCommit: "4".repeat(40),
      forkSubject: "feat: fork seam",
      upstreamCommit: blockingSha,
      upstreamSubject: "feat: upstream rewrite",
      via: "manual",
      hooksReapplied: [],
    },
  ],
  ci: null,
  closedBlocks: [],
  decision: {
    worktree: "/tmp/fork-sync/worktree",
    paths: ["apps/web/src/page.tsx"],
    resume: 'git -C /tmp/fork-sync/worktree add -- "apps/web/src/page.tsx"',
  },
  blocked: {
    issue: null,
    title: "hyprws sync blocked at rebase (v1.0.0)",
    blockingSha,
    publishError: null,
    publishedVia: null,
  },
  failure: null,
  marker: null,
  push: { pushed: false, detail: "" },
  error: "blocked",
});

const failedReport = (step: string, key: string): ForkSyncReport => ({
  schema: "fork.sync-report.v3",
  outcome: "failed",
  land: true,
  startedAt: "2026-09-21T10:00:00.000Z",
  finishedAt: "2026-09-21T10:01:00.000Z",
  repository: "RSI-Software/t3code-hyprws",
  target: { tag: key, sha: "1".repeat(40) },
  lease: { expectedOld: "2".repeat(40) },
  trunk: { before: "2".repeat(40), after: null },
  base: "3".repeat(40),
  conflicts: [],
  ci: {
    run: RUN_URL,
    conclusion: "failure",
    jobs: [{ name: "Check", conclusion: "failure", url: `${RUN_URL}/job/1` }],
  },
  decision: { worktree: "", paths: [], resume: "" },
  blocked: null,
  closedBlocks: [],
  failure: {
    issue: null,
    title: `hyprws sync failed at ${step} (${key})`,
    step,
    key,
    publishError: null,
    publishedVia: null,
  },
  marker: null,
  push: { pushed: false, detail: "" },
  error: "hyprws CI failure on candidate 1111111: Check",
});

it("edits one driver status comment in place across a run's states", () => {
  let comments = "";
  const recording = exec({
    gh: (args) => {
      if (args[0] !== "api") return ok("[]");
      if (args.includes("--paginate")) return ok(comments);
      if (args.includes("PATCH")) return ok("{}");
      comments = "55\n";
      return ok("55\n");
    },
  });
  const run = { tag: "v1.0.0", startedAt: new Date(0), picked: null, url: null };
  const writes = () =>
    recording.calls.filter(({ args }) => args.some((arg) => arg.startsWith("body=")));
  driverSticky(
    recording.runner,
    "/tmp",
    run,
    () => null,
    () => new Date(0),
  )({ kind: "rebasing" });
  assert.lengthOf(writes(), 0, "no open issue: nothing to post on");
  for (const _ of [0, 1]) {
    const post = driverSticky(
      recording.runner,
      "/tmp",
      run,
      () => 7,
      () => new Date(60_000),
    );
    post({ kind: "rebasing" });
    post({ kind: "ci", candidate: "a".repeat(40) });
    post({ kind: "landed", sha: "b".repeat(40) });
  }
  assert.deepStrictEqual(
    writes().map(({ args }) => (args.includes("PATCH") ? "edit" : "create")),
    ["create", "edit", "edit", "edit", "edit", "edit"],
  );
  assert.include(writes().at(-1)!.args, "repos/RSI-Software/t3code-hyprws/issues/comments/55");
  const denied = exec({ gh: () => refused("Resource not accessible by integration") });
  using stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  driverSticky(
    denied.runner,
    "/tmp",
    run,
    () => 7,
    () => new Date(0),
  )({ kind: "rebasing" });
  assert.match(String(stderr.mock.calls[0]?.[0]), /driver status not posted: .*not accessible/);
});

it.each([
  ["carry", true],
  ["hooks", true],
  ["ci", true],
  ["push", false],
] as const)("a failure at %s labels the job: %s", (step, labelled) => {
  const recording = exec({
    gh: (args) =>
      args[1] === "create"
        ? ok("https://github.com/RSI-Software/t3code-hyprws/issues/9\n")
        : ok("[]"),
  });
  publishAttention(recording.runner, "/tmp", failedReport(step, "v1.0.0"));
  const create = recording.calls.find(({ args }) => args[0] === "issue" && args[1] === "create");
  assert.strictEqual(create?.args.includes("rsi:fork-sync"), labelled);
});

it.each(["blocked", "failed"] as const)(
  "adopts the newest legacy %s issue across red kinds and closes on green",
  (kind) => {
    const block = blockedReport("5".repeat(40));
    const failure = failedReport("ci", "v1.0.0");
    const seed = kind === "blocked" ? block : failure;
    const older = kind === "blocked" ? failure : block;
    const issues = new Map([
      [
        7,
        {
          number: 7,
          title: (older.blocked ?? older.failure)!.title,
          body: attentionIssueBody(older),
        },
      ],
      [
        12,
        {
          number: 12,
          title: (seed.blocked ?? seed.failure)!.title,
          body: attentionIssueBody(seed),
        },
      ],
    ]);
    const recording = exec({
      gh: (args) => {
        if (args[1] === "list") {
          const phrase = args[args.indexOf("--search") + 1]!.split('"')[1]!;
          return ok(
            JSON.stringify([...issues.values()].filter((issue) => issue.title.includes(phrase))),
          );
        }
        if (args[1] === "edit") {
          const number = Number(args[2]);
          issues.set(number, {
            number,
            title: args[args.indexOf("--title") + 1]!,
            body: NodeFS.readFileSync(args[args.indexOf("--body-file") + 1]!, "utf8"),
          });
          return ok();
        }
        if (args[1] === "close") {
          issues.delete(Number(args[2]));
          return ok();
        }
        assert.fail("a legacy issue must be adopted, not created");
      },
    });
    assert.strictEqual(publishAttention(recording.runner, "/tmp", block).blocked?.issue, 12);
    assert.strictEqual(publishAttention(recording.runner, "/tmp", failure).failure?.issue, 12);
    assert.deepStrictEqual([...issues.keys()], [12]);
    assert.include(issues.get(12)!.body, "upstream 5555555");
    assert.include(issues.get(12)!.body, "each red run rewrites this issue");
    assert.include(issues.get(12)!.body, "across 1 target;");
    assert.include(issues.get(12)!.body, "`v1.0.0` · ci");
    const superseded = recording.calls.find(({ args }) => args[1] === "close");
    assert.include(superseded!.args, "Superseded by #12.");
    assert.deepStrictEqual(closeBlocks(recording.runner, "/tmp", "abc1234"), [
      { issue: 12, refusal: null },
    ]);
    assert.strictEqual(issues.size, 0);
  },
);

it("files one attention issue with the governed fields", () => {
  const issueBodies: string[] = [];
  const recording = exec({
    gh: (args) => {
      if (args[0] === "issue" && args[1] === "create") {
        issueBodies.push(NodeFS.readFileSync(args[args.indexOf("--body-file") + 1] ?? "", "utf8"));
        return ok("https://github.com/RSI-Software/t3code-hyprws/issues/42\n");
      }
      return ok("[]");
    },
  });
  const report = publishAttention(recording.runner, "/tmp", blockedReport("5".repeat(40)));
  assert.strictEqual(report.blocked?.issue, 42);
  assert.strictEqual(report.blocked?.publishedVia, "gh");
  const create = recording.calls.find(
    ({ command, args }) => command === "gh" && args[0] === "issue" && args[1] === "create",
  );
  assert.notStrictEqual(create, undefined);
  const args = create!.args;
  const value = (name: string): string | undefined => args[args.indexOf(name) + 1];
  assert.strictEqual(value("--title"), "hyprws sync blocked at rebase (v1.0.0)");
  assert.strictEqual(value("--type"), "Notification 🔔");
  assert.deepStrictEqual(
    args.filter((argument, index) => args[index - 1] === "--label"),
    ["ci", "rsi:fork-sync"],
  );
  const list = recording.calls.find(
    ({ command, args }) => command === "gh" && args[0] === "issue" && args[1] === "list",
  );
  assert.notStrictEqual(list, undefined);
  assert.strictEqual(
    list!.args[list!.args.indexOf("--search") + 1],
    '"hyprws sync blocked" in:title',
  );
  const body = issueBodies[0] ?? "";
  assert.match(body, /^Origin: hyprws sync run onto v1\.0\.0; `vp run fork:sync v1\.0\.0`\./);
  assert.match(
    body,
    /\| `apps\/web\/src\/page\.tsx` \| `4444444 feat: fork seam` \| `5555555 feat: upstream rewrite` \|/,
  );
  assert.include(body, blockingShaMarker("5".repeat(40)));
});

it("edits the open issue in place when the rendered body drifts, never comments", () => {
  const edits: Array<{ readonly args: ReadonlyArray<string>; readonly body: string }> = [];
  const recording = exec({
    gh: (args) => {
      if (args[0] === "issue" && args[1] === "edit") {
        edits.push({
          args,
          body: NodeFS.readFileSync(args[args.indexOf("--body-file") + 1] ?? "", "utf8"),
        });
        return ok();
      }
      return ok(
        JSON.stringify([
          { number: 11, title: "old", body: `stale\n${blockingShaMarker("5".repeat(40))}` },
        ]),
      );
    },
  });
  const report = publishAttention(recording.runner, "/tmp", blockedReport("5".repeat(40)));
  assert.strictEqual(report.blocked?.issue, 11);
  // exactly one in-place edit, no fresh filing, and the report body never posts
  // as a comment
  assert.strictEqual(edits.length, 1);
  const args = edits[0]!.args;
  assert.deepStrictEqual(args.slice(0, 2), ["issue", "edit"]);
  assert.strictEqual(args[2], "11");
  const value = (name: string): string | undefined => args[args.indexOf(name) + 1];
  assert.strictEqual(value("--title"), "hyprws sync blocked at rebase (v1.0.0)");
  assert.strictEqual(value("--add-label"), "rsi:fork-sync");
  assert.include(edits[0]!.body, blockingShaMarker("5".repeat(40)));
  assert.strictEqual(
    recording.calls.some(({ args }) => args[0] === "issue" && args[1] === "comment"),
    false,
  );
  assert.strictEqual(
    recording.calls.some(({ args }) => args[0] === "issue" && args[1] === "create"),
    false,
  );
});

it("rewrites the one standing issue for a new target and supersedes older open ones", () => {
  const first = failedReport("check", "v1.0.0");
  const next = { ...failedReport("check", "v1.1.0"), startedAt: "2026-09-22T10:00:00.000Z" };
  const edits: Array<{ readonly args: ReadonlyArray<string>; readonly body: string }> = [];
  const recording = exec({
    gh: (args) => {
      if (args[0] === "issue" && args[1] === "edit") {
        edits.push({
          args,
          body: NodeFS.readFileSync(args[args.indexOf("--body-file") + 1] ?? "", "utf8"),
        });
        return ok();
      }
      if (args[0] === "issue" && args[1] === "list")
        return ok(
          JSON.stringify([
            { number: 7, title: "legacy", body: "older failure" },
            { number: 12, title: first.failure!.title, body: attentionIssueBody(first) },
          ]),
        );
      return ok();
    },
  });
  const published = publishAttention(recording.runner, "/tmp", next);
  assert.strictEqual(published.failure?.issue, 12);
  assert.strictEqual(edits.length, 1);
  const args = edits[0]!.args;
  assert.strictEqual(args[2], "12");
  assert.strictEqual(args[args.indexOf("--title") + 1], "hyprws sync failed at check (v1.1.0)");
  assert.notInclude(args, "--add-label");
  const body = edits[0]!.body;
  assert.include(body, "Open since 2026-09-21 across 2 targets;");
  assert.include(body, "- 2026-09-22 · `v1.1.0` · check\n- 2026-09-21 · `v1.0.0` · check");
  // the same target and step on a later day still records the recurrence
  const again = { ...next, startedAt: "2026-09-23T10:00:00.000Z" };
  assert.include(
    attentionIssueBody(again, body),
    "- 2026-09-23 · `v1.1.0` · check\n- 2026-09-22 · `v1.1.0` · check",
  );
  // the older open issue of the same kind closes as superseded; nothing new files
  const close = recording.calls.find(({ args }) => args[0] === "issue" && args[1] === "close");
  assert.strictEqual(close?.args[2], "7");
  assert.include(close?.args ?? [], "Superseded by #12.");
  assert.strictEqual(
    recording.calls.some(({ args }) => args[0] === "issue" && args[1] === "create"),
    false,
  );
});

it("relabels an unchanged body once, after its job settles or the job budget has passed", () => {
  const report = blockedReport("5".repeat(40));
  const publish = (
    stamp: string,
    labels: ReadonlyArray<string>,
    previous = attentionIssueBody(report),
    sticky?: string,
  ) => {
    const writes: Array<{ readonly args: ReadonlyArray<string>; readonly body: string }> = [];
    const recording = exec({
      gh: (args) => {
        if (args[1] !== "list") {
          const bodyFile = args.indexOf("--body-file");
          writes.push({
            args,
            body: bodyFile === -1 ? "" : NodeFS.readFileSync(args[bodyFile + 1]!, "utf8"),
          });
          return ok();
        }
        return ok(
          JSON.stringify([
            {
              number: 11,
              title: report.blocked!.title,
              body: `${previous}\n${stamp}`,
              labels: labels.map((name) => ({ name })),
              comments: sticky === undefined ? [] : [{ body: `<!-- rsi:fork-sync -->\n${sticky}` }],
            },
          ]),
        );
      },
    });
    const published = publishAttention(recording.runner, "/tmp", report);
    assert.strictEqual(published.blocked?.publishError, null);
    return writes;
  };
  // still labelled, or a job may still be running: no write
  assert.deepStrictEqual(publish("", ["ci", "rsi:fork-sync"]), []);
  assert.deepStrictEqual(publish("<!-- agent-labelled:2026-09-21T09:00:00.000Z -->", ["ci"]), []);
  const recent = "<!-- agent-labelled:2026-09-21T09:00:00.000Z -->";
  assert.deepStrictEqual(publish(recent, ["ci"], undefined, "**running**: the agent works"), []);
  // rsi-agent still retrying a busy model, 1 h 50 min in: its sticky still reads running
  const retrying = "<!-- agent-labelled:2026-09-21T08:10:00.000Z -->";
  assert.deepStrictEqual(publish(retrying, ["ci"], undefined, "**running**: the agent works"), []);
  // a job that settled inside the budget, such as one whose push lost its lease, retries at once
  const [settled] = publish(recent, ["ci"], undefined, "**refused** `6b06ba4`: remote head moved");
  assert.strictEqual(settled!.args[settled!.args.indexOf("--add-label") + 1], "rsi:fork-sync");
  // the job's label is gone and the body never moved: one retry
  const [retry, ...rest] = publish("<!-- agent-labelled:2026-09-21T07:00:00.000Z -->", ["ci"]);
  assert.deepStrictEqual(rest, []);
  assert.strictEqual(retry!.args[retry!.args.indexOf("--add-label") + 1], "rsi:fork-sync");
  assert.include(retry!.body, "<!-- agent-labelled:2026-09-21T10:00:00.000Z retried -->");
  // a label still on past the job budget never reached a job: drop it, then re-add it
  const [drop, readd, ...after] = publish("<!-- agent-labelled:2026-09-21T07:00:00.000Z -->", [
    "ci",
    "rsi:fork-sync",
  ]);
  assert.deepStrictEqual(after, []);
  assert.strictEqual(drop!.args[drop!.args.indexOf("--remove-label") + 1], "rsi:fork-sync");
  assert.strictEqual(readd!.args[readd!.args.indexOf("--add-label") + 1], "rsi:fork-sync");
  // a new blocking commit re-adds a label the last delivery never consumed
  const older = attentionIssueBody(blockedReport("6".repeat(40)));
  const [rekeyDrop, rekey] = publish(recent, ["ci", "rsi:fork-sync"], older);
  assert.include(rekeyDrop!.args, "--remove-label");
  assert.include(rekey!.args, "--add-label");
  // the retry missed too: a human decides
  assert.deepStrictEqual(
    publish("<!-- agent-labelled:2026-09-21T07:00:00.000Z retried -->", ["ci"]),
    [],
  );
  // a body that moved under the same key (a new candidate sha) rewrites without a label
  const moved = attentionIssueBody(report).replace("A sync run", "An earlier sync run");
  const retried = "<!-- agent-labelled:2026-09-21T07:00:00.000Z retried -->";
  const [rewrite, ...more] = publish(retried, ["ci"], moved);
  assert.deepStrictEqual(more, []);
  assert.notInclude(rewrite!.args, "--add-label");
  assert.include(rewrite!.body, retried);
  // a halted agent gets no label; the body says a human must act, and drops it once unhalted
  const [halted] = publish("", ["ci", "rsi:agent-halted"]);
  assert.notInclude(halted!.args, "--add-label");
  assert.include(halted!.body, "rsi-agent is halted (`rsi:agent-halted`)");
  const haltedBody = `${attentionIssueBody(report)}\n\nrsi-agent is halted (\`rsi:agent-halted\`) and takes no \`rsi:fork-sync\`; a human must fix the sync or remove the label.`;
  const [unhalted] = publish(retried, ["ci"], haltedBody);
  assert.notInclude(unhalted!.body, "rsi:agent-halted");
});

it("makes no write when a stray gh-bot attest footer and machine title suffix decorate the render", () => {
  const report = blockedReport("5".repeat(40));
  const recording = exec({
    gh: () =>
      ok(
        JSON.stringify([
          {
            number: 11,
            title: `${report.blocked!.title} [🔔#3]`,
            body: `${attentionIssueBody(report)}\n<!-- gh-bot:attest sha256:aaaa -->\n<!-- gh-bot:edit-attest sha256:bbbb -->\n`,
            labels: [{ name: "rsi:fork-sync" }],
          },
        ]),
      ),
  });
  const published = publishAttention(recording.runner, "/tmp", report);
  assert.strictEqual(published.blocked?.issue, 11);
  // the stray decorations normalise away: no create, no edit
  assert.strictEqual(
    recording.calls.some(({ args }) => args[0] === "issue" && args[1] !== "list"),
    false,
  );
});

it("falls back to gh issue edit --type when gh rejects --type at create", () => {
  const recording = exec({
    gh: (args) => {
      if (args[0] === "issue" && args[1] === "create")
        return args.includes("--type")
          ? refused("unknown flag: --type")
          : ok("https://github.com/RSI-Software/t3code-hyprws/issues/44\n");
      if (args[0] === "issue" && args[1] === "list") return ok("[]");
      return ok();
    },
  });
  const report = publishAttention(recording.runner, "/tmp", blockedReport("5".repeat(40)));
  assert.strictEqual(report.blocked?.issue, 44);
  assert.strictEqual(report.blocked?.publishedVia, "gh");
  assert.strictEqual(report.blocked?.publishError, null);
  const creates = recording.calls.filter(
    ({ command, args }) => command === "gh" && args[0] === "issue" && args[1] === "create",
  );
  assert.strictEqual(creates.length, 2, "one refused attempt, one bare retry");
  assert.strictEqual(creates[0]!.args.includes("--type"), true);
  assert.strictEqual(creates[1]!.args.includes("--type"), false);
  // the fresh issue gets its Notification type by editing right after create
  const typeEdit = recording.calls.find(
    ({ command, args }) => command === "gh" && args[0] === "issue" && args[1] === "edit",
  );
  assert.notStrictEqual(typeEdit, undefined);
  assert.strictEqual(typeEdit!.args[2], "44");
  const typeIndex = typeEdit!.args.indexOf("--type");
  assert.strictEqual(typeEdit!.args[typeIndex + 1], "Notification 🔔");
  // the same labels on the landed create
  assert.deepStrictEqual(
    creates[1]!.args.filter((argument, index) => creates[1]!.args[index - 1] === "--label"),
    ["ci", "rsi:fork-sync"],
  );
});

it("prints the body and records the refusal when gh refuses", () => {
  const recording = exec({
    gh: (args) =>
      args[0] === "issue" && args[1] === "create"
        ? refused("delegated agents cannot create issues")
        : ok("[]"),
  });
  const printed = capture(() =>
    publishAttention(recording.runner, "/tmp", blockedReport("5".repeat(40))),
  );
  assert.match(printed.value.blocked?.publishError ?? "", /cannot create issues/);
  assert.strictEqual(printed.value.blocked?.publishedVia, null);
  assert.match(printed.output, /\| Path \| Fork commit \| Upstream commit \|/);
  assert.include(printed.output, blockingShaMarker("5".repeat(40)));
});

it("closes every open block and failure issue with one close-and-comment call", () => {
  const bodies: string[] = [];
  // each governed search matches only its own phrase: block issues under the
  // blocked phrase, the failure issue under the sync-failure phrase
  const recording = exec({
    gh: (args) => {
      if (args[0] === "issue" && args[1] === "close") {
        bodies.push(args[args.indexOf("--comment") + 1] ?? "");
        return ok();
      }
      return ok(
        JSON.stringify(
          args[args.indexOf("--search") + 1] === '"hyprws sync failed" in:title'
            ? [{ number: 11, title: "f", body: "z" }]
            : args[args.indexOf("--search") + 1] === '"hyprws refold" in:title'
              ? [{ number: 13, title: "r", body: "w" }]
              : [
                  { number: 7, title: "a", body: "x" },
                  { number: 9, title: "b", body: "y" },
                ],
        ),
      );
    },
  });
  const closures = closeBlocks(recording.runner, "/tmp", "abc1234def");
  assert.deepStrictEqual(closures, [
    { issue: 7, refusal: null },
    { issue: 9, refusal: null },
    { issue: 11, refusal: null },
  ]);
  // one gh issue close call per issue, no sleeps between
  const sequence = recording.calls
    .filter(({ command, args }) => command === "gh" && args[1] === "close")
    .map(({ args }) => String(args[2]));
  assert.deepStrictEqual(sequence, ["7", "9", "11"]);
  // the comment names the applied trunk sha and is the close evidence
  assert.deepStrictEqual(bodies, [
    "Resolved by hyprws abc1234def.",
    "Resolved by hyprws abc1234def.",
    "Resolved by hyprws abc1234def.",
  ]);
  const close = recording.calls.find(
    ({ command, args }) => command === "gh" && args[1] === "close",
  );
  assert.notStrictEqual(close, undefined);
  assert.ok(close!.args.includes("--reason"));
  assert.ok(close!.args.includes("--comment"));
  // only a landing closes the refold issue; a no-op run leaves the fold in flight
  assert.deepStrictEqual(
    closeBlocks(recording.runner, "/tmp", "abc1234def", true).map(({ issue }) => issue),
    [7, 9, 11, 13],
  );
});

it("records a refused close per issue and still closes the others", () => {
  const recording = exec({
    gh: (args) => {
      if (args[0] === "issue" && args[1] === "close")
        return args[2] === "7"
          ? refused("Issue RSI-Software/t3code-hyprws#7 was not closed: no assignee.")
          : ok();
      return ok(
        JSON.stringify(
          args[args.indexOf("--search") + 1] === '"hyprws sync failed" in:title'
            ? []
            : [
                { number: 7, title: "a", body: "x" },
                { number: 9, title: "b", body: "y" },
              ],
        ),
      );
    },
  });
  const closures = closeBlocks(recording.runner, "/tmp", "abc1234def");
  assert.deepStrictEqual(closures, [
    {
      issue: 7,
      refusal:
        'gh issue close 7 --reason completed --comment "Resolved by hyprws abc1234def." --repo RSI-Software/t3code-hyprws failed: Issue RSI-Software/t3code-hyprws#7 was not closed: no assignee.',
    },
    { issue: 9, refusal: null },
  ]);
  // the close still ran for the refused issue, alongside the untouched one
  const closeCalls = recording.calls.filter(
    ({ command, args }) => command === "gh" && args[1] === "close",
  );
  assert.deepStrictEqual(
    closeCalls.map(({ args }) => args[2]),
    ["7", "9"],
  );
});

const checkRedFixture = {
  forkContent: "fork line1\nline2\nline3\n",
  upstreamContent: "line1\nline2\nline3 upstream\n",
};

it("files one governed failure issue when hyprws CI is red on the candidate", () => {
  withFixture(checkRedFixture, (f) => {
    const issueBodies: string[] = [];
    const recording = exec({
      ci: { conclusion: "failure" },
      gh: (args) => {
        if (args[0] === "issue" && args[1] === "create") {
          issueBodies.push(
            NodeFS.readFileSync(args[args.indexOf("--body-file") + 1] ?? "", "utf8"),
          );
          return ok("https://github.com/RSI-Software/t3code-hyprws/issues/42\n");
        }
        return ok("[]");
      },
    });
    const code = capture(() => land(["v1.0.0"], { runner: recording.runner, root: f.root })).value;
    assert.strictEqual(code, 1);
    const report = readReport(f.root, "v1.0.0");
    assert.strictEqual(report.outcome, "failed");
    assert.strictEqual(report.failure?.step, "ci");
    assert.strictEqual(report.failure?.key, "v1.0.0");
    assert.strictEqual(report.failure?.issue, 42);
    assert.strictEqual(report.failure?.publishedVia, "gh");
    assert.strictEqual(report.failure?.publishError, null);
    const create = recording.calls.find(
      ({ command, args }) => command === "gh" && args[0] === "issue" && args[1] === "create",
    );
    assert.notStrictEqual(create, undefined);
    const args = create!.args;
    const value = (name: string): string | undefined => args[args.indexOf(name) + 1];
    assert.strictEqual(value("--title"), "hyprws sync failed at ci (v1.0.0)");
    assert.strictEqual(value("--type"), "Notification 🔔");
    assert.deepStrictEqual(
      args.filter((argument, index) => args[index - 1] === "--label"),
      ["ci", "rsi:fork-sync"],
    );
    assert.deepStrictEqual(
      recording.calls
        .filter(({ args }) => args[0] === "issue" && args[1] === "list")
        .map(({ args }) => args[args.indexOf("--search") + 1]),
      // the driver status looks once at start, then the publish adopts or files
      [
        '"hyprws sync blocked" in:title',
        '"hyprws sync failed" in:title',
        '"hyprws sync blocked" in:title',
        '"hyprws sync failed" in:title',
      ],
    );
    // no issue was open while it ran, so the end state is the status's one write
    const statusWrites = recording.calls.filter(
      ({ command, args }) =>
        command === "gh" && args[0] === "api" && args.some((arg) => arg.startsWith("body=")),
    );
    assert.strictEqual(statusWrites.length, 1);
    assert.include(statusWrites[0]!.args, "repos/RSI-Software/t3code-hyprws/issues/42/comments");
    assert.match(
      statusWrites[0]!.args.find((arg) => arg.startsWith("body=")) ?? "",
      /^body=<!-- hyprws:sync-driver -->\n[^]*❌ \*\*failed\*\* at `ci`: hyprws CI failure on candidate [0-9a-f]{7}: Test Server 2/,
    );
    const body = issueBodies[0] ?? "";
    assert.match(body, /failed at the `ci` step/);
    assert.match(body, /```\nhyprws CI failure on candidate [0-9a-f]{7}: Test Server 2 \(https:/);
    assert.include(body, `| [Test Server 2](${RUN_URL}/job/2) | failure |`);
    assert.notInclude(body, "[Check]");
    assert.include(body, failureMarker("ci", "v1.0.0"));
  });
});

it("a rerun with the same failure edits the issue in place instead of filing again", () => {
  withFixture(checkRedFixture, (f) => {
    let creates = 0;
    const edits: string[] = [];
    let listResponse = ok("[]");
    const recording = exec({
      ci: { conclusion: "failure" },
      gh: (args) => {
        if (args[0] === "issue" && args[1] === "list") return listResponse;
        if (args[0] === "issue" && args[1] === "create") {
          creates += 1;
          return ok("https://github.com/RSI-Software/t3code-hyprws/issues/42\n");
        }
        if (args[0] === "issue" && args[1] === "edit") edits.push(args[2] ?? "");
        return ok();
      },
    });
    assert.strictEqual(
      capture(() => land(["v1.0.0"], { runner: recording.runner, root: f.root })).value,
      1,
    );
    assert.strictEqual(creates, 1);

    listResponse = ok(
      JSON.stringify([
        {
          number: 42,
          title: "hyprws sync failed at ci (v1.0.0)",
          body: `first failure\n${failureMarker("ci", "v1.0.0")}`,
        },
      ]),
    );
    assert.strictEqual(
      capture(() => land(["v1.0.0"], { runner: recording.runner, root: f.root })).value,
      1,
    );
    assert.strictEqual(creates, 1, "never files again");
    // the drifted body is rewritten in place, never commented
    assert.deepStrictEqual(edits, ["42"]);
    assert.strictEqual(
      recording.calls.some(({ args }) => args[0] === "issue" && args[1] === "comment"),
      false,
    );
    const report = readReport(f.root, "v1.0.0");
    assert.strictEqual(report.failure?.issue, 42);
    assert.strictEqual(report.failure?.publishedVia, "gh");
  });
});

it("files a failure issue keyed by the trunk sha when the run crashes before a tag resolves", () => {
  withFixture(checkRedFixture, (f) => {
    const head = f.git(["rev-parse", "HEAD"], f.root);
    const created: Array<{ readonly title: string; readonly body: string }> = [];
    const recording = exec({
      gh: (args) => {
        if (args[0] === "issue" && args[1] === "create") {
          created.push({
            title: args[args.indexOf("--title") + 1] ?? "",
            body: NodeFS.readFileSync(args[args.indexOf("--body-file") + 1] ?? "", "utf8"),
          });
          return ok("https://github.com/RSI-Software/t3code-hyprws/issues/44\n");
        }
        return ok("[]");
      },
    });
    const runner: CommandRunner = {
      run: (command, args, spec) =>
        command === "git" && args[0] === "fetch"
          ? refused("network unreachable")
          : recording.runner.run(command, args, spec),
    };
    const code = capture(() => land([], { runner, root: f.root })).value;
    assert.strictEqual(code, 1);
    // no tag resolved, none was named, so no report is written
    assert.strictEqual(NodeFS.existsSync(reportPath(f.root, "v1.0.0")), false);
    assert.strictEqual(created[0]?.title, `hyprws sync failed at fetch (${head.slice(0, 7)})`);
    assert.include(created[0]?.body ?? "", failureMarker("fetch", head));
    assert.include(created[0]?.body ?? "", "network unreachable");
    const status = recording.calls.find(({ args }) => args.some((arg) => arg.startsWith("body=")));
    assert.include(status?.args ?? [], "repos/RSI-Software/t3code-hyprws/issues/44/comments");
    assert.match(
      status?.args.find((arg) => arg.startsWith("body=")) ?? "",
      /❌ \*\*failed\*\* at `fetch`: .*network unreachable/,
    );
  });
});

it("prints the body and records the refusal when the failure issue cannot publish", () => {
  const recording = exec({
    gh: (args) =>
      args[0] === "issue" && args[1] === "create"
        ? refused("delegated agents cannot create issues")
        : ok("[]"),
  });
  const body = attentionIssueBody(failedReport("push", "v1.0.0"));
  assert.match(body, /failed at the `push` step/);
  assert.include(body, failureMarker("push", "v1.0.0"));
  const printed = capture(() =>
    publishAttention(recording.runner, "/tmp", failedReport("push", "v1.0.0")),
  );
  assert.match(printed.value.failure?.publishError ?? "", /cannot create issues/);
  assert.strictEqual(printed.value.failure?.publishedVia, null);
  assert.include(printed.output, failureMarker("push", "v1.0.0"));
});

it("renders the report and the issue body as pure output of the typed report", () => {
  const report = blockedReport("5".repeat(40));
  const markdown = renderReport(report);
  assert.match(markdown, /🛑 blocked/);
  assert.match(markdown, /Lease: origin\/hyprws at 2222222/);
  assert.match(markdown, /## Decision route/);
  assert.match(markdown, /`\/tmp\/fork-sync\/worktree`/);
  const body = attentionIssueBody(report);
  assert.match(body, /\| Path \| Fork commit \| Upstream commit \| Refusal \|/);
  assert.match(body, /The typed report is the authority/);
  assert.include(body, blockingShaMarker("5".repeat(40)));
  assert.match(body, /git -C \/tmp\/fork-sync\/worktree add/);
});

const appliedFixture = {
  forkContent: "fork line1\nline2\nline3\n",
  upstreamContent: "line1\nline2\nline3 upstream\n",
};

const alreadyAppliedFixture = { ...appliedFixture, forkOnTag: true } as const;

const openBlocks = (): string =>
  JSON.stringify([{ number: 1164, title: "hyprws sync blocked at v1.0.0", body: "stale" }]);

/** Each governed search matches only its own phrase; no failure issue exists in these runs. */
const openBlocksPerPhrase = (args: ReadonlyArray<string>): CommandResult =>
  ok(args[args.indexOf("--search") + 1] === '"hyprws sync blocked" in:title' ? openBlocks() : "[]");

it("a clean applied run closes its open block issues unaided", () => {
  withFixture(appliedFixture, (f) => {
    const { runner } = exec({
      gh: (args) => {
        if (args[0] === "issue" && args[1] === "close") {
          assert.match(
            args[args.indexOf("--comment") + 1] ?? "",
            new RegExp(`Resolved by hyprws ${f.git(["rev-parse", "origin/hyprws"], f.root)}\\.`),
          );
          return ok();
        }
        return openBlocksPerPhrase(args);
      },
    });
    const applied = capture(() => land(["v1.0.0"], { runner, root: f.root }));
    assert.strictEqual(applied.value, 0);
    const report = readReport(f.root, "v1.0.0");
    assert.strictEqual(report.outcome, "applied");
    assert.strictEqual(report.push.pushed, true);
    assert.strictEqual(report.error, null);
    assert.deepStrictEqual(report.closedBlocks, [{ issue: 1164, refusal: null }]);
    assert.match(applied.output, /- ✅ closed block #1164/);
  });
});

it("fails the applied run and records the refusal when the block close is refused", () => {
  withFixture(appliedFixture, (f) => {
    const { runner } = exec({
      gh: (args) =>
        args[0] === "issue" && args[1] === "close"
          ? refused("Issue RSI-Software/t3code-hyprws#1164 was not closed: no assignee.")
          : openBlocksPerPhrase(args),
    });
    const applied = capture(() => land(["v1.0.0"], { runner, root: f.root }));
    assert.strictEqual(applied.value, 1);
    const report = readReport(f.root, "v1.0.0");
    // the push landed; the run still fails so a person sees the refusal
    assert.strictEqual(report.outcome, "applied");
    assert.strictEqual(report.push.pushed, true);
    assert.deepStrictEqual(report.closedBlocks, [
      {
        issue: 1164,
        refusal: `gh issue close 1164 --reason completed --comment "Resolved by hyprws ${f.git(["rev-parse", "origin/hyprws"], f.root)}." --repo RSI-Software/t3code-hyprws failed: Issue RSI-Software/t3code-hyprws#1164 was not closed: no assignee.`,
      },
    ]);
    assert.match(report.error ?? "", /closing stale block issues failed/);
    assert.match(report.error ?? "", /no assignee/);
    assert.match(applied.output, /- ❌ block #1164 close refused: .*no assignee/);
    assert.match(applied.output, /Error: closing stale block issues failed/);
  });
});

it("an already-applied session performs no issue operations", () => {
  withFixture(alreadyAppliedFixture, (f) => {
    const recording = exec({ gh: openBlocksPerPhrase });
    const applied = capture(() => run(["v1.0.0"], { runner: recording.runner, root: f.root }));
    assert.strictEqual(applied.value, 0);
    const report = readReport(f.root, "v1.0.0");
    assert.strictEqual(report.outcome, "already-applied");
    assert.strictEqual(report.land, false);
    assert.deepStrictEqual(report.closedBlocks, []);
    assert.deepStrictEqual(
      recording.calls.filter(({ command, args }) => command === "gh" && args[0] === "issue"),
      [],
    );
  });
});

it("an already-applied run also closes its open block issues unaided", () => {
  withFixture(alreadyAppliedFixture, (f) => {
    const recording = exec({
      gh: (args) => {
        if (args[0] === "issue" && args[1] === "close") {
          assert.match(
            args[args.indexOf("--comment") + 1] ?? "",
            new RegExp(`Resolved by hyprws ${f.git(["rev-parse", "origin/hyprws"], f.root)}\\.`),
          );
          return ok();
        }
        return openBlocksPerPhrase(args);
      },
    });
    const applied = capture(() => land(["v1.0.0"], { runner: recording.runner, root: f.root }));
    assert.strictEqual(applied.value, 0);
    const report = readReport(f.root, "v1.0.0");
    assert.strictEqual(report.outcome, "already-applied");
    assert.strictEqual(report.push.pushed, false);
    assert.strictEqual(report.error, null);
    assert.deepStrictEqual(report.closedBlocks, [{ issue: 1164, refusal: null }]);
    assert.match(applied.output, /- ✅ closed block #1164/);
    const status = recording.calls.find(({ args }) => args.some((arg) => arg.startsWith("body=")));
    assert.include(status?.args ?? [], "repos/RSI-Software/t3code-hyprws/issues/1164/comments");
    assert.match(status?.args.find((arg) => arg.startsWith("body=")) ?? "", /✅ \*\*landed\*\*/);
  });
});

it("an already-applied run fails and records the refusal when the block close is refused", () => {
  withFixture(alreadyAppliedFixture, (f) => {
    const { runner } = exec({
      gh: (args) =>
        args[0] === "issue" && args[1] === "close"
          ? refused("Issue RSI-Software/t3code-hyprws#1164 was not closed: no assignee.")
          : openBlocksPerPhrase(args),
    });
    const applied = capture(() => land(["v1.0.0"], { runner, root: f.root }));
    assert.strictEqual(applied.value, 1);
    const report = readReport(f.root, "v1.0.0");
    assert.strictEqual(report.outcome, "already-applied");
    assert.deepStrictEqual(report.closedBlocks, [
      {
        issue: 1164,
        refusal: `gh issue close 1164 --reason completed --comment "Resolved by hyprws ${f.git(["rev-parse", "origin/hyprws"], f.root)}." --repo RSI-Software/t3code-hyprws failed: Issue RSI-Software/t3code-hyprws#1164 was not closed: no assignee.`,
      },
    ]);
    assert.match(report.error ?? "", /closing stale block issues failed/);
    assert.match(applied.output, /- ❌ block #1164 close refused/);
  });
});

/** A fork stack carrying one owner plus its fixup; the sync must fold the pair. */
const foldFixture = (fixupSubject = "fixup! feat(fork): owned change"): Fixture => {
  const base = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fork-sync-fold-"));
  const git = (args: ReadonlyArray<string>, cwd = base): string => {
    const result = runCommand("git", args, { cwd, maxBuffer: 64 * 1024 * 1024 });
    if (result.status !== 0)
      throw new Error(`git ${args.join(" ")} in ${cwd}: ${result.stderr.trim() || "failed"}`);
    return result.stdout.trim();
  };
  const configure = (cwd: string): void => {
    git(["config", "user.email", "fork@example.invalid"], cwd);
    git(["config", "user.name", "fork"], cwd);
    // The authoring workstation carries a global commit-msg hook that bans agent
    // attribution; fixtures commit with fork trailers, so they opt out locally
    // without touching the operator's global config.
    git(["config", "core.hooksPath", "/dev/null"], cwd);
  };
  const upstream = NodePath.join(base, "upstream.git");
  const origin = NodePath.join(base, "origin.git");
  const repo = NodePath.join(base, "repo");
  git(["init", "--quiet", "--bare", "--initial-branch", "main", upstream]);
  git(["init", "--quiet", "--bare", "--initial-branch", "main", origin]);
  git(["init", "--quiet", "--initial-branch", "main", repo]);
  configure(repo);
  NodeFS.writeFileSync(NodePath.join(repo, "shared.txt"), "line1\nline2\nline3\n");
  git(["add", "."], repo);
  git(["commit", "--quiet", "-m", "base"], repo);
  git(["remote", "add", "origin", origin], repo);
  git(["remote", "add", "upstream", upstream], repo);
  git(["push", "--quiet", "origin", "main"], repo);
  git(["push", "--quiet", "upstream", "main"], repo);
  git(["checkout", "--quiet", "-b", "hyprws", "main"], repo);
  NodeFS.writeFileSync(NodePath.join(repo, "shared.txt"), "fork line1\nline2\nline3\n");
  git(["add", "shared.txt"], repo);
  git(
    [
      "commit",
      "--quiet",
      "-m",
      "feat(fork): owned change\n\nFork-Domain: fork-meta\nFork-Tier: core\nCo-authored-by: fork <fork@example.invalid>",
    ],
    repo,
  );
  NodeFS.writeFileSync(NodePath.join(repo, "shared.txt"), "fork line1 fixed\nline2\nline3\n");
  git(["add", "shared.txt"], repo);
  git(["commit", "--quiet", "-m", fixupSubject], repo);
  git(["push", "--quiet", "origin", "hyprws"], repo);
  git(["checkout", "--quiet", "main"], repo);
  NodeFS.writeFileSync(NodePath.join(repo, "shared.txt"), "line1\nline2\nline3 upstream\n");
  git(["commit", "--quiet", "-am", "upstream change"], repo);
  git(["tag", "v1.0.0"], repo);
  git(["push", "--quiet", "upstream", "main", "v1.0.0"], repo);
  git(["checkout", "--quiet", "hyprws"], repo);
  return {
    root: repo,
    worktree: NodePath.join(repo, ".t3", "fork-sync", "worktree"),
    git,
  };
};

const withFoldFixture = (effect: (fixture: Fixture) => void, fixupSubject?: string): void => {
  const f = foldFixture(fixupSubject);
  try {
    effect(f);
  } finally {
    NodeFS.rmSync(NodePath.dirname(f.root), { recursive: true, force: true });
  }
};

const subjectCommits = (subjects: ReadonlyArray<string>) =>
  subjects.map((subject, index) => ({ sha: `sha${index}`, subject }));

it("refuses a fixup whose subject names no fork commit above the target", () => {
  assert.deepStrictEqual(
    resolveFixups(
      subjectCommits([
        "feat(fork): owned change",
        "fixup! feat(fork): missing change",
        "fixup! feat(fork): missing change (#1600)",
      ]),
    ).refusals,
    [
      'fixup "fixup! feat(fork): missing change" names no fork commit above the target',
      'fixup "fixup! feat(fork): missing change (#1600)" names no fork commit above the target',
    ],
  );
});

it("refuses a fixup whose subject names more than one fork commit above the target", () => {
  assert.deepStrictEqual(
    resolveFixups(
      subjectCommits([
        "feat(fork): twice owned",
        "feat(fork): twice owned",
        "fixup! feat(fork): twice owned",
        "fixup! feat(fork): twice owned (#1600)",
      ]),
    ).refusals,
    [
      'fixup "fixup! feat(fork): twice owned" names 2 fork commits above the target',
      'fixup "fixup! feat(fork): twice owned (#1600)" names 2 fork commits above the target',
    ],
  );
});

it("resolves a squash-landed fixup to the owner it names, keeping an owner's own landing number", () => {
  assert.deepStrictEqual(
    resolveFixups(
      subjectCommits([
        "feat(web): x (#219)",
        "feat(web): y",
        "fixup! feat(web): x (#219) (#1600)",
        "fixup! feat(web): y (#1601)",
        "fixup! feat(web): x (#219)",
      ]),
    ),
    {
      owners: [
        ["sha2", "sha0"],
        ["sha3", "sha1"],
        ["sha4", "sha0"],
      ],
      refusals: [],
    },
  );
});

/** A minimal stack member: foldSyncMessages reads subject, short, and message. */
const foldCommit = (sha: string, message: string): FoldCommit => ({
  sha,
  short: sha.slice(0, 7),
  authorDate: "",
  subject: message.split("\n")[0] ?? "",
  message,
  files: [],
});

it("folds a squash-landed fixup's link into the owner's message as a fold's Squashes section", () => {
  const owner = foldCommit(
    "aaaa1111111",
    "feat: x\n\nFork-Domain: fork-meta\nFork-Tier: core\nCo-authored-by: a <a@b.invalid>",
  );
  const fixup = foldCommit("cccc2222222", "fixup! feat: x (#16)");
  assert.deepStrictEqual(
    [...foldSyncMessages([owner, fixup], [["cccc2222222", "aaaa1111111"]])],
    [
      [
        "aaaa1111111",
        [
          "feat: x",
          "",
          "Squashes:",
          "",
          "- aaaa111 feat: x",
          "- cccc222 fixup! feat: x (#16) (RSI-Software/t3code-hyprws#16)",
          "",
          "Fork-Domain: fork-meta",
          "Fork-Tier: core",
          "Co-authored-by: a <a@b.invalid>",
        ].join("\n"),
      ],
    ],
  );
});

it("lists a sync's plain fixup beside a squash-landed one under the same owner", () => {
  const owner = foldCommit("aaaa1111111", "feat: x\n\nFork-Domain: fork-meta\nFork-Tier: core");
  const landed = foldCommit("cccc2222222", "fixup! feat: x (#16)");
  const plain = foldCommit(
    "dddd3333333",
    "fixup! feat: x\n\nFork-Domain: fork-meta\nFork-Tier: core",
  );
  const folded = foldSyncMessages(
    [owner, landed, plain],
    [
      ["cccc2222222", "aaaa1111111"],
      ["dddd3333333", "aaaa1111111"],
    ],
  ).get("aaaa1111111");
  assert.include(folded, "- cccc222 fixup! feat: x (#16) (RSI-Software/t3code-hyprws#16)");
  assert.include(folded, "- dddd333 fixup! feat: x\n");
});

it("keeps an owner with no link-carrying fixup a plain git fold", () => {
  const owner = foldCommit("aaaa1111111", "feat: x");
  const fixup = foldCommit("cccc2222222", "fixup! feat: x");
  assert.strictEqual(foldSyncMessages([owner, fixup], [["cccc2222222", "aaaa1111111"]]).size, 0);
});

it("separates a folded owner's subject from its existing prose", () => {
  const owner = foldCommit(
    "aaaa1111111",
    "feat: x\n\nExisting behavior.\n\nFork-Domain: fork-meta\nFork-Tier: core",
  );
  const fixup = foldCommit("cccc2222222", "fixup! feat: x (#16)");
  const folded = foldSyncMessages([owner, fixup], [[fixup.sha, owner.sha]]).get(owner.sha);
  assert.isDefined(folded);
  assert.strictEqual(folded?.split("\n\n")[0], owner.subject);
  assert.include(folded, "\n\nExisting behavior.\n\nSquashes:");
});

it("places each resolved fixup under its owner in git's generated todo", () => {
  const todo = [
    "pick aaaa111 feat: a",
    "fixup cccc333 fixup! feat: a",
    "pick bbbb222 feat: b",
    "pick dddd444 fixup! feat: a (#9)",
    "pick eeee555 fixup! feat: b (#10)",
    "pick ffff666 fixup! feat: gone (#11)",
    "",
    "# Rebase 1234567..eeee555 onto 1234567 (5 commands)",
  ].join("\n");
  assert.strictEqual(
    placeFixups(todo, [
      ["cccc3333333", "aaaa1111111"],
      ["dddd4444444", "aaaa1111111"],
      ["eeee5555555", "bbbb2222222"],
      ["ffff6666666", "9999999999"],
    ]),
    [
      "pick aaaa111 feat: a",
      "fixup cccc333 fixup! feat: a",
      "fixup dddd444 fixup! feat: a (#9)",
      "pick bbbb222 feat: b",
      "fixup eeee555 fixup! feat: b (#10)",
      "pick ffff666 fixup! feat: gone (#11)",
      "",
      "# Rebase 1234567..eeee555 onto 1234567 (5 commands)",
    ].join("\n"),
  );
});

it("amends an owner with its folded message after the owner's last fixup", () => {
  const todo = [
    "pick aaaa111 feat: a",
    "pick cccc333 fixup! feat: a (#9)",
    "pick dddd444 fixup! feat: a (#10)",
    "pick bbbb222 feat: b",
  ].join("\n");
  assert.strictEqual(
    placeFixups(
      todo,
      [
        ["cccc3333333", "aaaa1111111"],
        ["dddd4444444", "aaaa1111111"],
      ],
      new Set(["aaaa1111111"]),
    ),
    [
      "pick aaaa111 feat: a",
      "fixup cccc333 fixup! feat: a (#9)",
      "fixup dddd444 fixup! feat: a (#10)",
      'exec git commit --amend --no-verify -F "$(git rev-parse --git-path fork-sync-folds/aaaa1111111.msg)"',
      "pick bbbb222 feat: b",
    ].join("\n"),
  );
});

it("writes no exec line when no owner carries a folded message", () => {
  const todo = ["pick aaaa111 feat: a", "pick cccc333 fixup! feat: a (#9)"].join("\n");
  assert.strictEqual(
    placeFixups(todo, [["cccc3333333", "aaaa1111111"]]),
    ["pick aaaa111 feat: a", "fixup cccc333 fixup! feat: a (#9)"].join("\n"),
  );
});

it("starts the sync rebase interactive with autosquash and the fixup-placing sequence editor", () => {
  withFoldFixture((f) => {
    const seen: Array<{
      readonly args: ReadonlyArray<string>;
      readonly env: NodeJS.ProcessEnv | undefined;
    }> = [];
    const target = { tag: "v1.0.0", sha: f.git(["rev-parse", "v1.0.0"], f.root) };
    const oldSha = f.git(["rev-parse", "hyprws"], f.root);
    const runner: CommandRunner = {
      run: (command, args, spec) => {
        if (command === "git" && args.includes("rebase"))
          seen.push({ args: [...args], env: spec.env });
        return runCommand(command, args, {
          cwd: spec.cwd,
          ...(spec.env === undefined ? {} : { env: spec.env }),
          ...(spec.stream === undefined ? {} : { stream: spec.stream }),
        });
      },
    };
    const outcome = rebaseOnto(runner, f.root, syncRefs(null), target, oldSha, null);
    assert.strictEqual(outcome.status, "applied");
    const initial = seen[0];
    assert.notStrictEqual(initial, undefined);
    assert.ok(initial!.args.includes("-i"));
    assert.ok(initial!.args.includes("--autosquash"));
    assert.strictEqual(initial!.env?.GIT_EDITOR, "true");
    assert.strictEqual(initial!.env?.GIT_SEQUENCE_EDITOR, sequenceEditor());
    assert.strictEqual(initial!.env?.[FOLD_MESSAGES_ENV], "[]");
  });
});

it("folds a squash-landed fixup into its owner, keeping its link above the trailers", () => {
  withFoldFixture((f) => {
    const target = { tag: "v1.0.0", sha: f.git(["rev-parse", "v1.0.0"], f.root) };
    const outcome = rebaseOnto(
      realRunner,
      f.root,
      syncRefs(null),
      target,
      f.git(["rev-parse", "hyprws"], f.root),
      null,
    );
    assert.strictEqual(outcome.status, "applied");
    if (outcome.status !== "applied") return;
    assert.deepStrictEqual(
      f.git(["log", "--format=%s", `v1.0.0..${outcome.newSha}`], f.root).split("\n"),
      ["feat(fork): owned change"],
    );
    assert.strictEqual(
      f.git(["show", `${outcome.newSha}:shared.txt`], f.root),
      "fork line1 fixed\nline2\nline3 upstream",
    );
    // The pre-rebase shas the member lines cite: origin/hyprws still names
    // them, since only the detached worktree moved.
    const fixup = f.git(["rev-parse", "origin/hyprws"], f.root);
    const fixupShort = f.git(["log", "-1", "--format=%h", fixup], f.root);
    const ownerShort = f.git(["log", "-1", "--format=%h", "origin/hyprws^"], f.root);
    const body = f.git(["log", "-1", "--format=%B", outcome.newSha], f.root);
    const bodyLines = body.split("\n").map((line) => line.trim());
    assert.ok(
      bodyLines.includes(
        `- ${fixupShort} fixup! feat(fork): owned change (#1600) (RSI-Software/t3code-hyprws#1600)`,
      ),
      `the folded message keeps the fixup's PR link: ${body}`,
    );
    assert.ok(
      bodyLines.includes(`- ${ownerShort} feat(fork): owned change`),
      `the folded message lists its members: ${body}`,
    );
    // The owner's own trailers survive verbatim as the final block.
    const trailers = f.git(["log", "-1", "--format=%(trailers)", outcome.newSha], f.root);
    assert.match(trailers, /Fork-Domain: fork-meta/);
    assert.match(trailers, /Co-authored-by: fork <fork@example\.invalid>/);
    assert.strictEqual(body.trimEnd().endsWith(trailers.trimEnd()), true);
  }, "fixup! feat(fork): owned change (#1600)");
});

it("refuses a rebased tip that drops a squash landing's pull request link", () => {
  withFoldFixture((f) => {
    const target = { tag: "v1.0.0", sha: f.git(["rev-parse", "v1.0.0"], f.root) };
    const oldSha = f.git(["rev-parse", "hyprws"], f.root);
    // A tip folded the old way: the fixup's changes land, its link does
    // not. The cherry-picked owner keeps its own message and loses the link.
    f.git(["checkout", "--quiet", "--detach", "v1.0.0"], f.root);
    f.git(["cherry-pick", "--quiet", `${oldSha}^`], f.root);
    const dropped = f.git(["rev-parse", "HEAD"], f.root);
    assert.throws(() => refuseDroppedLinks(f.root, target, oldSha, dropped), /t3code-hyprws#1600/);
    // The rebase that keeps the link passes the same guard.
    assert.strictEqual(
      rebaseOnto(realRunner, f.root, syncRefs(null), target, oldSha, null).status,
      "applied",
    );
  }, "fixup! feat(fork): owned change (#1600)");
});

it("retires the link of a fork commit upstream already carries patch-for-patch", () => {
  withFoldFixture((f) => {
    const oldSha = f.git(["rev-parse", "hyprws"], f.root);
    // Upstream lands the fork's exact patches, so the rebase drops both.
    const forkBase = f.git(["merge-base", "v1.0.0", oldSha], f.root);
    f.git(["checkout", "--quiet", "--detach", forkBase], f.root);
    f.git(["commit", "--quiet", "--allow-empty", "-m", "upstream change"], f.root);
    f.git(["cherry-pick", "--quiet", `${forkBase}..${oldSha}`], f.root);
    const target = { tag: "v1.0.1", sha: f.git(["rev-parse", "HEAD"], f.root) };
    assert.doesNotThrow(() => refuseDroppedLinks(f.root, target, oldSha, target.sha));
  }, "fixup! feat(fork): owned change (#1600)");
});

it("retires the link of a fork commit upstream supersedes with its own patch", () => {
  withFoldFixture((f) => {
    const oldSha = f.git(["rev-parse", "hyprws"], f.root);
    // Upstream lands the fork's result as one commit, patch-for-patch with neither fork commit.
    const forkBase = f.git(["merge-base", "v1.0.0", oldSha], f.root);
    f.git(["checkout", "--quiet", "--detach", forkBase], f.root);
    f.git(["checkout", "--quiet", oldSha, "--", "."], f.root);
    f.git(["commit", "--quiet", "-m", "upstream supersedes the fork"], f.root);
    const target = { tag: "v1.0.1", sha: f.git(["rev-parse", "HEAD"], f.root) };
    assert.doesNotThrow(() => refuseDroppedLinks(f.root, target, oldSha, target.sha));
  }, "fixup! feat(fork): owned change (#1600)");
});

it("folds the fixup into its owner so the applied series never carries fix-of-fix", () => {
  withFoldFixture((f) => {
    const fold = (): void => {
      const result = runCommand("git", ["rebase", "-i", "--autosquash", "v1.0.0"], {
        cwd: f.root,
        env: { ...process.env, GIT_SEQUENCE_EDITOR: "true" },
        maxBuffer: 64 * 1024 * 1024,
      });
      if (result.status !== 0)
        throw new Error(`git rebase -i --autosquash in ${f.root}: ${result.stderr.trim()}`);
    };
    fold();
    const subjects = f
      .git(["log", "--format=%s", "v1.0.0..HEAD"], f.root)
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    assert.deepStrictEqual(subjects, ["feat(fork): owned change"]);
    const folded = f.git(["rev-parse", "HEAD^{tree}"], f.root);
    // Rehearsal: folding the same base a second time reaches the same tree.
    f.git(["checkout", "--quiet", "hyprws@{1}"], f.root);
    fold();
    assert.strictEqual(f.git(["rev-parse", "HEAD^{tree}"], f.root), folded);
    // Trailers survive the fold as exactly one contiguous trailer block.
    const body = f.git(["log", "-1", "--format=%B", "HEAD"], f.root);
    const trailers = f.git(["log", "-1", "--format=%(trailers)", "HEAD"], f.root);
    assert.match(trailers, /Fork-Domain: fork-meta/);
    assert.match(trailers, /Fork-Tier: core/);
    assert.match(trailers, /Co-authored-by: fork <fork@example\.invalid>/);
    assert.strictEqual(body.trimEnd().endsWith(trailers.trimEnd()), true);
  });
});

it("keeps the combined check output tail in the failure detail", () => {
  const lines = Array.from({ length: 50 }, (_, index) => `line ${index + 1}`);
  const detail = checkFailureDetail({ status: 1, stdout: lines.join("\n"), stderr: "boom\n" });
  const kept = detail.replace(/ \(exit 1\)$/, "").split("\n");
  assert.strictEqual(kept.length, 40);
  assert.strictEqual(kept[0], "line 12");
  assert.strictEqual(kept[kept.length - 1], "boom");
  assert.match(detail, /exit 1/);
});

it("says no output only when both check streams are empty", () => {
  assert.strictEqual(
    checkFailureDetail({ status: 1, stdout: "", stderr: "" }),
    "no output (exit 1)",
  );
  assert.match(
    checkFailureDetail({ status: 1, stdout: "", stderr: "  \n " }),
    /no output \(exit 1\)/,
  );
});

it("reuses the run a sha already has instead of pushing the candidate again", () => {
  withFixture(checkRedFixture, (f) => {
    capture(() => run(["v1.0.0"], { runner: exec().runner, root: f.root }));
    const tip = readReport(f.root, "v1.0.0").decision.tip!;
    const real = exec({ ci: { known: [tip] } });
    assert.strictEqual(
      capture(() => land(["v1.0.0"], { runner: real.runner, root: f.root })).value,
      0,
    );
    const pushes = real.calls.filter(
      ({ command, args }) => command === "git" && args[0] === "push",
    );
    assert.deepStrictEqual(pushes.length, 1);
    assert.isTrue(isLeasePush(pushes[0]!));
    assert.strictEqual(f.git(["rev-parse", "origin/hyprws"], f.root), tip);
  });
});

it("gives up without moving the trunk when the candidate never gets a CI run", () => {
  withFixture(checkRedFixture, (f) => {
    const shas = forkShas(f);
    const recording = exec({ ci: { silent: true } });
    assert.strictEqual(
      capture(() => land(["v1.0.0"], { runner: recording.runner, root: f.root })).value,
      1,
    );
    const report = readReport(f.root, "v1.0.0");
    assert.deepStrictEqual(report.ci, { run: "", conclusion: "never started", jobs: [] });
    assert.match(report.error ?? "", /^hyprws CI never started on candidate [0-9a-f]{7}$/);
    // five minutes of thirty-second polls, then the run stops waiting
    assert.strictEqual(recording.calls.filter(({ command }) => command === "sleep").length, 10);
    assert.strictEqual(recording.calls.some(isLeasePush), false);
    assert.strictEqual(f.git(["rev-parse", "origin/hyprws"], f.root), shas.fork);
  });
});

it("recreates the candidate branch when a retry pushes the same sha", () => {
  withFixture(checkRedFixture, (f) => {
    const silent = exec({ ci: { silent: true } });
    capture(() => land(["v1.0.0"], { runner: silent.runner, root: f.root }));
    assert.strictEqual(readReport(f.root, "v1.0.0").ci?.conclusion, "never started");
    // The token is fixed: the rerun's push must reach GitHub as a new event.
    const retry = exec();
    assert.strictEqual(
      capture(() => land(["v1.0.0"], { runner: retry.runner, root: f.root })).value,
      0,
    );
    assert.strictEqual(retry.calls.some(isLeasePush), true);
  });
});

it("gives up on a never-started candidate by wall time when GitHub reads are slow", () => {
  withFixture(checkRedFixture, (f) => {
    let clock = 0;
    const timeouts: Array<number | undefined> = [];
    const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
    try {
      const recording = exec({ ci: { silent: true } });
      const runner: CommandRunner = {
        run: (command, args, spec) => {
          // Each run list takes a minute.
          if (command === "gh" && args[0] === "run" && args[1] === "list") {
            clock += 60_000;
            timeouts.push(spec.timeout);
          }
          return recording.runner.run(command, args, spec);
        },
      };
      capture(() => land(["v1.0.0"], { runner, root: f.root }));
      assert.strictEqual(readReport(f.root, "v1.0.0").ci?.conclusion, "never started");
      // five minutes of minute-long reads after the push, not ten thirty-second sleeps
      assert.strictEqual(recording.calls.filter(({ command }) => command === "sleep").length, 5);
      // and no single read may hang past a minute
      assert.isTrue(timeouts.length > 0);
      assert.isTrue(timeouts.every((timeout) => timeout === 60_000));
    } finally {
      now.mockRestore();
    }
  });
});

it("runs the worktree setup in a scrubbed environment", () => {
  const keys = ["T3_SERVICE_LAUNCHER_CONTEXT", "T3CODE_HOME", "GH_REPO", "GH_HOST", "GH_TOKEN"];
  const inherited = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    process.env.T3_SERVICE_LAUNCHER_CONTEXT = '{"childVersion":"9.9.9"}';
    process.env.T3CODE_HOME = "/live-home";
    process.env.GH_REPO = "RSI-Software/t3code-hyprws";
    process.env.GH_HOST = "github.example.com";
    process.env.GH_TOKEN = "kept";
    withFixture(checkRedFixture, (f) => {
      const seen: Array<NodeJS.ProcessEnv | undefined> = [];
      const recording = exec();
      const runner: CommandRunner = {
        run: (command, args, spec) => {
          if (command === "sh") seen.push(spec.env);
          return recording.runner.run(command, args, spec);
        },
      };
      capture(() => run(["v1.0.0"], { runner, root: f.root }));
      assert.strictEqual(seen.length, 1);
      const env = seen[0] ?? {};
      assert.deepStrictEqual(
        Object.keys(env).filter(
          (key) =>
            (key.startsWith("T3") &&
              key !== "T3CODE_PROJECT_ROOT" &&
              key !== "T3CODE_WORKTREE_PATH") ||
            key === "GH_REPO" ||
            key === "GH_HOST",
        ),
        [],
      );
      assert.strictEqual(env.GH_TOKEN, "kept");
    });
  } finally {
    for (const [key, value] of Object.entries(inherited)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

it("refuses an unknown flag, --dry-run, and --land outside GitHub Actions before touching anything", () => {
  const recording = exec();
  vi.stubEnv("GITHUB_ACTIONS", undefined);
  try {
    for (const flag of ["--skip-tests", "--dry-run", "--land"])
      assert.strictEqual(
        run(["v1.0.0", flag], { runner: recording.runner, root: NodeOS.tmpdir() }),
        1,
      );
  } finally {
    vi.unstubAllEnvs();
  }
  assert.deepStrictEqual(recording.calls, []);
});
