import type { DesktopCliCommandState } from "@t3tools/contracts/ipc";
import { FORK_APP_NAME } from "@t3tools/shared/forkIdentity";
import { msg, type useMessages } from "gt-react";

import { APP_BASE_NAME } from "~/branding";

const FORK_FAILURE_TITLES = {
  install: msg("Could not install rsicode"),
  uninstall: msg("Could not remove rsicode"),
  addToPath: msg("Could not add rsicode to PATH"),
} as const;

export const FORK_CLI_COMMAND_TITLE =
  APP_BASE_NAME === FORK_APP_NAME ? msg("rsicode command") : undefined;

export const forkCliFailureTitle = (action: keyof typeof FORK_FAILURE_TITLES) =>
  APP_BASE_NAME === FORK_APP_NAME ? FORK_FAILURE_TITLES[action] : undefined;

/** RSI Code installs the command as `rsicode`; upstream's copy names `t3` and T3 Code. */
export function forkCliCommandDescription(
  state: DesktopCliCommandState,
  resolve: ReturnType<typeof useMessages>,
): string | null {
  if (APP_BASE_NAME !== FORK_APP_NAME) return null;
  if (state.shadowedBy) {
    return resolve(
      msg`Another rsicode at ${{ path: state.shadowedBy }} runs first in a new terminal. Remove it to use RSI Code's.`,
    );
  }
  if (state.installedPath === null) {
    return resolve(msg("Run RSI Code's CLI as `rsicode` from any terminal."));
  }
  if (!state.onPath && !state.pathSetup) {
    return resolve(
      msg`Installed at ${{ path: state.installedPath }}, which is not on your PATH yet. Add its folder to your PATH to run \`rsicode\`.`,
    );
  }
  return null;
}
