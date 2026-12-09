import { ServerNpmReleaseError } from "@t3tools/contracts";
import { msg } from "gt-react";

import { m } from "../i18n/messages";

/** A stock or older server ignores `forkRelease` and answers upstream's npm release, so skip it. */
export const releaseLookupUnsupportedFork = () =>
  new ServerNpmReleaseError({
    reason: m(
      msg("This server cannot look up RSI Code releases. Update it to the latest RSI Code."),
    ),
  });
