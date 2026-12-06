#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off - This pre-pull-request battery runs before an Effect runtime exists.

// The local pre-pull-request battery, each check as the hyprws pull-request workflows run it so
// local green is never greener than CI; HELP lists the steps. Builds, browser tests, and the
// non-fork product tests run apart.

import * as NodePath from "node:path";

import {
  deriveForkCiFlags,
  forkScanArguments,
  systemForkCiGit,
  type ForkCiFlags,
} from "./lib/fork-ci-flags.ts";
import { runCommand } from "./lib/fork-command.ts";
import { SystemGit } from "./lib/fork-git-reader.ts";

const HELP = `Usage: vp run fork:ci [--body <file>] [--only <step>[,<step>...]] [--sync-candidate]

Runs what the fork's pull-request CI jobs run, in CI's own shape. Before the
first ledger step it fetches upstream main and origin hyprws, as the Fork
ledger step does, so a stale local ref never turns a step red or green; a
failed fetch reds the ledger steps and names the fix.

  delta         vp run fork:delta --check --head <head>, the same form the
                workflow's Fork ledger step runs (scripts/fork-delta.ts)
  stale-delete  vp run fork:stale-delete --base <since> --head <head>: no
                branch commit deletes an upstream line a later one restores
                (scripts/lib/fork-stale-delete.ts); skipped on a sync
                candidate, whose commits are all replayed
  fixup-fold    vp run fork:fixup-fold --base <upstream base> --head <head>:
                every fixup! commit folds into the commit it names, proved
                by a replay from the upstream base in a throwaway worktree
                (scripts/fork-fixup-fold.ts)
  merge-tree    bash scripts/fork-merge-tree.sh <head>: no path conflicts
                against the fetched upstream/main that origin/hyprws merges
                cleanly
  scan          vp run fork:scan with the ledger flags (--no-typecheck
                included): the additive gate (scripts/lib/fork-additive-gate.ts),
                the hook guard (scripts/lib/fork-hook-guard.ts), and the
                authoring findings (scripts/fork-scan-authoring.ts)
  budget        bash scripts/fork-context-budget.sh origin/hyprws <head>, the
                Agent context budget job on the merge CI judges; growth stays
                red here, and only the agent-context-increase label accepts it
                in CI; skipped with --sync-candidate, which fork:sync passes:
                a candidate never runs that job
  body          the Body job on the --body file: vp run fork:upstream-refs,
                then vp run fork:delta --check --squash-body; skipped, and
                named, without --body; --only body needs --body
  knip          vp run knip:check, the Check job's unused-code step
  i18n          vp run i18n:check, the Check job's i18n catalog step
  check         vp check, the exact form the workflow's Check step runs; never
                --fix, which reformats files outside branch scope on this trunk
  typecheck     vp run typecheck, the Check job's typecheck step
  scripts       the whole @t3tools/scripts test suite
  fork-tests    every app and package *.fork.test.ts(x) from the repo root,
                which hands each file to its package's config (browser tests
                excluded)

The ledger flags come from scripts/lib/fork-ci-flags.ts. Every step runs,
one at a time, and the summary names every red one; --only reruns just the
named steps. Never runs the release or sync workflows.

Exit codes: 0 every run step green, 1 a step red, 2 a usage error.
`;

const shortSha = (sha: string): string => sha.slice(0, 7);

/** One fork:ci command: the command, its argv, and the repo root to run it in. */
export type ForkCiStep = (command: string, args: ReadonlyArray<string>, cwd: string) => number;

type Command = readonly [string, ReadonlyArray<string>];

interface StepContext {
  readonly flags: () => ForkCiFlags;
  readonly git: SystemGit;
  /** The pull-request body file `--body` names, or null. */
  readonly body: string | null;
  /** `--sync-candidate`: fork:sync's tip, which no pull-request workflow judges. */
  readonly syncCandidate: boolean;
}

/** One named step: its commands in order, or null when it does not apply to this head. */
interface StepDefinition {
  readonly name: string;
  readonly commands: (context: StepContext) => ReadonlyArray<Command> | null;
}

