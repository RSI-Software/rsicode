import { FORK_APP_NAME, FORK_PUBLISHER } from "@t3tools/shared/forkIdentity";
import { useGT } from "gt-react";

import { APP_BASE_NAME } from "~/branding";
import { SettingsRow } from "./settingsLayout";

/** Linux has no native About panel, so the in-app About page names RSI Code's publisher. */
export function ForkAboutAttributionRow() {
  const gt = useGT();
  if (APP_BASE_NAME !== FORK_APP_NAME) return null;
  return (
    <SettingsRow
      title={FORK_PUBLISHER}
      description={gt`An unofficial fork based on the T3 Code source code.`}
    />
  );
}
