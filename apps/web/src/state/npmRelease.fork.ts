import { ServerNpmReleaseError } from "@t3tools/contracts/server";
import { msg } from "gt-react";

/** A stock or older server ignores `forkRelease` and answers upstream's npm release, so skip it. */
export const releaseLookupUnsupportedFork = () =>
  new ServerNpmReleaseError({
    reason: msg("This server cannot look up RSI Code releases. Update it to the latest RSI Code."),
  });
