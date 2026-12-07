import { FORK_APP_NAME } from "./forkIdentity.ts";

const STABLE_STAGE_LABELS = new Set(["alpha", "beta", "latest"]);

export const isForkAppName = (baseName: string): boolean => baseName === FORK_APP_NAME;

/** "RSI Code" for stable builds, "RSI Code Nightly" / "RSI Code Dev" otherwise; no parentheses. */
export const forkAppDisplayName = (stageLabel: string): string =>
  STABLE_STAGE_LABELS.has(stageLabel.trim().toLowerCase())
    ? FORK_APP_NAME
    : `${FORK_APP_NAME} ${stageLabel}`;
