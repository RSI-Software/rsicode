import { FORK_MACHINE_NAME, forkIdentityApplies } from "@t3tools/shared/forkIdentity";

export const FORK_USER_DATA_DIR_NAME = FORK_MACHINE_NAME;

export const usesForkDesktopData = (input: {
  readonly appVersion?: string;
  readonly platform: NodeJS.Platform;
  readonly isDevelopment: boolean;
}): boolean =>
  input.platform === "linux" && !input.isDevelopment && forkIdentityApplies(input.appVersion ?? "");
