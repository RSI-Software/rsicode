import type { Linear } from "../fork-sync-linear.ts";
import { TRUNK_BRANCH, SYNC_CANDIDATE_BRANCH, SYNC_RESOLUTION_BRANCH } from "./fork-policy.ts";

/** The land run's one live-status comment on the open attention issue, edited in place. */
export const DRIVER_STICKY_MARKER = "[//]: # (rsi:sync-driver)";

export type DriverState =
  | { readonly kind: "rebasing" | "adopting" }
  | { readonly kind: "ci" | "landing"; readonly candidate: string }
  | { readonly kind: "landed"; readonly sha: string }
  | { readonly kind: "blocked" | "failed"; readonly step: string; readonly detail: string };

export interface DriverRun {
  readonly tag: string;
  readonly startedAt: Date;
  /** The `sync/resolution` commit this run adopted, if any. */
  readonly picked: string | null;
  readonly url: string | null;
}

const DETAIL_LIMIT = 400;
const short = (sha: string): string => `\`${sha.slice(0, 7)}\``;

const stateLine = (state: DriverState): string => {
  switch (state.kind) {
    case "rebasing":
    case "adopting":
      return `**${state.kind}**`;
    case "ci":
      return `**ci** on \`${SYNC_CANDIDATE_BRANCH}\` ${short(state.candidate)}`;
    case "landing":
      return `**landing** ${short(state.candidate)} on \`${TRUNK_BRANCH}\``;
    case "landed":
      return `✅ **landed**: \`${TRUNK_BRANCH}\` is ${short(state.sha)}`;
    case "blocked":
    case "failed": {
      const detail =
        state.detail.length > DETAIL_LIMIT
          ? `${state.detail.slice(0, DETAIL_LIMIT)}…`
          : state.detail;
      return `${state.kind === "blocked" ? "🛑" : "❌"} **${state.kind}** at \`${state.step}\`: ${detail}`;
    }
  }
};

export const renderDriverSticky = (run: DriverRun, state: DriverState, now: Date): string => {
  const minutes = Math.max(0, Math.round((now.getTime() - run.startedAt.getTime()) / 60_000));
  const started = `${run.startedAt.toISOString().slice(0, 16).replace("T", " ")} UTC`;
  return [
    DRIVER_STICKY_MARKER,
    "",
    `### 🔄 Upstream sync · \`${run.tag}\``,
    "",
    stateLine(state),
    ...(run.picked === null
      ? []
      : ["", `picked up \`${SYNC_RESOLUTION_BRANCH}\` ${short(run.picked)}`]),
    "",
    `🕐 ${started} · ⏱️ ${minutes} min${run.url === null ? "" : ` · [run](${run.url})`}`,
  ].join("\n");
};

/**
 * Posts each state to the open attention issue's driver comment. It looks the issue up once;
 * an end state names the issue it published. Best effort: a refused write never fails the run.
 */
export const driverSticky = (
  linear: Linear,
  run: DriverRun,
  openIssue: () => string | null,
  now: () => Date,
) => {
  let standing: string | null | undefined;
  let comment: { readonly issue: string; readonly id: string } | null = null;
  return (state: DriverState, published?: string | null): void => {
    try {
      const issue = published ?? (standing === undefined ? (standing = openIssue()) : standing);
      if (issue === null) return;
      const body = renderDriverSticky(run, state, now());
      const id =
        comment?.issue === issue ? comment.id : linear.ownComment(issue, DRIVER_STICKY_MARKER);
      if (id === null) comment = { issue, id: linear.comment(issue, body) };
      else {
        comment = { issue, id };
        linear.editComment(id, body);
      }
    } catch (error) {
      process.stderr.write(
        `sync: driver status not posted: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
  };
};
