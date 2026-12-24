import type { ServerNpmReleaseInput } from "@t3tools/contracts/server";
import { WS_METHODS } from "@t3tools/contracts/rpc";

import { request } from "../rpc/client.ts";

/** RSI clients ask for RSI Code releases; stock clients never send the flag, so they keep npm's. */
export const npmReleaseRequestFork = {
  execute: (input: ServerNpmReleaseInput) =>
    request(WS_METHODS.serverGetNpmRelease, { ...input, forkRelease: true }),
};
