// @effect-diagnostics nodeBuiltinImport:off - Fork:ci wiring is Git plumbing; fixtures need real repositories.

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, it, vi } from "@effect/vitest";

import { run, type ForkCiStep } from "./fork-ci.ts";

const forkDeltaScript = NodePath.join(import.meta.dirname, "fork-delta.ts");
const mergeTreeScript = NodePath.join(import.meta.dirname, "fork-merge-tree.sh");
const budgetScript = NodePath.join(import.meta.dirname, "fork-context-budget.sh");
// The Fork ledger step's fetch, before the first ledger step derives its flags.
const upstreamFetch = ["git", "fetch", "--no-tags", "upstream", "main"];
const fetches = [upstreamFetch, ["git", "fetch", "--no-tags", "origin", "hyprws"]];

const git = (root: string, args: ReadonlyArray<string>): string =>
  NodeChildProcess.execFileSync(
    "git",
    ["-c", "user.name=Fork CI Test", "-c", "user.email=fork-ci@example.com", ...args],
    {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: NodePath.join(root, ".isolated-global-gitconfig"),
        GIT_CONFIG_NOSYSTEM: "1",
      },
    },
  ).trim();

/** A base pinned as upstream/main with one untagged commit above it. */
const untaggedFixture = (): { root: string; head: string; base: string } => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fork-ci-test-"));
  git(root, ["init", "--quiet", "--initial-branch", "main"]);
  NodeFS.writeFileSync(NodePath.join(root, "base.txt"), "base\n");
  git(root, ["add", "."]);
  git(root, ["commit", "--quiet", "-m", "upstream base"]);
  git(root, ["update-ref", "refs/remotes/upstream/main", "main"]);
  const base = git(root, ["rev-parse", "main"]);
  NodeFS.writeFileSync(NodePath.join(root, "fork.txt"), "fork\n");
  git(root, ["add", "."]);
  git(root, ["commit", "--quiet", "-m", "untagged fork commit"]);
  return { root, head: git(root, ["rev-parse", "HEAD"]), base };
};

