// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- The sync driver is Git plumbing; fixtures need real repositories and fixed clocks.

import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, it, vi } from "@effect/vitest";

import { resolveFixups } from "./fork-delta.ts";
import type { FoldCommit } from "./fork-fold.ts";
import {
  attentionIssueBody,
  candidateCi,
  checkFailureDetail,
  closeBlocks,
  foldSyncMessages,
  lostHooks,
  refuseDroppedLinks,
  publishAttention,
  rebaseOnto,
  readReport,
  REGENERATION_ROUTES,
  renderReport,
  reportPath,
  run,
  standingState,
  syncRefs,
  type ForkSyncReport,
} from "./fork-sync.ts";
import {
  agentState,
  fileRefold,
  linearClient,
  settledJobs,
  LINEAR_KEY_ENV,
} from "./fork-sync-linear.ts";
import { runCommand, type CommandResult } from "./lib/fork-command.ts";
import { driverSticky } from "./lib/fork-sync-sticky.ts";
import { GENERATED_HOOK_PATH } from "./lib/fork-hook-guard.ts";
import { realRunner, type CommandRunner } from "./lib/fork-sync-git.ts";
import { placeFixups } from "./lib/fork-sync-todo.ts";

const ok = (stdout = ""): CommandResult => ({ status: 0, stdout, stderr: "" });
const refused = (stderr: string): CommandResult => ({ status: 1, stdout: "", stderr });

const LINEAR_KEY = 'lin_api_"test"';
process.env[LINEAR_KEY_ENV] = LINEAR_KEY;

interface FakeIssue {
  title: string;
  description: string;
  state: string;
  labels: string[];
  comments: Array<{ id: string; body: string; app: boolean; updatedAt: string }>;
}

/** Linear's side of every sync write, with ids that name what they are. */
const fakeLinear = (
  seed: Record<string, Partial<FakeIssue>> = {},
  refuse: (operation: string, variables: any) => string | null = () => null,
) => {
  const issues = new Map<string, FakeIssue>(
    Object.entries(seed).map(([id, issue]) => [
      id,
      { title: "", description: "", state: "Triage", labels: [], comments: [], ...issue },
    ]),
  );
  const writes: Array<{ readonly operation: string; readonly variables: any }> = [];
  let next = 42;
  const answer = (operation: string, variables: any): unknown => {
    const issue = issues.get(variables.id ?? variables.issue ?? variables.input?.issueId);
    switch (operation) {
      case "Open": {
        const nodes = [...issues]
          .filter(
            ([, { title, state }]) =>
              state !== "Done" &&
              variables.filter.or.some((or: any) => title.startsWith(or.title.startsWith)),
          )
          .map(([identifier, { description, labels, comments }]) => ({
            identifier,
            number: Number(identifier.split("-")[1]),
            description,
            labels: { nodes: labels.map((name) => ({ name })) },
            comments: {
              nodes: comments.filter(({ app, body }) => app && body.startsWith(variables.marker)),
            },
          }));
        return { issues: { nodes } };
      }
      case "Team":
        return { teams: { nodes: [{ id: "team" }] } };
      case "State":
        return { workflowStates: { nodes: [{ id: variables.name }] } };
      case "Label":
        return { issueLabels: { nodes: [{ id: variables.name, team: null }] } };
      case "Own":
        return {
          issue: {
            comments: {
              nodes: issue!.comments.filter(
                ({ app, body }) => !app && body.startsWith(variables.marker),
              ),
            },
          },
        };
      case "File": {
        const identifier = `RSI-${next++}`;
        const { title, description, stateId, labelIds } = variables.input;
        issues.set(identifier, {
          title,
          description,
          state: stateId,
          labels: labelIds,
          comments: [],
        });
        return { issueCreate: { success: true, issue: { identifier } } };
      }
      case "Update": {
        const { title, description, stateId, addedLabelIds, removedLabelIds } = variables.input;
        if (title !== undefined) issue!.title = title;
        if (description !== undefined) issue!.description = description;
        if (stateId !== undefined) issue!.state = stateId;
        issue!.labels = issue!.labels
          .filter((name) => !removedLabelIds?.includes(name))
          .concat(addedLabelIds ?? []);
        return { issueUpdate: { success: true } };
      }
      case "Comment": {
        const id = `comment-${next++}`;
        issue!.comments.push({ id, body: variables.input.body, app: false, updatedAt: "" });
        return { commentCreate: { success: true, comment: { id } } };
      }
      case "EditComment": {
        const comment = [...issues.values()]
          .flatMap(({ comments }) => comments)
          .find(({ id }) => id === variables.id);
        comment!.body = variables.input.body;
        return { commentUpdate: { success: true } };
      }
      default:
        return assert.fail(`unknown Linear operation ${operation}`);
    }
  };
  return {
    issues,
    writes,
    curl: (args: ReadonlyArray<string>, config: string): CommandResult => {
      assert.notInclude(args.join(" "), "lin_api_", "the key stays out of argv");
      const [header, , data] = config
        .split("\n")
        .map((line) => line.replace(/^\w+ = "|"$/g, "").replace(/\\(.)/g, "$1"));
      assert.strictEqual(header, `Authorization: ${LINEAR_KEY}`);
      const { query, variables } = JSON.parse(data!);
      const [, kind, operation] = /^(query|mutation) (\w+)/.exec(query)!;
      if (kind === "mutation") writes.push({ operation: operation!, variables });
      const message = refuse(operation!, variables);
      return ok(
        JSON.stringify(
          message === null
            ? { data: answer(operation!, variables) }
            : { data: null, errors: [{ message }] },
        ),
      );
    },
  };
};
type FakeLinear = ReturnType<typeof fakeLinear>;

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
  git(["checkout", "--quiet", "-b", "rsi", options.forkOnTag === true ? "v1.0.0" : "main"], repo);
  NodeFS.writeFileSync(NodePath.join(repo, "shared.txt"), options.forkContent);
  git(["commit", "--quiet", "-am", "fork change"], repo);
  git(["push", "--quiet", "origin", "rsi"], repo);
  if (options.forkOnTag !== true) {
    git(["checkout", "--quiet", "main"], repo);
    tagUpstream();
    git(["checkout", "--quiet", "rsi"], repo);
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

const RUN_URL = "https://github.com/RSI-Software/rsicode/actions/runs/7";
// The candidate pushes rsi CI runs on, in every trunk since October; a trial replays an old one.
const CANDIDATE_PUSH = /^([0-9a-f]{40}):refs\/heads\/(?:sync\/candidate|release\/.+)$/;

/** rsi CI as the fake GitHub runs it: one run per pushed candidate sha. */
interface CiFake {
  /** The run's conclusion; its `Test Server 2` job carries the same one. */
  readonly conclusion?: string;
  /** Polls that see the run in progress before it completes. */
  readonly pending?: number;
  /** Shas that already have a run, as if a previous driver pushed them. */
  readonly known?: ReadonlyArray<string>;
  /** A candidate push starts no run. */
  readonly silent?: boolean;
  /** Each red job's failed log; set, the run also carries rsi CI's red `CI` summary job. */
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
    readonly linear?: FakeLinear;
    readonly ci?: CiFake;
  } = {},
): Recording => {
  const calls: Array<{ command: string; args: ReadonlyArray<string> }> = [];
  const linear = handlers.linear ?? fakeLinear();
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
        if (command === "gh") return assert.fail(`unexpected gh ${args.join(" ")}`);
        if (command === "curl") return linear.curl(args, spec.input ?? "");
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
  fork: f.git(["rev-parse", "rsi"], f.root),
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
    assert.strictEqual(f.git(["rev-parse", "origin/rsi"], f.root), shas.fork);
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
      f.git(["push", "--quiet", "--force", "origin", "rsi"], f.root);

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
      const linear = fakeLinear({}, (operation) =>
        refuse && operation === "File" ? "forbidden" : null,
      );
      const landing = exec({ linear });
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
      const { title, description, labelIds } = linear.writes[0]!.variables.input;
      assert.strictEqual(title, "rsi sync landed v1.0.0: 2 decisions to review");
      assert.include(description, `- [ ] ${decisions[0]}\n- [ ] ${decisions[1]}`);
      assert.deepStrictEqual(labelIds, ["RSI-Software/rsicode"]);
      assert.strictEqual(f.git(["rev-parse", "origin/rsi"], f.root), finished.tip);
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
      const trunk = f.git(["rev-parse", "rsi"], f.root);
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
      assert.strictEqual(f.git(["rev-parse", "origin/rsi"], f.root), folded);
    },
  );
});