// Cheap ledger steps first. Every step runs alone: the heavy ones peak at 3 to 8 GiB each,
// and the sandbox job pod has 8 GiB and two cores.
const STEPS: ReadonlyArray<StepDefinition> = [
  {
    name: "delta",
    commands: ({ flags }) => [["vp", ["run", "fork:delta", "--check", "--head", flags().head]]],
  },
  {
    // A sync candidate's range is the whole replayed stack, which predates the
    // check; a branch run judges only its own commits.
    name: "stale-delete",
    commands: ({ flags }) =>
      flags().rebased
        ? null
        : [["vp", ["run", "fork:stale-delete", "--base", flags().since, "--head", flags().head]]],
  },
  {
    // The sync folds each fixup! into the commit it names during its rebase, so
    // a fixup that only applies at the branch tip would land green here and
    // then block the next sync (RSI-Software/t3code-hyprws#1554); the replay
    // proves the folds from the same upstream base the sync rebase starts from.
    name: "fixup-fold",
    commands: ({ flags }) => [
      ["vp", ["run", "fork:fixup-fold", "--base", flags().base, "--head", flags().head]],
    ],
  },
  {
    name: "merge-tree",
    commands: ({ flags }) => [["bash", ["scripts/fork-merge-tree.sh", flags().head]]],
  },
  {
    name: "scan",
    commands: ({ flags }) => [["vp", ["run", "fork:scan", ...forkScanArguments(flags())]]],
  },
  {
    // CI compares against the pull request's base; locally that is the trunk, fetched by flags().
    // A sync candidate never runs the budget workflow and may carry upstream's own growth.
    name: "budget",
    commands: ({ flags, syncCandidate }) =>
      syncCandidate
        ? null
        : [["bash", ["scripts/fork-context-budget.sh", "origin/hyprws", flags().head]]],
  },
  {
    name: "body",
    commands: ({ body }) =>
      body === null
        ? null
        : [
            ["vp", ["run", "fork:upstream-refs", body]],
            ["vp", ["run", "fork:delta", "--check", "--squash-body", body]],
          ],
  },
  { name: "knip", commands: () => [["vp", ["run", "knip:check"]]] },
  { name: "i18n", commands: () => [["vp", ["run", "i18n:check"]]] },
  { name: "check", commands: () => [["vp", ["check"]]] },
  { name: "typecheck", commands: () => [["vp", ["run", "typecheck"]]] },
  {
    name: "scripts",
    commands: () => [["vp", ["run", "--filter", "@t3tools/scripts", "test"]]],
  },
  {
    // The fork's own contracts against upstream drift (a sync candidate's usual red), about 90 s;
    // desktop's tests need Electron installed first, as CI's test jobs do.
    name: "fork-tests",
    commands: ({ git }) => {
      const files = git
        .run([
          "ls-files",
          "--full-name",
          "--",
          ...["apps", "packages"].flatMap((dir) =>
            ["ts", "tsx"].map((ext) => `:(top,glob)${dir}/**/*.fork.test.${ext}`),
          ),
        ])
        .split("\n")
        .filter((path) => path.length > 0);
      // An empty file list would run every test.
      return files.length === 0
        ? null
        : [
            ["vp", ["run", "--filter", "@t3tools/desktop", "ensure:electron"]],
            ["vp", ["test", "run", ...files]],
          ];
    },
  },
];

// The Fork ledger step's fetch: a stale upstream/main lists upstream commits as fork commits.
const FETCHES: ReadonlyArray<Command> = [
  ["git", ["fetch", "--no-tags", "upstream", "main"]],
  ["git", ["fetch", "--no-tags", "origin", "hyprws"]],
];

const STEP_NAMES: ReadonlyArray<string> = STEPS.map((step) => step.name);

interface Options {
  readonly steps: ReadonlyArray<StepDefinition>;
  readonly body: string | null;
  readonly syncCandidate: boolean;
}