it("fails an untagged tip through the delta check and still runs the rest", () => {
  const { root, head } = untaggedFixture();
  try {
    const calls: Array<ReadonlyArray<string>> = [];
    const step: ForkCiStep = (command, args, cwd) => {
      calls.push([command, ...args]);
      if (args[1] === "fork:delta") {
        // The real trailer check, not a canned failure: the fixture tip
        // carries no Fork-Domain or Fork-Tier.
        const result = NodeChildProcess.spawnSync(
          process.execPath,
          [forkDeltaScript, ...args.slice(2)],
          { cwd, encoding: "utf8" },
        );
        assert.notStrictEqual(result.status, 0);
        return result.status ?? 1;
      }
      return 0;
    };
    assert.strictEqual(run([], root, step), 1);
    // The CI form from the workflow's Fork ledger step, then the rest of the battery.
    assert.deepStrictEqual(calls.slice(0, 3), [
      ...fetches,
      ["vp", "run", "fork:delta", "--check", "--head", head],
    ]);
    assert.deepStrictEqual(calls.at(-1), ["vp", "run", "--filter", "@t3tools/scripts", "test"]);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("runs delta, stale-delete, fixup fold, merge-tree, scan, budget, body, knip, i18n, check, typecheck, suite, and fork tests in order when every step passes", () => {
  const { root, head, base } = untaggedFixture();
  try {
    // Only app and package fork unit tests run; browser tests and vendored copies stay out.
    for (const path of [
      "apps/server/src/watch.fork.test.ts",
      "apps/web/src/save.fork.browser.test.tsx",
      ".repos/vendor/src/copy.fork.test.ts",
    ]) {
      NodeFS.mkdirSync(NodePath.dirname(NodePath.join(root, path)), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(root, path), "");
    }
    git(root, ["add", "."]);
    const calls: Array<ReadonlyArray<string>> = [];
    const step: ForkCiStep = (command, args) => {
      calls.push([command, ...args]);
      return 0;
    };
    assert.strictEqual(run(["--body", "body.md"], root, step), 0);
    const body = NodePath.join(root, "body.md");
    // No origin/hyprws ref in the fixture: since falls back to head^ and
    // replay-of is absent, exactly as deriveForkCiFlags defines.
    assert.deepStrictEqual(calls, [
      ...fetches,
      ["vp", "run", "fork:delta", "--check", "--head", head],
      ["vp", "run", "fork:stale-delete", "--base", `${head}^`, "--head", head],
      ["vp", "run", "fork:fixup-fold", "--base", base, "--head", head],
      ["bash", "scripts/fork-merge-tree.sh", head],
      [
        "vp",
        "run",
        "fork:scan",
        "--head",
        head,
        "--target",
        base,
        "--since",
        `${head}^`,
        "--no-typecheck",
      ],
      ["bash", "scripts/fork-context-budget.sh", "origin/hyprws", head],
      ["vp", "run", "fork:upstream-refs", body],
      ["vp", "run", "fork:delta", "--check", "--squash-body", body],
      ["vp", "run", "knip:check"],
      ["vp", "run", "i18n:check"],
      ["vp", "check"],
      ["vp", "run", "typecheck"],
      ["vp", "run", "--filter", "@t3tools/scripts", "test"],
      ["vp", "run", "--filter", "@t3tools/desktop", "ensure:electron"],
      ["vp", "test", "run", "apps/server/src/watch.fork.test.ts"],
    ]);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("names every red step and the --only rerun, reformatting nothing", () => {
  // Red steps stop nothing: every other step still runs. The exact check argv
  // proves the Scope close condition: no --fix, so no file is reformatted.
  const { root, head } = untaggedFixture();
  try {
    const calls: Array<ReadonlyArray<string>> = [];
    const step: ForkCiStep = (command, args) => {
      calls.push([command, ...args]);
      return args[0] === "check" || args[1] === "typecheck" ? 1 : 0;
    };
    const stderr: Array<string> = [];
    using _stderr = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      stderr.push(String(chunk));
      return true;
    });
    assert.strictEqual(run([], root, step), 1);
    const summary = stderr.join("");
    assert.include(
      summary,
      `fork:ci: red on ${head.slice(0, 7)}: check, typecheck; green: delta, stale-delete, fixup-fold, merge-tree, scan, budget, knip, i18n, scripts\n`,
    );
    assert.include(summary, "vp run fork:ci --only check,typecheck\n");
    // Without --body the body step is skipped; budget still runs.
    const [delta, staleDelete, fixupFold, mergeTree, scan, , knip, i18n, check, typecheck, suite] =
      calls.slice(fetches.length);
    assert.strictEqual(calls.length, fetches.length + 11);
    assert.deepStrictEqual(delta?.slice(0, 2), ["vp", "run"]);
    assert.deepStrictEqual(staleDelete?.slice(0, 2), ["vp", "run"]);
    assert.deepStrictEqual(fixupFold?.slice(0, 2), ["vp", "run"]);
    assert.deepStrictEqual(mergeTree?.[0], "bash");
    assert.deepStrictEqual(scan?.slice(0, 2), ["vp", "run"]);
    assert.deepStrictEqual(knip, ["vp", "run", "knip:check"]);
    assert.deepStrictEqual(i18n, ["vp", "run", "i18n:check"]);
    assert.deepStrictEqual(check, ["vp", "check"]);
    assert.deepStrictEqual(typecheck, ["vp", "run", "typecheck"]);
    assert.deepStrictEqual(suite, ["vp", "run", "--filter", "@t3tools/scripts", "test"]);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("skips stale-delete on a sync candidate, and budget with --sync-candidate, and scans from its base", () => {
  const { root, head: oldTip, base: oldBase } = untaggedFixture();
  try {
    git(root, ["update-ref", "refs/remotes/origin/hyprws", oldTip]);
    git(root, ["checkout", "--quiet", "--detach", oldBase]);
    NodeFS.writeFileSync(NodePath.join(root, "base.txt"), "base v2\n");
    git(root, ["commit", "--quiet", "--all", "-m", "upstream release"]);
    git(root, ["update-ref", "refs/remotes/upstream/main", "HEAD"]);
    const base = git(root, ["rev-parse", "HEAD"]);
    git(root, ["cherry-pick", oldTip]);
    const head = git(root, ["rev-parse", "HEAD"]);
    const calls: Array<ReadonlyArray<string>> = [];
    const step: ForkCiStep = (command, args) => {
      calls.push([command, ...args]);
      return 0;
    };
    assert.strictEqual(run(["--sync-candidate"], root, step), 0);
    // No budget either: upstream's own growth would block the sync.
    assert.deepStrictEqual(calls[6], ["vp", "run", "knip:check"]);
    assert.deepStrictEqual(calls.slice(0, 6), [
      ...fetches,
      ["vp", "run", "fork:delta", "--check", "--head", head],
      ["vp", "run", "fork:fixup-fold", "--base", base, "--head", head],
      ["bash", "scripts/fork-merge-tree.sh", head],
      [
        "vp",
        "run",
        "fork:scan",
        "--head",
        head,
        "--target",
        base,
        "--since",
        base,
        "--replay-of",
        "origin/hyprws",
        "--no-typecheck",
        "--mirror-pins",
      ],
    ]);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("refuses a head-only merge-tree conflict", () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fork-ci-test-"));
  const commit = (files: Record<string, string>, message: string): string => {
    for (const [name, text] of Object.entries(files)) {
      NodeFS.writeFileSync(NodePath.join(root, name), text);
    }
    git(root, ["add", "."]);
    git(root, ["commit", "--quiet", "-m", message]);
    return git(root, ["rev-parse", "HEAD"]);
  };
  try {
    git(root, ["init", "--quiet", "--initial-branch", "main"]);
    const base = commit({ "a.txt": "a\n", "b.txt": "b\n" }, "base");
    git(root, [
      "update-ref",
      "refs/remotes/upstream/main",
      commit({ "a.txt": "a up\n", "b.txt": "b up\n" }, "upstream"),
    ]);
    git(root, ["checkout", "--quiet", "--detach", base]);
    // The trunk already conflicts on b.txt: carried, so never the head's fault.
    const trunk = commit({ "b.txt": "b fork\n" }, "trunk");
    git(root, ["update-ref", "refs/remotes/origin/hyprws", trunk]);
    const runWith = (head: string): { code: number; calls: Array<string> } => {
      git(root, ["checkout", "--quiet", "--detach", head]);
      const calls: Array<string> = [];
      const step: ForkCiStep = (command, args, cwd) => {
        const mergeTree = args[0] === "scripts/fork-merge-tree.sh";
        calls.push(mergeTree ? "merge-tree" : (args[1] ?? command));
        if (!mergeTree) return 0;
        return (
          NodeChildProcess.spawnSync("bash", [mergeTreeScript, ...args.slice(1)], { cwd }).status ??
          1
        );
      };
      return { code: run([], root, step), calls };
    };

    git(root, ["checkout", "--quiet", "--detach", trunk]);
    const clean = runWith(commit({ "c.txt": "c\n" }, "fork addition"));
    assert.strictEqual(clean.code, 0);
    assert.include(clean.calls, "fork:scan");

    git(root, ["checkout", "--quiet", "--detach", trunk]);
    const refused = runWith(commit({ "a.txt": "a fork\n" }, "fork edit on an upstream line"));
    assert.strictEqual(refused.code, 1);
    assert.include(refused.calls, "fork:scan");
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("judges agent context growth on the trunk's merge with the head, as CI does", () => {
  const { root } = untaggedFixture();
  const file = "apps/server/src/provider/agentContextBudget.json";
  // One key per line, as the real file has, so a cut and a growth merge cleanly.
  const budgetJson = (claude: number, codex: number): string =>
    `{\n  "claude": ${claude},\n  "x": 0,\n  "codex": ${codex}\n}\n`;
  const commit = (json: string, path = file): string => {
    NodeFS.writeFileSync(NodePath.join(root, path), json);
    git(root, ["commit", "--quiet", "--all", "-m", json]);
    return git(root, ["rev-parse", "HEAD"]);
  };
  const budget = (head: string, allow = ""): number | null =>
    NodeChildProcess.spawnSync("bash", [budgetScript, "trunk", head], {
      cwd: root,
      env: { ...process.env, ALLOW_INCREASE: allow },
    }).status;
  try {
    NodeFS.mkdirSync(NodePath.join(root, NodePath.dirname(file)), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(root, file), budgetJson(100, 50));
    git(root, ["add", "."]);
    git(root, ["commit", "--quiet", "-m", "budget"]);
    git(root, ["branch", "trunk"]);
    // The index matches trunk here, so a missing head that read it would pass.
    assert.strictEqual(budget("missing"), 1);
    const grown = commit(budgetJson(90, 51));
    assert.strictEqual(budget(grown), 1);
    assert.strictEqual(budget(grown, "true"), 0);
    // A trunk cut the head never saw stays green: the merge keeps the cut.
    git(root, ["checkout", "--quiet", "trunk"]);
    commit(budgetJson(80, 50));
    git(root, ["checkout", "--quiet", "-b", "topic", "trunk~1"]);
    assert.strictEqual(budget(commit(budgetJson(100, 49))), 0);
    // A conflict anywhere is red, even when the budget merges clean.
    git(root, ["checkout", "--quiet", "trunk"]);
    commit("trunk\n", "base.txt");
    git(root, ["checkout", "--quiet", "topic"]);
    assert.strictEqual(budget(commit("topic\n", "base.txt")), 1);
    assert.strictEqual(
      NodeChildProcess.spawnSync("bash", [budgetScript, "missing", "HEAD"], { cwd: root }).status,
      1,
    );
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("--only reruns just the named steps, in battery order", () => {
  const { root, head } = untaggedFixture();
  try {
    const calls: Array<ReadonlyArray<string>> = [];
    const step: ForkCiStep = (command, args) => {
      calls.push([command, ...args]);
      return 0;
    };
    assert.strictEqual(run(["--only", "typecheck,delta"], root, step), 0);
    assert.deepStrictEqual(calls, [
      ...fetches,
      ["vp", "run", "fork:delta", "--check", "--head", head],
      ["vp", "run", "typecheck"],
    ]);
    calls.length = 0;
    assert.strictEqual(run(["--only", "typecheck,lint"], root, step), 2);
    assert.strictEqual(run(["--only"], root, step), 2);
    // A body rerun without the file would skip the check and go green.
    assert.strictEqual(run(["--only", "body,check"], root, step), 2);
    assert.strictEqual(run(["--only", "body", "--only", "check"], root, step), 2);
    assert.deepStrictEqual(calls, []);
    // Offline or without the upstream remote, the ledger steps go red on the stale refs
    // instead of judging them, fetching once, and the rest still run.
    const offline: ForkCiStep = (command, args, cwd) =>
      step(command, args, cwd) === 0 && command === "git" ? 1 : 0;
    assert.strictEqual(run(["--only", "delta,fixup-fold,typecheck"], root, offline), 1);
    assert.deepStrictEqual(calls, [upstreamFetch, ["vp", "run", "typecheck"]]);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});