it("blocks a land run on a partial marker and never pushes the trunk", () => {
  withFixture(SHARED_CONFLICT, (f) => {
    const shas = forkShas(f);
    session(f);
    handOff(f);
    const linear = fakeLinear();
    const landing = exec({ linear });
    assert.strictEqual(
      capture(() => land(["v1.0.0"], { runner: landing.runner, root: f.root })).value,
      1,
    );
    const report = readReport(f.root, "v1.0.0");
    assert.strictEqual(report.outcome, "blocked");
    assert.isFalse(report.marker?.finished);
    assert.match(report.error ?? "", /^partial marker [0-9a-f]{7}: 1 fork commit left$/);
    assert.isFalse(landing.calls.some(isLeasePush));
    assert.include(linear.issues.get("RSI-42")!.description, "handed off a partial rebase");
    assert.strictEqual(f.git(["rev-parse", "origin/rsi"], f.root), shas.fork);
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
    f.git(["push", "--quiet", "--force", "origin", "rsi"], f.root);
    offer(marker.commit);
    ignored("v1.0.0", marker.commit, `its lease ${marker.lease.slice(0, 7)} is not in origin/rsi`);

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

it("leaves the trunk alone and names the red jobs when rsi CI is red on the candidate", () => {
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
        `rsi CI failure on candidate ${tip.slice(0, 7)}: Test Server 2 (${RUN_URL})`,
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
      assert.match(report.decision.resume, /gh run rerun 7 --failed --repo RSI-Software\/rsicode/);
      // the candidate went out; the trunk never did
      assert.strictEqual(f.git(["rev-parse", "origin/sync/candidate"], f.root), tip);
      assert.strictEqual(recording.calls.some(isLeasePush), false);
      assert.strictEqual(f.git(["rev-parse", "origin/rsi"], f.root), shas.fork);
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
      "RSI-Software/rsicode",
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
    const write = (lines: ReadonlyArray<string>, message: string, file = "apps/a.ts"): string => {
      NodeFS.mkdirSync(NodePath.dirname(NodePath.join(f.root, file)), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(f.root, file), lines.join("\n"));
      f.git(["add", "--force", file], f.root);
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

    const agents = write(["<!-- fork-hook: m/agents -->"], "agents hook", "AGENTS.md");
    const dropped = write(["# T3 Code"], "drop agents hook", "AGENTS.md");
    assert.include(lostHooks(realRunner, f.root, agents, dropped), "m/agents (1→0)");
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
      assert.strictEqual(f.git(["rev-parse", "origin/rsi"], f.root), tip);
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
    f.git(["reset", "--quiet", "--hard", "origin/rsi"], f.worktree);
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
    f.git(["push", "--quiet", "origin", "rsi"], f.root);
    const trunk = f.git(["rev-parse", "rsi"], f.root);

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
    f.git(["push", "--quiet", "origin", "rsi"], f.root);
    const trunk = f.git(["rev-parse", "rsi"], f.root);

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

it("pushes the candidate, waits for rsi CI, then lease-pushes the same sha", () => {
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
        `--force-with-lease=rsi:${report.lease.expectedOld}`,
      ]);
      const lease = recording.calls.find(isLeasePush);
      assert.include(lease!.args, `${tip}:rsi`);
      assert.strictEqual(f.git(["rev-parse", "origin/rsi"], f.root), tip);
      // The clean local trunk follows, checkout included.
      assert.strictEqual(f.git(["rev-parse", "rsi"], f.root), tip);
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
    const fork = f.git(["rev-parse", "rsi"], f.root);
    f.git(["push", "--quiet", "origin", "rsi:refs/heads/trial/t1/rsi"], f.root);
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
      linear: fakeLinear({}, () => assert.fail("a trial touches no issue")),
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
    f.git(["push", "--quiet", "origin", "HEAD:refs/heads/trial/t1/rsi"], f.root);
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
    // The candidate sits under `release/**`, which an old trunk's rsi CI already runs on push.
    assert.deepStrictEqual(refs(), {
      ...before,
      "refs/heads/trial/t1/rsi": tip,
      "refs/heads/release/trial/t1/candidate": tip,
      "refs/heads/trial/t1/resolution": handedOff,
    });
    assert.deepStrictEqual(liveState(), live);
    assert.strictEqual(f.git(["rev-parse", "rsi"], f.root), fork);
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
            ? refused("! [rejected] rsi (stale info)\n")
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
      assert.strictEqual(f.git(["rev-parse", "origin/rsi"], f.root), shas.fork);

      // A dirty trunk checkout keeps local rsi where it was and says so. The
      // rerun starts inside the kept worktree it then drops.
      NodeFS.writeFileSync(NodePath.join(f.root, "shared.txt"), "local edit\n");
      const { output, value: code } = capture(() =>
        land(["v1.0.0"], { runner: exec().runner, root: f.worktree }),
      );
      assert.strictEqual(code, 0);
      const pushed = readReport(f.root, "v1.0.0");
      assert.strictEqual(pushed.outcome, "applied");
      assert.strictEqual(pushed.trunk.after, tip);
      assert.strictEqual(f.git(["rev-parse", "origin/rsi"], f.root), tip);
      assert.strictEqual(f.git(["rev-parse", "rsi"], f.root), shas.fork);
      assert.match(output, /local rsi kept at .*: its checkout .* has local changes/);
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
      f.git(["push", "--quiet", "origin", "rsi"], f.root);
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
      f.git(["push", "--quiet", "origin", "rsi"], f.root);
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
      f.git(["push", "--quiet", "origin", "rsi"], f.root);
      // Upstream deletes the file in the new release tag.
      f.git(["checkout", "--quiet", "main"], f.root);
      f.git(["rm", "--quiet", "shared.txt"], f.root);
      f.git(["commit", "--quiet", "-m", "upstream deletes shared"], f.root);
      f.git(["tag", "v2.0.0"], f.root);
      f.git(["push", "--quiet", "upstream", "main", "v2.0.0"], f.root);
      f.git(["checkout", "--quiet", "rsi"], f.root);

      const { runner, calls } = exec();
      const applied = capture(() => run(["v2.0.0"], { runner, root: f.root }));
      assert.strictEqual(applied.value, 0);
      const report = readReport(f.root, "v2.0.0");
      assert.strictEqual(report.outcome, "rebased");
      assert.notStrictEqual(report.trunk.after, null);
      assert.strictEqual(report.conflicts.length, 2);
      // Auto maintenance detached by a sequencer commit would race the next
      // pick for MERGE_RR.lock (RSI-Software/rsicode#1459).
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
      f.git(["checkout", "--quiet", "rsi"], f.root);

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
      f.git(["push", "--quiet", "--force", "origin", "rsi"], f.root);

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
  f.git(["push", "--quiet", "--force", "origin", "rsi"], f.root);
  f.git(["checkout", "--quiet", "main"], f.root);
  NodeFS.writeFileSync(NodePath.join(f.root, path), sides.upstream);
  f.git(["commit", "--quiet", "-am", `upstream rewrites ${path}`], f.root);
  f.git(["tag", "v2.0.0"], f.root);
  f.git(["push", "--quiet", "upstream", "main", "v2.0.0"], f.root);
  f.git(["checkout", "--quiet", "rsi"], f.root);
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
      f.git(["branch", "unused", "main"], local);
      f.git(["remote", "remove", "upstream"], f.root);
      f.git(["tag", "-d", "v1.0.0"], f.root);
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
            args.includes("upstream"),
        ),
      );
      assert.strictEqual(readReport(f.root, "v1.0.0").outcome, "already-applied");
      assert.isEmpty(f.git(["for-each-ref", "refs/remotes/upstream/unused"], f.root));
      assert.strictEqual(
        f.git(["rev-parse", "v1.0.0"], f.root),
        f.git(["rev-parse", "upstream/main"], f.root),
      );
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
      const linear = fakeLinear();
      const recording = exec({ linear });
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
      const filed = linear.issues.get("RSI-42")!;
      assert.strictEqual(filed.title, "rsi sync failed at target (v9.9.9)");
      assert.strictEqual(standingState(filed.description)?.key, "sync-failure:target:v9.9.9");
    },
  );
});

const blockedReport = (blockingSha: string): ForkSyncReport => ({
  schema: "fork.sync-report.v4",
  outcome: "blocked",
  land: true,
  startedAt: "2026-09-21T10:00:00.000Z",
  finishedAt: "2026-09-21T10:01:00.000Z",
  repository: "RSI-Software/rsicode",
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
    title: "rsi sync blocked at rebase (v1.0.0)",
    blockingSha,
    publishError: null,
  },
  failure: null,
  marker: null,
  push: { pushed: false, detail: "" },
  error: "blocked",
});

