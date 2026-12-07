import {
  FORK_APP_ID,
  FORK_APP_NAME,
  FORK_ATTRIBUTION,
  FORK_MACHINE_NAME,
  FORK_PUBLISHER,
} from "@t3tools/shared/forkIdentity";
import { isForkServiceVersion } from "@t3tools/shared/forkVersion";
import type * as Path from "effect/Path";

const FORK_HOMEPAGE = "https://github.com/RSI-Software/t3code-rsi";

export function applyForkDesktopIdentity(
  config: Record<string, unknown>,
  options: {
    target: string;
    version: string;
    updateChannel: "latest" | "nightly";
    repoRoot: string;
    path: Path.Path;
  },
): void {
  const { target, version, updateChannel, repoRoot, path } = options;
  const nightly = updateChannel === "nightly";
  const productName = nightly ? `${FORK_APP_NAME} Nightly` : FORK_APP_NAME;
  const linux = config.linux as { desktop: { entry: Record<string, string> } };
  const metainfo = `${FORK_APP_ID}.metainfo.xml`;

  config.appId = FORK_APP_ID;
  config.productName = productName;
  config.artifactName = FORK_MACHINE_NAME + "-${version}-${arch}.${ext}";
  config.extraMetadata = {
    name: FORK_MACHINE_NAME,
    description: `Desktop GUI for coding agents. ${FORK_ATTRIBUTION}.`,
    homepage: FORK_HOMEPAGE,
    author: FORK_PUBLISHER,
  };
  config.linux = {
    ...linux,
    // Fork releases attach only AppImages. Keep unattached packages out of the update feed.
    ...(target === "AppImage" && isForkServiceVersion(version) ? { target: [target] } : {}),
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
  config.deb = {
    ...(config.deb as object),
    fpm: [
      `${path.join(repoRoot, "apps/desktop/resources/linux", metainfo)}=/usr/share/metainfo/${metainfo}`,
      `${path.join(repoRoot, "LICENSE")}=/usr/share/doc/${FORK_MACHINE_NAME}/copyright`,
    ],
  };
}