/** The `--only` steps in battery order, the `--body` file, and `--sync-candidate`; a string when the argv is invalid. */
const parseArgs = (argv: ReadonlyArray<string>): Options | string => {
  let steps = STEPS;
  let body: string | null = null;
  let syncCandidate = false;
  const seen = new Set<string>();
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]!;
    if (seen.has(flag)) return `${flag} given twice`;
    seen.add(flag);
    if (flag === "--sync-candidate") {
      syncCandidate = true;
      continue;
    }
    const value = argv[(index += 1)];
    if (value === undefined) return "unexpected argument";
    if (flag === "--body") {
      body = value;
    } else if (flag === "--only") {
      const names = value.split(",").filter((name) => name.length > 0);
      const unknown = names.filter((name) => !STEP_NAMES.includes(name));
      if (names.length === 0 || unknown.length > 0)
        return `unknown step ${unknown.join(", ") || "''"}; steps: ${STEP_NAMES.join(", ")}`;
      steps = STEPS.filter((step) => names.includes(step.name));
    } else {
      return "unexpected argument";
    }
  }
  if (body === null && steps !== STEPS && steps.some((step) => step.name === "body"))
    return "--only body needs --body <file>";
  return { steps, body, syncCandidate };
};

const systemStep: ForkCiStep = (command, args, cwd) =>
  runCommand(command, args, { cwd, stream: true }).status;

export const run = (
  argv: ReadonlyArray<string>,
  cwd = process.cwd(),
  step: ForkCiStep = systemStep,
): number => {
  if (argv.some((argument) => argument === "-h" || argument === "--help")) {
    process.stdout.write(HELP);
    return 0;
  }
  const options = parseArgs(argv);
  if (typeof options === "string") {
    process.stderr.write(`fork:ci: ${options}\n`);
    return 2;
  }
  const body = options.body === null ? null : NodePath.resolve(cwd, options.body);

  const git = new SystemGit(cwd);
  const root = git.run(["rev-parse", "--show-toplevel"]).trim();
  const head = git.run(["rev-parse", "HEAD"]).trim();
  // Fetched and derived once, and only when a selected step needs it, so `--only typecheck`
  // runs offline and without the upstream remote.
  // A failure is kept, so each ledger step reports it red without refetching.
  let derived: ForkCiFlags | Error | undefined;
  const flags = (): ForkCiFlags => {
    if (derived instanceof Error) throw derived;
    if (derived === undefined) {
      const failed = FETCHES.find(([command, args]) => step(command, args, root) !== 0);
      if (failed !== undefined) {
        derived = new Error(
          `${failed[0]} ${failed[1].join(" ")} failed; the ledger steps read fresh refs, as CI's Fork ledger step does\n` +
            "check the network, or add the remote: git remote add upstream https://github.com/pingdotgg/t3code.git",
        );
        throw derived;
      }
      try {
        derived = deriveForkCiFlags(systemForkCiGit(git), head);
      } catch (error) {
        derived = error instanceof Error ? error : new Error(String(error));
        throw derived;
      }
      process.stdout.write(
        `fork:ci: head ${shortSha(derived.head)}, base ${shortSha(derived.base)}, since ${shortSha(derived.since)}, target ${shortSha(derived.target)}${
          derived.replayOf === null ? "" : `, replay-of ${derived.replayOf}`
        }\n`,
      );
    }
    return derived;
  };

  const green: Array<string> = [];
  const red: Array<string> = [];
  for (const definition of options.steps) {
    let commands;
    try {
      commands = definition.commands({ flags, git, body, syncCandidate: options.syncCandidate });
    } catch (error) {
      process.stderr.write(
        `fork:ci: ${definition.name}: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      red.push(definition.name);
      continue;
    }
    if (commands === null) {
      if (definition.name === "body")
        process.stdout.write("fork:ci: body skipped; pass --body <file> to check it\n");
      continue;
    }
    process.stdout.write(`fork:ci: ${definition.name}\n`);
    const passed = commands.every(([command, args]) => step(command, args, root) === 0);
    (passed ? green : red).push(definition.name);
    if (!passed) process.stderr.write(`fork:ci: ${definition.name} failed\n`);
  }

  if (red.length > 0) {
    process.stderr.write(
      `fork:ci: red on ${shortSha(head)}: ${red.join(", ")}${green.length === 0 ? "" : `; green: ${green.join(", ")}`}\n` +
        `fix them, then rerun the red ones: vp run fork:ci${red.includes("body") ? ` --body ${options.body}` : ""} --only ${red.join(",")}\n`,
    );
    return 1;
  }
  process.stdout.write(`fork:ci: ok on ${shortSha(head)}: ${green.join(", ")}\n`);
  return 0;
};

if (import.meta.main) process.exitCode = run(process.argv.slice(2));