const failedReport = (step: string, key: string): ForkSyncReport => ({
  schema: "fork.sync-report.v4",
  outcome: "failed",
  land: true,
  startedAt: "2026-09-21T10:00:00.000Z",
  finishedAt: "2026-09-21T10:01:00.000Z",
  repository: "RSI-Software/rsicode",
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
    title: `rsi sync failed at ${step} (${key})`,
    step,
    key,
    publishError: null,
  },
  marker: null,
  push: { pushed: false, detail: "" },
  error: "rsi CI failure on candidate 1111111: Check",
});

const AGENT = "rsi:fork-sync";
const REPO = "RSI-Software/rsicode";

/** rsi-agent's status comment, as its Linear label trigger writes one for a branch write. */
const agentComment = (head: string, summary: string, updatedAt: string, app = true) => ({
  id: "agent",
  app,
  updatedAt,
  body: `[//]: # (rsi:fork-sync)\n\n### \`rsi:fork-sync\` · ${head}\n\n${summary}\n\n*rsibot for Linear* · 🕐 21 Sept 22:00\n\n[//]: # (rsi-status e30)`,
});
const settledComment = (status: string, updatedAt: string, app = true) =>
  agentComment(
    status === "pushed" ? "✅ done" : "⚠️ failed",
    `fork-sync on [RSI-11](https://linear.app/x/issue/RSI-11): ${status} to \`sync/resolution\`: the reason.`,
    updatedAt,
    app,
  );

