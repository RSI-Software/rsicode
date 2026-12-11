#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import -- Git runs this as the sync rebase's sequence editor.

// The one fork rebase driver (sync, fold, fixup-fold proof) and its sequence editor. Autosquash
// matches `fixup!` by prefix, so it misses the `fixup! <owner subject> (#N)` a squash landing
// writes; this editor moves each resolved fixup under its owner and amends in its `Squashes:`
// section, keeping every other todo decision git made.

import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";

import type { CommandResult } from "./fork-command.ts";

/** The environment variable carrying `[fixup sha, owner sha]` pairs, oldest fixup first, as JSON. */
const FIXUP_OWNERS_ENV = "FORK_SYNC_FIXUP_OWNERS";

/** The environment variable carrying the owner shas with a folded message file, as JSON. */
const FOLD_MESSAGES_ENV = "FORK_SYNC_FOLD_MESSAGES";

/** Where an owner's folded message lives, under the rebasing worktree's git dir. */
export const foldMessagePath = (owner: string): string => `fork-sync-folds/${owner}.msg`;

/**
 * The amend an owner with a folded message takes. It names the message by git
 * path, not by absolute path, so a todo saved in a partial marker resumes in
 * any checkout that wrote the same message files.
 */
const foldAmend = (owner: string): string =>
  `exec git commit --amend --no-verify -F "$(git rev-parse --git-path ${foldMessagePath(owner)})"`;

/** One fold amend line, as a saved todo must spell it. */
export const FOLD_AMEND_LINE =
  /^exec git commit --amend --no-verify -F "\$\(git rev-parse --git-path fork-sync-folds\/[0-9a-f]{40}\.msg\)"$/;

const TODO_LINE = /^(?:pick|p|fixup|f|squash|s) ([0-9a-f]{4,40})(.*)$/;

/**
 * Move each fixup line under its owner as `fixup`, in pair order, even where git already moved it,
 * so the fold never depends on autosquash. A fixup with no owner in the todo stays put. An owner
 * with a folded message file gets one `exec` after its last fixup that amends in that message.
 */
export const placeFixups = (
  todo: string,
  pairs: ReadonlyArray<readonly [fixup: string, owner: string]>,
  folds: ReadonlySet<string> = new Set(),
): string => {
  const lines = todo.split("\n");
  const shaOf = (line: string): string | undefined => TODO_LINE.exec(line)?.[1];
  const lineOf = (sha: string): number =>
    lines.findIndex((line) => {
      const abbreviated = shaOf(line);
      return abbreviated !== undefined && sha.startsWith(abbreviated);
    });
  const moved = pairs.flatMap(([fixup, owner]) => {
    const at = lineOf(fixup);
    if (at < 0 || lineOf(owner) < 0) return [];
    const [, sha = "", rest = ""] = TODO_LINE.exec(lines[at] ?? "") ?? [];
    return [{ owner, at, line: `fixup ${sha}${rest}` }];
  });
  const amendAfter = (owner: string): string | undefined =>
    folds.has(owner) ? foldAmend(owner) : undefined;
  const placed = lines.filter((_, index) => !moved.some((entry) => entry.at === index));
  return placed
    .flatMap((line) => {
      const sha = shaOf(line);
      const fixups = sha === undefined ? [] : moved.filter((entry) => entry.owner.startsWith(sha));
      return [
        line,
        ...fixups.flatMap((entry, index) => {
          const last = index === fixups.length - 1 || fixups[index + 1]?.owner !== entry.owner;
          const amend = last ? amendAfter(entry.owner) : undefined;
          return amend === undefined ? [entry.line] : [entry.line, amend];
        }),
      ];
    })
    .join("\n");
};

export const shellQuote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

/** `GIT_SEQUENCE_EDITOR` running this module on the todo git hands it. */
const sequenceEditor = (): string =>
  `${shellQuote(process.execPath)} ${shellQuote(NodeURL.fileURLToPath(import.meta.url))}`;

