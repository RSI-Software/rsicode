// oxlint-disable effecttsgo/node-builtin-import -- synchronous prompt and visibility helpers run outside Effect.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { FORK_APP_NAME, FORK_MACHINE_NAME } from "@t3tools/shared/forkIdentity";

// Fork-owned lines after upstream's link_issue line (RSI-Software/rsicode#1433),
// interpolated through the marked `github-issues/runtime-instructions` hook.
// A child cannot tell it is one, so issue tools hide from it instead of a rule here.

// Keeps a thread's link list short without dropping work still open.
const LINK_PRUNING =
  "Past 10 linked PRs and issues, or before linking another, unlink merged or closed PRs and done or canceled issues this thread no longer needs; read issue states in one batch. Never unlink an open PR or issue.";

// Mirrors `resolveGitHubReferenceHref` in apps/web/src/components/chat/githubReferences.fork.ts.
const GITHUB_REFERENCES =
  "Chat links a bare #N only to this thread's linked PR or issue with that number, even right after you name another repository; any other bare #N stays plain text. So write every other PR or issue as repo#12 (or owner/repo#12 under another owner), this project's included, repeats included, never #12 or repo #12. Call list items item 3, never #3.";

export const THREAD_ISSUE_LINKING_INSTRUCTION_FORK = `${LINK_PRUNING}\n${GITHUB_REFERENCES}`;

/** Thread ↔ artifact links (fork domain `thread-artifacts`), on the line after the issue one. */
export const THREAD_ARTIFACT_LINKING_INSTRUCTION_FORK =
  "When the t3-code MCP server exposes link_artifact and you write a document the user should keep seeing, such as an HTML visualization or report, a plan, a tracker, or notes, call link_artifact once after creating it. Write HTML as a standalone page with its own CSS and a prefers-color-scheme dark mode, so it works in any browser. Later edits show automatically, so do not relink it or paste its contents into chat.";

/** An agent's `@owner` notifies the user while it works on (fork domain `colleague-collab`). */
export const USER_ATTENTION_INSTRUCTION_FORK = `<user_attention>
Work on your own as far as you can. When something needs the user but does not stop you, give it its own line that starts with @owner: that notifies them, and plain text does not. It fits a step only they can do, a serious problem you found, even one outside your task, or a choice you made that they may want to undo. Example: "@owner The deploy waits for you to approve it in the console." If they should know before your turn ends, write it with send_to_user, then keep working. Ask with a question tool only when you cannot go on without the answer. Never write @owner for progress, finished routine work, or an answer they are waiting for.
</user_attention>`;

// RSI-1858: every other name an agent sees says T3 Code, so the one identity answer names the fork.
export const RUNTIME_APP_NAME_FORK = `${FORK_APP_NAME} (\`${FORK_MACHINE_NAME}\`), RSI's fork of T3 Code,`;
const UPSTREAM_RUNTIME_APP = "you are running in T3 Code through";

const PULL_REQUEST_WATCH_SWAPS_FORK: ReadonlyArray<readonly [upstream: string, fork: string]> = [
  [
    "Call watch_pull_request when asked to monitor or babysit, or when work you were asked to do, such as a merge, still waits on checks or reviews, even after an earlier unwatch.",
    "When asked to monitor or babysit, or when work you were asked to do, such as a merge, still waits on checks or reviews, run `rsi pr watch <PR>` in the background, then act on its verdict.",
  ],
  [
    " Links and watches persist across pushes.",
    " Links persist across pushes; after a push, watch again.",
  ],
  [" Before handback, call unwatch_pull_request on any PR you watch.", ""],
];

/** Mirrors `cli/src/pr/watcher.ts` and `@rsi/cli-kit/env` `dirs()`: relative `XDG_CONFIG_HOME` falls back to `$HOME/.config`; `t3` opts into T3's watcher; default is `rsi`. */
export function prWatcherPathFork(env: NodeJS.ProcessEnv = process.env): string {
  const xdg = env.XDG_CONFIG_HOME?.trim();
  const home = env.HOME?.trim();
  const configHome =
    xdg && NodePath.isAbsolute(xdg)
      ? xdg
      : NodePath.join(home && NodePath.isAbsolute(home) ? home : NodeOS.homedir(), ".config");
  return NodePath.join(configHome, "rsi", "pr-watcher");
}