it("edits one driver status comment in place across a run's states", () => {
  const linear = fakeLinear({ "RSI-7": {} });
  const client = linearClient(exec({ linear }).runner, "/tmp", REPO);
  const run = { tag: "v1.0.0", startedAt: new Date(0), picked: null, url: null };
  driverSticky(
    client,
    run,
    () => null,
    () => new Date(0),
  )({ kind: "rebasing" });
  assert.lengthOf(linear.writes, 0, "no open issue: nothing to post on");
  for (const _ of [0, 1]) {
    const post = driverSticky(
      client,
      run,
      () => "RSI-7",
      () => new Date(60_000),
    );
    post({ kind: "rebasing" });
    post({ kind: "ci", candidate: "a".repeat(40) });
    post({ kind: "landed", sha: "b".repeat(40) });
  }
  assert.deepStrictEqual(
    linear.writes.map(({ operation }) => operation),
    ["Comment", ...Array.from({ length: 5 }, () => "EditComment")],
  );
  assert.lengthOf(linear.issues.get("RSI-7")!.comments, 1);
  using stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  driverSticky(
    linearClient(exec({ linear: fakeLinear({}, () => "no access") }).runner, "/tmp", REPO),
    run,
    () => "RSI-7",
    () => new Date(0),
  )({ kind: "rebasing" });
  assert.match(String(stderr.mock.calls[0]?.[0]), /driver status not posted: .*no access/);
});

it.each([
  ["carry", true],
  ["hooks", true],
  ["ci", true],
  ["push", false],
] as const)("a failure at %s labels the job: %s", (step, labelled) => {
  const linear = fakeLinear();
  publishAttention(exec({ linear }).runner, "/tmp", failedReport(step, "v1.0.0"));
  assert.strictEqual(linear.issues.get("RSI-42")!.labels.includes(AGENT), labelled);
});

it("files one Triage issue under the repo label, then adds the agent label", () => {
  const linear = fakeLinear();
  const report = publishAttention(exec({ linear }).runner, "/tmp", blockedReport("5".repeat(40)));
  assert.strictEqual(report.blocked?.issue, "RSI-42");
  const [file, label, ...rest] = linear.writes;
  assert.deepStrictEqual(rest, []);
  const { description, ...filed } = file!.variables.input;
  assert.deepStrictEqual(filed, {
    teamId: "team",
    stateId: "Triage",
    labelIds: [REPO],
    title: "rsi sync blocked at rebase (v1.0.0)",
  });
  assert.deepStrictEqual(label!.variables, { id: "RSI-42", input: { addedLabelIds: [AGENT] } });
  assert.match(description, /^Origin: rsi sync run onto v1\.0\.0; `vp run fork:sync v1\.0\.0`\./);
  assert.match(
    description,
    /\| `apps\/web\/src\/page\.tsx` \| `4444444 feat: fork seam` \| `5555555 feat: upstream rewrite` \|/,
  );
  assert.notInclude(description, "<!--", "Linear shows an HTML comment as text");
  assert.strictEqual(standingState(description)?.key, `blocking-sha:${"5".repeat(40)}`);
});

