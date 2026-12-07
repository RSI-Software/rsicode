import {
  FORK_APP_ID,
  FORK_APP_NAME,
  FORK_ATTRIBUTION,
  FORK_MACHINE_NAME,
  FORK_PUBLISHER,
  forkIdentityApplies,
} from "@t3tools/shared/forkIdentity";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

const FORK_HOMEPAGE = "https://github.com/RSI-Software/rsicode";

export function applyForkDesktopIdentity(
  config: Record<string, unknown>,
  options: {
    platform: "mac" | "linux" | "win";
    target: string;
    version: string;
    updateChannel: "latest" | "nightly";
  },
): void {
  const { platform, target, version, updateChannel } = options;
  if (platform === "mac" || !forkIdentityApplies(version)) return;

  const nightly = updateChannel === "nightly";
  const productName = nightly ? `${FORK_APP_NAME} Nightly` : FORK_APP_NAME;

  config.appId = FORK_APP_ID;
  config.productName = productName;
  config.artifactName = FORK_MACHINE_NAME + "-${version}-${arch}.${ext}";
  // `name` stays upstream's `t3code`: the Linux keyring entry is named after it, so copied
  // saved-environment secrets stay readable.
  config.extraMetadata = {
    description: `Desktop GUI for coding agents. ${FORK_ATTRIBUTION}.`,
    homepage: FORK_HOMEPAGE,
    author: FORK_PUBLISHER,
  };
  if (platform === "win") {
    // Windows has no keyring tie, so `name` moves: it names the install and updater cache
    // folders, which stock T3 Code's would otherwise share.
    config.extraMetadata = { ...(config.extraMetadata as object), name: FORK_MACHINE_NAME };
    return;
  }
  const linux = config.linux as { desktop: { entry: Record<string, string> } };
  config.afterPack = `${import.meta.dirname}/linux-after-pack.fork.ts`;
  config.linux = {
    ...linux,
    // Fork releases attach only AppImages. Keep unattached packages out of the update feed.
    ...(target === "AppImage" ? { target: [target] } : {}),
    executableName: FORK_MACHINE_NAME,
    maintainer: FORK_PUBLISHER,
    protocols: [{ name: FORK_APP_NAME, schemes: [FORK_MACHINE_NAME] }],
    desktop: {
      ...linux.desktop,
      entry: { ...linux.desktop.entry, Name: productName, StartupWMClass: FORK_APP_ID },
    },
  };
  if (target === "AppImage") {
    config.appImage = {
      artifactName:
        (nightly ? `${FORK_MACHINE_NAME}-nightly` : FORK_MACHINE_NAME) + "-${arch}.${ext}",
    };
  }
}

// Resizing the 1024 px icon blurs the `>_` mark at 16 and 32 px; RSI Code ships hand-drawn ones.
export const stageForkPixelIcons = Effect.fn("build-desktop-artifact.stageForkPixelIcons")(
  function* (sourcePng: string, iconsDir: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    for (const size of [16, 32]) {
      const drawn = path.join(path.dirname(sourcePng), `icon-${size}.png`);
      if (yield* fs.exists(drawn)) {
        yield* fs.copyFile(drawn, path.join(iconsDir, `${size}x${size}.png`));
      }
    }
  },
);
