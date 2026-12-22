// oxlint-disable effecttsgo/node-builtin-import -- The tool is a shell script over a real repository.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";

import { runCommand } from "./lib/fork-command.ts";
import { realRunner } from "./lib/fork-sync-git.ts";
import { writeMarker } from "./lib/fork-sync-resolution.ts";
import { reportPath, syncRefs } from "./fork-sync.ts";

const TOOL = NodePath.join(import.meta.dirname, "fork-sync-job.sh");

it.each([null, "x1-a"])("hands off only the marker of this run (trial: %s)", (trial) => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fork-sync-job-"));
  try {
    const git = (...args: ReadonlyArray<string>): string => {
      const ran = runCommand("git", args, { cwd: root });
      assert.strictEqual(ran.status, 0, ran.stderr);
      return ran.stdout.trim();
    };
    const commit = (subject: string): string => {
      git("commit", "--quiet", "--allow-empty", "-m", subject);
      return git("rev-parse", "HEAD");
    };
    git("init", "--quiet");
    git("config", "user.name", "fork");
    git("config", "user.email", "fork@example.invalid");
    const lease = commit("trunk");
    git("checkout", "--quiet", "--orphan", "upstream");
    const upstream = commit("release");
    git("tag", "-a", "-m", "v1.0.0", "v1.0.0");
    const tip = commit("fork commit on the release");
    git("checkout", "--quiet", "--detach", lease);

    const refs = syncRefs(trial);
    const mark = (at: string) =>
      writeMarker(realRunner, root, refs, { tip: at, tag: "v1.0.0", lease, todo: null }).commit;
    const report = (marker: string | null) => {
      const path = reportPath(root, "v1.0.0", trial);
      NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
      NodeFS.writeFileSync(path, JSON.stringify({ marker: marker && { commit: marker } }));
    };
    const handOff = () =>
      runCommand(
        TOOL,
        ["hand-off", ...(trial === null ? [] : ["--trial", trial]), `Kept "both" sides.`],
        { cwd: root },
      );

    assert.include(handOff().stderr, "no marker");
    const marker = mark(tip);
    report(null);
    assert.include(handOff().stderr, "older than this run");
    assert.strictEqual(git("rev-parse", "HEAD"), lease);

    report(marker);
    const handed = handOff();
    assert.strictEqual(handed.status, 0, handed.stderr);
    assert.deepStrictEqual(JSON.parse(handed.stdout), {
      ...(trial === null ? { type: "branch" } : {}),
      outcome: "committed",
      summary: `Kept "both" sides.`,
      prerequisites: [upstream],
    });
    assert.strictEqual(git("rev-parse", "HEAD"), marker);

    // A rerun cut before its report: the kept worktree's tip proves the marker instead.
    const kept = NodePath.join(root, refs.dir, "worktree");
    git("worktree", "add", "--quiet", "--detach", kept, tip);
    report(null);
    assert.strictEqual(handOff().status, 0);

    // Tip work after the marker is not in it, even while the last report still names it.
    report(marker);
    git("-C", kept, "commit", "--quiet", "--allow-empty", "-m", "tip work");
    assert.include(handOff().stderr, "older than this run");
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});