it.each(["blocked", "failed"] as const)(
  "keeps one %s issue across red kinds and targets, supersedes older ones, and closes it on green",
  (kind) => {
    const block = blockedReport("5".repeat(40));
    const failure = failedReport("ci", "v1.0.0");
    const linear = fakeLinear({ "RSI-7": { title: "rsi sync failed at check (v0.9.0)" } });
    const { runner } = exec({ linear });
    const publish = (report: ForkSyncReport) => {
      const published = publishAttention(runner, "/tmp", report);
      return (published.blocked ?? published.failure)!.issue;
    };
    linear.issues.set("RSI-12", {
      ...linear.issues.get("RSI-7")!,
      title: `rsi sync ${kind} at rebase (v1.0.0)`,
    });
    assert.strictEqual(publish(kind === "blocked" ? block : failure), "RSI-12");
    assert.strictEqual(linear.issues.get("RSI-7")!.state, "Done");
    assert.strictEqual(linear.issues.get("RSI-7")!.comments[0]?.body, "Superseded by RSI-12.");
    assert.strictEqual(publish(block), "RSI-12");
    assert.strictEqual(publish(failure), "RSI-12");
    const next = { ...failedReport("ci", "v1.1.0"), startedAt: "2026-09-22T10:00:00.000Z" };
    assert.strictEqual(publish(next), "RSI-12");
    const { title, description } = linear.issues.get("RSI-12")!;
    assert.strictEqual(title, "rsi sync failed at ci (v1.1.0)");
    assert.include(description, "Open since 2026-09-21 across 2 targets; each red run rewrites");
    assert.include(
      description,
      "- 2026-09-22 · `v1.1.0` · ci\n- 2026-09-21 · `v1.0.0` · ci\n- 2026-09-21 · `v1.0.0` · upstream 5555555",
    );
    assert.deepStrictEqual(closeBlocks(runner, "/tmp", "abc1234"), [
      { issue: "RSI-12", refusal: null },
    ]);
    assert.strictEqual(linear.issues.get("RSI-12")!.state, "Done");
    assert.strictEqual(linear.issues.size, 2, "never files again");
  },
);

it("retries the agent once per key, after its job settles or the job budget has passed", () => {
  const report = blockedReport("5".repeat(40));
  /** The standing issue as an earlier run left it at `labelledAt`, then republished at 10:00. */
  const republish = (
    labelledAt: string,
    issue: {
      readonly labels?: ReadonlyArray<string>;
      readonly comment?: FakeIssue["comments"][number];
      readonly retried?: boolean;
      readonly sha?: string;
      readonly describe?: (description: string) => string;
    } = {},
  ) => {
    const linear = fakeLinear();
    const { runner } = exec({ linear });
    const at = (hour: string) => ({ startedAt: `2026-09-21T${hour}:00.000Z` });
    publishAttention(runner, "/tmp", {
      ...blockedReport(issue.sha ?? "5".repeat(40)),
      ...at(issue.retried === true ? "00:00" : labelledAt),
    });
    const standing = linear.issues.get("RSI-42")!;
    if (issue.retried === true) {
      standing.labels = [REPO];
      publishAttention(runner, "/tmp", { ...report, ...at(labelledAt) });
      assert.isTrue(standingState(standing.description)?.retried);
    }
    standing.labels = [REPO, ...(issue.labels ?? [])];
    standing.comments = issue.comment === undefined ? [] : [issue.comment];
    standing.description = (issue.describe ?? ((text) => text))(standing.description);
    linear.writes.length = 0;
    const published = publishAttention(runner, "/tmp", report);
    assert.strictEqual(published.blocked?.publishError, null);
    return {
      state: standingState(standing.description)!,
      writes: linear.writes.map(({ variables: { input } }) =>
        input.removedLabelIds ? "drop" : input.addedLabelIds ? "add" : "edit",
      ),
      description: standing.description,
    };
  };
  const writes = (...args: Parameters<typeof republish>) => republish(...args).writes;
  const after = "2026-09-21T09:30:00.000Z";
  const running = agentComment("🔄 running", "", after);

  // still labelled, or a job may still be running: no write
  assert.deepStrictEqual(writes("09:00", { labels: [AGENT] }), []);
  assert.deepStrictEqual(writes("09:00"), []);
  assert.deepStrictEqual(writes("09:00", { comment: running }), []);
  // three hours in, a retry can still be live after waiting for admission
  assert.deepStrictEqual(writes("07:00", { comment: running }), []);
  // a settled job retries at once, whether its push was refused or it never pushed
  for (const status of ["refused `6b06ba4`", "unchanged `6b06ba4`", "failed", "withheld"]) {
    const { state, writes } = republish("09:00", { comment: settledComment(status, after) });
    assert.deepStrictEqual(writes, ["add"], status);
    assert.deepStrictEqual(
      [state.labelledAt, state.retried],
      ["2026-09-21T10:00:00.000Z", true],
      status,
    );
  }
  // a status from before the label says nothing about its job
  const stalePush = settledComment("refused", "2026-09-21T08:00:00.000Z");
  assert.deepStrictEqual(writes("09:00", { comment: stalePush }), []);
  // the label was consumed and the job never reported: one retry past the budget
  assert.deepStrictEqual(writes("01:00"), ["add"]);
  // a label still on past the budget never reached a job: only a real change fires a webhook
  assert.deepStrictEqual(writes("01:00", { labels: [AGENT] }), ["drop", "add"]);
  // an explicit blocker waits for a human; only the app's own comment says so
  const blocked = settledComment("blocked", after);
  assert.deepStrictEqual(writes("09:00", { comment: blocked }), []);
  assert.deepStrictEqual(writes("01:00", { comment: blocked }), []);
  assert.deepStrictEqual(writes("01:00", { comment: settledComment("blocked", after, false) }), [
    "add",
  ]);
  // a different blocking commit is new work, even past a blocker or a spent retry
  const older = { sha: "6".repeat(40) };
  assert.deepStrictEqual(writes("01:00", { ...older, comment: blocked }), ["add"]);
  assert.deepStrictEqual(writes("09:00", { ...older, labels: [AGENT] }), ["drop", "add"]);
  // the retry missed too, or its state is unreadable: a human decides
  const spent = { retried: true, comment: settledComment("failed", after) };
  assert.deepStrictEqual(writes("09:00", spent), []);
  const lost = republish("01:00", { describe: () => "rewritten by hand" });
  assert.deepStrictEqual(lost.writes, ["edit"]);
  assert.isTrue(lost.state.retried);
  // a halted agent gets no label, and the body says a human must act
  const halted = republish("01:00", { labels: ["rsi:agent-halted"] });
  assert.deepStrictEqual(halted.writes, ["edit"]);
  assert.include(halted.description, "The agent is halted (`rsi:agent-halted`)");
});

