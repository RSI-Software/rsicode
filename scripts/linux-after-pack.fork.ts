import { FORK_MACHINE_NAME } from "@t3tools/shared/forkIdentity";

import afterPack from "./linux-after-pack.ts";

type ForkAfterPackContext = Parameters<typeof afterPack>[0] & {
  readonly packager: { readonly appInfo: object };
};

// The updater cache folder comes from package `name`, which stays `t3code` for the keyring.
// Sharing stock's `t3code-updater` lets one app's pending update evict the other's AppImage.
export default async function forkAfterPack(context: ForkAfterPackContext): Promise<void> {
  Object.defineProperty(context.packager.appInfo, "updaterCacheDirName", {
    value: `${FORK_MACHINE_NAME}-updater`,
  });
  await afterPack(context);
}