/**
 * `core.commentChar=;`: fork lines open with `#1592`, which `#` would strip. `maintenance.auto=false`:
 * an auto `rerere gc` holds MERGE_RR.lock and kills the rebase at the next stop. Rerere only for
 * the sync's own cache, never a fold or a proof.
 */
export const rebaseConfig = (rerere: boolean): ReadonlyArray<string> => [
  "-c",
  "core.commentChar=;",
  "-c",
  "diff.algorithm=histogram",
  "-c",
  `rerere.enabled=${rerere}`,
  "-c",
  "maintenance.auto=false",
];

/** A rebase is mid-way while `rebase-merge` exists under the checkout's git dir. */
export const rebaseInProgress = (git: (args: ReadonlyArray<string>) => CommandResult): boolean => {
  const path = git(["rev-parse", "--path-format=absolute", "--git-path", "rebase-merge"]);
  if (path.status !== 0) throw new Error(`git rev-parse --git-path failed: ${path.stderr.trim()}`);
  return NodeFS.existsSync(path.stdout.trim());
};

export interface RebaseDrive {
  /** Runs git in the rebasing checkout; `env` replaces the process environment. */
  readonly git: (args: ReadonlyArray<string>, env?: NodeJS.ProcessEnv) => CommandResult;
  readonly config: ReadonlyArray<string>;
  /** `git rebase` arguments, `-i` included; omitted enters the stop already in progress. */
  readonly start?: ReadonlyArray<string>;
  /** Fixup placement on git's own todo, or a todo file that replaces it. */
  readonly todo:
    | {
        readonly owners: ReadonlyArray<readonly [fixup: string, owner: string]>;
        readonly folds?: ReadonlyArray<string>;
      }
    | { readonly file: string };
  readonly env?: NodeJS.ProcessEnv;
  readonly maxStops?: number;
  /** Resolves the current stop; `stop` leaves the rebase stopped for a human. */
  readonly onStop: (result: CommandResult) => "continue" | "stop";
}

export type RebaseDriveOutcome =
  | { readonly status: "applied" }
  | { readonly status: "stopped" | "failed"; readonly result: CommandResult };

/** Runs one interactive rebase to its end, or to the first stop `onStop` keeps; `failed` is no stop at all. */
export const driveRebase = (drive: RebaseDrive): RebaseDriveOutcome => {
  const env = {
    ...process.env,
    ...drive.env,
    GIT_EDITOR: "true",
    ...("file" in drive.todo
      ? { GIT_SEQUENCE_EDITOR: `cp ${shellQuote(drive.todo.file)}` }
      : {
          GIT_SEQUENCE_EDITOR: sequenceEditor(),
          [FIXUP_OWNERS_ENV]: JSON.stringify(drive.todo.owners),
          [FOLD_MESSAGES_ENV]: JSON.stringify(drive.todo.folds ?? []),
        }),
  };
  let result: CommandResult =
    drive.start === undefined
      ? { status: 1, stdout: "", stderr: "" }
      : drive.git([...drive.config, "rebase", ...drive.start], env);
  let stops = 0;
  while (result.status !== 0) {
    if (!rebaseInProgress(drive.git)) return { status: "failed", result };
    stops += 1;
    if (stops > (drive.maxStops ?? Number.POSITIVE_INFINITY))
      throw new Error(`the rebase stopped more times than it had commits to replay (${stops})`);
    if (drive.onStop(result) === "stop") return { status: "stopped", result };
    result = drive.git([...drive.config, "rebase", "--continue"], env);
  }
  return { status: "applied" };
};

const run = (args: ReadonlyArray<string>): number => {
  const [path] = args;
  if (path === undefined) {
    process.stderr.write("usage: fork-sync-todo <todo file>\n");
    return 2;
  }
  const pairs = JSON.parse(process.env[FIXUP_OWNERS_ENV] ?? "[]") as Array<[string, string]>;
  const folds = new Set(JSON.parse(process.env[FOLD_MESSAGES_ENV] ?? "[]") as Array<string>);
  NodeFS.writeFileSync(path, placeFixups(NodeFS.readFileSync(path, "utf8"), pairs, folds));
  return 0;
};

if (import.meta.main) process.exitCode = run(process.argv.slice(2));