it("reads rsi-agent's status comment and keys only a result that can earn the retry", () => {
  const at = "2026-09-21T09:30:00.000Z";
  const history = "\n\n+++ History\n\n| 21 Sept | ⚠️ failed | 4m | |\n\n+++";
  const states = [
    agentComment("⏳ queued", "", at),
    agentComment("🔄 running · retrying", `This try failed; the queue tries again.${history}`, at),
    settledComment("pushed `6b06ba4`", at),
    settledComment("blocked", at),
    settledComment("unchanged `6b06ba4`", at),
    agentComment("⚠️ failed", "Something else broke.", at),
  ].map(({ body }) => agentState(body));
  assert.deepStrictEqual(states, ["queued", "running", "pushed", "blocked", "unchanged", "failed"]);
  const issues = states.map((state, index) => ({
    identifier: `RSI-${index}`,
    number: index,
    description: "",
    labels: [],
    agent: { state, updatedAt: at },
  }));
  assert.deepStrictEqual(settledJobs(issues), [`RSI-4 unchanged ${at}`, `RSI-5 failed ${at}`]);
});

it("files one labelled refold issue, unless one is open", () => {
  const linear = fakeLinear();
  const client = linearClient(exec({ linear }).runner, "/tmp", REPO);
  assert.strictEqual(fileRefold(client, "v1.0.0-rsi.1"), "filed RSI-42");
  assert.strictEqual(fileRefold(client, "v1.0.1-rsi.1"), "RSI-42 is already open");
  const { title, state, labels } = linear.issues.get("RSI-42")!;
  assert.deepStrictEqual(
    [title, state, labels],
    ["rsi refold (v1.0.0-rsi.1)", "Triage", [REPO, AGENT]],
  );
});

it("prints the body and records the refusal when Linear refuses, is down, or has no key", () => {
  const report = blockedReport("5".repeat(40));
  const publish = (runner: CommandRunner) =>
    capture(() => publishAttention(runner, "/tmp", report));
  const denied = publish(exec({ linear: fakeLinear({}, () => "no access") }).runner);
  const down = publish({ run: () => refused("curl: (6) Could not resolve host") });
  vi.stubEnv(LINEAR_KEY_ENV, "");
  const keyless = publish(exec().runner);
  vi.unstubAllEnvs();
  for (const [{ value, output }, error] of [
    [denied, /no access/],
    [down, /Could not resolve host/],
    [keyless, /RSI_SYNC_LINEAR_KEY is not set/],
  ] as const) {
    assert.match(value.blocked?.publishError ?? "", error);
    assert.notInclude(value.blocked?.publishError ?? "", "lin_api_");
    assert.strictEqual(value.blocked?.issue, null);
    assert.match(output, /\| Path \| Fork commit \| Upstream commit \|/);
  }
});

it("closes every open sync issue with its evidence, past a refusal; only a landing closes the refold", () => {
  const seed = {
    "RSI-7": { title: "rsi sync blocked at rebase (v1.0.0)" },
    "RSI-9": { title: "rsi sync failed at ci (v1.0.0)" },
    "RSI-13": { title: "rsi refold (v1.0.0-rsi.1)" },
    "RSI-14": { title: "rsi sync landed v1.0.0: 1 decision to review" },
  };
  const linear = fakeLinear(seed, (operation, { id }) =>
    operation === "Update" && id === "RSI-9" ? "no access" : null,
  );
  assert.deepStrictEqual(closeBlocks(exec({ linear }).runner, "/tmp", "abc1234def"), [
    { issue: "RSI-9", refusal: "Linear: no access" },
    { issue: "RSI-7", refusal: null },
  ]);
  assert.strictEqual(linear.issues.get("RSI-7")!.state, "Done");
  assert.strictEqual(linear.issues.get("RSI-7")!.comments[0]?.body, "Resolved by rsi abc1234def.");
  assert.deepStrictEqual(
    closeBlocks(exec({ linear: fakeLinear(seed) }).runner, "/tmp", "abc1234def", true).map(
      ({ issue }) => issue,
    ),
    ["RSI-13", "RSI-9", "RSI-7"],
  );
});