export function rsiWatchesPullRequestsFork(env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    return NodeFS.readFileSync(prWatcherPathFork(env), "utf8").trim() !== "t3";
  } catch {
    return true;
  }
}

/** Swaps upstream's T3 PR watch lines for `rsi pr watch` while the machine's watcher is `rsi`. */
export function forkPullRequestWatch(text: string, env: NodeJS.ProcessEnv = process.env): string {
  if (!rsiWatchesPullRequestsFork(env)) return text;
  return PULL_REQUEST_WATCH_SWAPS_FORK.reduce(
    (next, [upstream, fork]) => next.replace(upstream, fork),
    text,
  );
}

export function forkPullRequestWatchByteDelta(env: NodeJS.ProcessEnv = process.env): number {
  if (!rsiWatchesPullRequestsFork(env)) return 0;
  return PULL_REQUEST_WATCH_SWAPS_FORK.reduce(
    (delta, [upstream, fork]) =>
      delta + Buffer.byteLength(fork, "utf8") - Buffer.byteLength(upstream, "utf8"),
    0,
  );
}

export function forkAntigravityPromptAppend(
  text: string,
  env: NodeJS.ProcessEnv = process.env,
): { readonly sessionSystemPromptAppend?: string } {
  return { sessionSystemPromptAppend: forkPullRequestWatch(text, env) };
}

const PULL_REQUEST_WATCH_NOTICE_SWAPS_FORK: ReadonlyArray<
  readonly [upstream: string, fork: string]
> = [
  [
    "call watch_pull_request to watch it again.",
    "run `rsi pr watch <PR>` in the background to watch it again.",
  ],
  [
    "Call watch_pull_request to watch it again.",
    "Run `rsi pr watch <PR>` in the background to watch it again.",
  ],
  [
    "unless you call watch_pull_request again:",
    "unless you watch them again with `rsi pr watch <PR>`:",
  ],
  [
    "call watch_pull_request only if it is still open.",
    "run `rsi pr watch <PR>` in the background only if it is still open.",
  ],
];

/** Rewrites dynamic T3 watch-ended/stopped notices so they never tell agents to call `watch_pull_request` on `rsi` machines. */
export function forkPullRequestWatchNotice(
  text: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (!rsiWatchesPullRequestsFork(env)) return text;
  return PULL_REQUEST_WATCH_NOTICE_SWAPS_FORK.reduce(
    (next, [upstream, fork]) => next.replace(upstream, fork),
    text,
  );
}

export function forkPullRequestWatchNoticeOverride(
  text: string,
  env: NodeJS.ProcessEnv = process.env,
): { readonly text?: string } {
  return { text: forkPullRequestWatchNotice(text, env) };
}

let rewritingWatchNotice = false;
/** True while `forkWatchNoticeString`/`forkWatchNoticeResult` runs the upstream builder. */
export const rewritingWatchNoticeFork = (): boolean => rewritingWatchNotice;

export function forkWatchNoticeString<A>(
  build: (arg: A) => string,
  arg: A,
  env: NodeJS.ProcessEnv = process.env,
): string {
  rewritingWatchNotice = true;
  try {
    return forkPullRequestWatchNotice(build(arg), env);
  } finally {
    rewritingWatchNotice = false;
  }
}

export function forkWatchNoticeResult<A, R extends { readonly text: string }>(
  build: (arg: A) => R,
  arg: A,
  env: NodeJS.ProcessEnv = process.env,
): R {
  rewritingWatchNotice = true;
  try {
    const result = build(arg);
    return { ...result, text: forkPullRequestWatchNotice(result.text, env) };
  } finally {
    rewritingWatchNotice = false;
  }
}

let naming = false;
/** True while `nameForkRuntime` runs upstream's builder, so its hook lets that run through. */
export const forkNamesRuntime = (): boolean => naming;

/** Runs upstream's `buildRuntimeInstructions` once, names the fork, and aligns PR watch instructions. */
export function nameForkRuntime<R>(build: (runtime: R) => string, runtime: R): string {
  naming = true;
  try {
    return forkPullRequestWatch(
      build(runtime).replace(
        UPSTREAM_RUNTIME_APP,
        `you are running in ${RUNTIME_APP_NAME_FORK} through`,
      ),
    );
  } finally {
    naming = false;
  }
}
