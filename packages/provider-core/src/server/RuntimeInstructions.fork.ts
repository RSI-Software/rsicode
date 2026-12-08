import { FORK_APP_NAME, FORK_MACHINE_NAME } from "@t3tools/shared/forkIdentity";

// Fork-owned runtime instruction for thread ↔ GitHub issue links
// (RSI-Software/rsicode#1433). `RuntimeInstructions.ts` interpolates it
// on its own line beside the pull request instruction through the marked
// `github-issues/runtime-instructions` hook.

const ISSUE_LINKING =
  "When the t3-code MCP server exposes link_issue, call it with the full issue URL as soon as you take up an issue for this thread, including an issue you were handed or one your change resolves. Linking an already-linked issue is safe; call list_thread_issues to check. Do not link issues mentioned only as background. If a linking call fails, report that failure instead of claiming the issue is linked. A delegated child never calls link_issue: its parent links the issue.";

// Keeps a thread's link list short without dropping work still open.
const LINK_PRUNING =
  "Past 10 linked PRs and issues, or before linking another, unlink merged or closed PRs and done or canceled issues this thread no longer needs; read issue states in one batch. Never unlink an open PR or issue. A delegated child never unlinks.";

// Mirrors `resolveGitHubReferenceHref` in apps/web/src/components/chat/githubReferences.fork.ts.
const GITHUB_REFERENCES =
  "Chat links a bare #N only to this thread's linked PR or issue with that number, even right after you name another repository; any other bare #N stays plain text. So write every other PR or issue as repo#12 (or owner/repo#12 under another owner), this project's included, repeats included, never #12 or repo #12. Call list items item 3, never #3.";

export const THREAD_ISSUE_LINKING_INSTRUCTION_FORK = `${ISSUE_LINKING}\n${LINK_PRUNING}\n${GITHUB_REFERENCES}`;

/** Thread ↔ artifact links (fork domain `thread-artifacts`), on the line after the issue one. */
export const THREAD_ARTIFACT_LINKING_INSTRUCTION_FORK =
  "When the t3-code MCP server exposes link_artifact and you write a document the user should keep seeing, such as an HTML visualization or report, a plan, a tracker, or notes, call link_artifact once after creating it. Later edits show automatically, so do not relink it or paste its contents into chat.";

// RSI-1858: every other name an agent sees says T3 Code, so the one identity answer names the fork.
export const RUNTIME_APP_NAME_FORK = `${FORK_APP_NAME} (\`${FORK_MACHINE_NAME}\`), RSI's fork of T3 Code,`;
const UPSTREAM_RUNTIME_APP = "you are running in T3 Code through";

let naming = false;
/** True while `nameForkRuntime` runs upstream's builder, so its hook lets that run through. */
export const forkNamesRuntime = (): boolean => naming;

/** Runs upstream's `buildRuntimeInstructions` once and names the fork in its identity line. */
export function nameForkRuntime<R>(build: (runtime: R) => string, runtime: R): string {
  naming = true;
  try {
    return build(runtime).replace(
      UPSTREAM_RUNTIME_APP,
      `you are running in ${RUNTIME_APP_NAME_FORK} through`,
    );
  } finally {
    naming = false;
  }
}