const checkRedFixture = {
  forkContent: "fork line1\nline2\nline3\n",
  upstreamContent: "line1\nline2\nline3 upstream\n",
};

it("a red candidate files one issue with its driver status, and a rerun reuses it", () => {
  withFixture(checkRedFixture, (f) => {
    const linear = fakeLinear();
    const { runner } = exec({ ci: { conclusion: "failure" }, linear });
    for (const _ of [0, 1]) {
      assert.strictEqual(capture(() => land(["v1.0.0"], { runner, root: f.root })).value, 1);
      const { failure, outcome } = readReport(f.root, "v1.0.0");
      assert.strictEqual(outcome, "failed");
      assert.deepStrictEqual(failure, {
        issue: "RSI-42",
        title: "rsi sync failed at ci (v1.0.0)",
        step: "ci",
        key: "v1.0.0",
        publishError: null,
      });
    }
    assert.strictEqual(linear.issues.size, 1, "never files again");
    const { description, comments } = linear.issues.get("RSI-42")!;
    assert.match(description, /failed at the `ci` step/);
    assert.match(
      description,
      /```\nrsi CI failure on candidate [0-9a-f]{7}: Test Server 2 \(https:/,
    );
    assert.include(description, `| [Test Server 2](${RUN_URL}/job/2) | failure |`);
    assert.notInclude(description, "[Check]");
    assert.lengthOf(comments, 1);
    assert.match(
      comments[0]!.body,
      /^\[\/\/\]: # \(rsi:sync-driver\)\n[^]*❌ \*\*failed\*\* at `ci`: rsi CI failure on candidate [0-9a-f]{7}: Test Server 2/,
    );
  });
});

it("files a failure issue keyed by the trunk sha when the run crashes before a tag resolves", () => {
  withFixture(checkRedFixture, (f) => {
    const head = f.git(["rev-parse", "HEAD"], f.root);
    const linear = fakeLinear();
    const recording = exec({ linear });
    const runner: CommandRunner = {
      run: (command, args, spec) =>
        command === "git" && args[0] === "fetch"
          ? refused("network unreachable")
          : recording.runner.run(command, args, spec),
    };
    assert.strictEqual(capture(() => land([], { runner, root: f.root })).value, 1);
    // no tag resolved, none was named, so no report is written
    assert.strictEqual(NodeFS.existsSync(reportPath(f.root, "v1.0.0")), false);
    const { title, description, comments } = linear.issues.get("RSI-42")!;
    assert.strictEqual(title, `rsi sync failed at fetch (${head.slice(0, 7)})`);
    assert.strictEqual(standingState(description)?.key, `sync-failure:fetch:${head}`);
    assert.include(description, "network unreachable");
    assert.match(comments[0]!.body, /❌ \*\*failed\*\* at `fetch`: .*network unreachable/);
  });
});

it("renders the report and the issue body as pure output of the typed report", () => {
  const report = blockedReport("5".repeat(40));
  const markdown = renderReport(report);
  assert.match(markdown, /🛑 blocked/);
  assert.match(markdown, /Lease: origin\/rsi at 2222222/);
  assert.match(markdown, /## Decision route/);
  assert.match(markdown, /`\/tmp\/fork-sync\/worktree`/);
  const body = attentionIssueBody(report);
  assert.match(body, /\| Path \| Fork commit \| Upstream commit \| Refusal \|/);
  assert.match(body, /The typed report is the authority/);
  assert.match(body, /git -C \/tmp\/fork-sync\/worktree add/);
});

const appliedFixture = {
  forkContent: "fork line1\nline2\nline3\n",
  upstreamContent: "line1\nline2\nline3 upstream\n",
};

const alreadyAppliedFixture = { ...appliedFixture, forkOnTag: true } as const;

const openBlock = () => ({ "RSI-9": { title: "rsi sync blocked at rebase (v1.0.0)" } });

it.each([
  ["applied", appliedFixture],
  ["already-applied", alreadyAppliedFixture],
] as const)("a clean %s run closes its open issue, and fails on a refused close", (outcome, on) => {
  for (const refuse of [false, true])
    withFixture(on, (f) => {
      const linear = fakeLinear(openBlock(), (operation, { input }) =>
        refuse && operation === "Update" && input.stateId === "Done" ? "no access" : null,
      );
      const { runner } = exec({ linear });
      const closed = capture(() => land(["v1.0.0"], { runner, root: f.root }));
      // the push landed; a refused close still fails the run so a person sees it
      assert.strictEqual(closed.value, refuse ? 1 : 0);
      const report = readReport(f.root, "v1.0.0");
      assert.strictEqual(report.outcome, outcome);
      assert.strictEqual(report.push.pushed, outcome === "applied");
      assert.deepStrictEqual(report.closedBlocks, [
        { issue: "RSI-9", refusal: refuse ? "Linear: no access" : null },
      ]);
      const { state, comments } = linear.issues.get("RSI-9")!;
      assert.include(
        comments.map(({ body }) => body),
        `Resolved by rsi ${f.git(["rev-parse", "origin/rsi"], f.root)}.`,
      );
      if (refuse) {
        assert.match(report.error ?? "", /closing stale block issues failed: RSI-9: .*no access/);
        assert.match(closed.output, /- ❌ block RSI-9 close refused: .*no access/);
        return;
      }
      assert.strictEqual(state, "Done");
      assert.strictEqual(report.error, null);
      assert.match(closed.output, /- ✅ closed block RSI-9/);
      assert.isTrue(comments.some(({ body }) => /✅ \*\*landed\*\*/.test(body)));
    });
});

it("a landing survives a Linear outage as a reported error", () => {
  withFixture(appliedFixture, (f) => {
    const { runner } = exec({ linear: fakeLinear({}, () => "down for maintenance") });
    using _stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    assert.strictEqual(capture(() => land(["v1.0.0"], { runner, root: f.root })).value, 1);
    const report = readReport(f.root, "v1.0.0");
    assert.strictEqual(report.outcome, "applied");
    assert.isTrue(report.push.pushed);
    assert.match(report.error ?? "", /down for maintenance/);
  });
});

it("an already-applied session performs no issue operations", () => {
  withFixture(alreadyAppliedFixture, (f) => {
    const recording = exec({ linear: fakeLinear(openBlock()) });
    const applied = capture(() => run(["v1.0.0"], { runner: recording.runner, root: f.root }));
    assert.strictEqual(applied.value, 0);
    const report = readReport(f.root, "v1.0.0");
    assert.strictEqual(report.outcome, "already-applied");
    assert.deepStrictEqual(report.closedBlocks, []);
    assert.isFalse(recording.calls.some(({ command }) => command === "curl"));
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
  git(["checkout", "--quiet", "-b", "rsi", "main"], repo);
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
  git(["push", "--quiet", "origin", "rsi"], repo);
  git(["checkout", "--quiet", "main"], repo);
  NodeFS.writeFileSync(NodePath.join(repo, "shared.txt"), "line1\nline2\nline3 upstream\n");
  git(["commit", "--quiet", "-am", "upstream change"], repo);
  git(["tag", "v1.0.0"], repo);
  git(["push", "--quiet", "upstream", "main", "v1.0.0"], repo);
  git(["checkout", "--quiet", "rsi"], repo);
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
          "- cccc222 fixup! feat: x (#16) (RSI-Software/rsicode#16)",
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
  assert.include(folded, "- cccc222 fixup! feat: x (#16) (RSI-Software/rsicode#16)");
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

it("starts the sync rebase interactive with autosquash and a noninteractive commit editor", () => {
  withFoldFixture((f) => {
    const seen: Array<{
      readonly args: ReadonlyArray<string>;
      readonly env: NodeJS.ProcessEnv | undefined;
    }> = [];
    const target = { tag: "v1.0.0", sha: f.git(["rev-parse", "v1.0.0"], f.root) };
    const oldSha = f.git(["rev-parse", "rsi"], f.root);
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
      f.git(["rev-parse", "rsi"], f.root),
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
    // The pre-rebase shas the member lines cite: origin/rsi still names
    // them, since only the detached worktree moved.
    const fixup = f.git(["rev-parse", "origin/rsi"], f.root);
    const fixupShort = f.git(["log", "-1", "--format=%h", fixup], f.root);
    const ownerShort = f.git(["log", "-1", "--format=%h", "origin/rsi^"], f.root);
    const body = f.git(["log", "-1", "--format=%B", outcome.newSha], f.root);
    const bodyLines = body.split("\n").map((line) => line.trim());
    assert.ok(
      bodyLines.includes(
        `- ${fixupShort} fixup! feat(fork): owned change (#1600) (RSI-Software/rsicode#1600)`,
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
    const oldSha = f.git(["rev-parse", "rsi"], f.root);
    // A tip folded the old way: the fixup's changes land, its link does
    // not. The cherry-picked owner keeps its own message and loses the link.
    f.git(["checkout", "--quiet", "--detach", "v1.0.0"], f.root);
    f.git(["cherry-pick", "--quiet", `${oldSha}^`], f.root);
    const dropped = f.git(["rev-parse", "HEAD"], f.root);
    assert.throws(() => refuseDroppedLinks(f.root, target, oldSha, dropped), /rsicode#1600/);
    // The rebase that keeps the link passes the same guard.
    assert.strictEqual(
      rebaseOnto(realRunner, f.root, syncRefs(null), target, oldSha, null).status,
      "applied",
    );
  }, "fixup! feat(fork): owned change (#1600)");
});

it("retires the link of a fork commit upstream already carries patch-for-patch", () => {
  withFoldFixture((f) => {
    const oldSha = f.git(["rev-parse", "rsi"], f.root);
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
    const oldSha = f.git(["rev-parse", "rsi"], f.root);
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
    f.git(["checkout", "--quiet", "rsi@{1}"], f.root);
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
    assert.strictEqual(f.git(["rev-parse", "origin/rsi"], f.root), tip);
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
    assert.match(report.error ?? "", /^rsi CI never started on candidate [0-9a-f]{7}$/);
    // five minutes of thirty-second polls, then the run stops waiting
    assert.strictEqual(recording.calls.filter(({ command }) => command === "sleep").length, 10);
    assert.strictEqual(recording.calls.some(isLeasePush), false);
    assert.strictEqual(f.git(["rev-parse", "origin/rsi"], f.root), shas.fork);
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
    process.env.GH_REPO = "RSI-Software/rsicode";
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
      assert.notProperty(env, LINEAR_KEY_ENV);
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
