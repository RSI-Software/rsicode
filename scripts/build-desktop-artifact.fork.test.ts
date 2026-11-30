import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  createBuildConfig,
  packWindowsServerAsar,
  resolveDesktopUpdateChannel,
  resolveGitHubPublishConfig,
} from "./build-desktop-artifact.ts";

it("resolves updater channels for upstream and fork release versions", () => {
  assert.equal(resolveDesktopUpdateChannel("0.0.17-nightly.20260413.42"), "nightly");
  assert.equal(resolveDesktopUpdateChannel("0.0.17-hyprws-nightly.20260413.42"), "nightly");
  assert.equal(resolveDesktopUpdateChannel("0.0.17-hyprws.2"), "latest");
  assert.equal(resolveDesktopUpdateChannel("0.0.17"), "latest");
});

it.layer(NodeServices.layer)((it) => {
  it.effect("builds only the attached AppImage target for stable and nightly fork releases", () =>
    Effect.gen(function* () {
      const linuxTargets = (version: string) =>
        createBuildConfig("linux", "AppImage", version, false, false, undefined, undefined).pipe(
          Effect.map((config) => (config.linux as { target: string[] }).target),
        );

      assert.deepStrictEqual(yield* linuxTargets("0.1.0-hyprws.1"), ["AppImage"]);
      assert.deepStrictEqual(yield* linuxTargets("0.1.0-hyprws-nightly.20261016.1"), ["AppImage"]);
      assert.deepStrictEqual(yield* linuxTargets("0.1.0"), ["AppImage", "deb"]);
    }),
  );

  it.effect("names the fork in the Linux launcher and keeps the app identity", () =>
    Effect.gen(function* () {
      const linuxEntry = (version: string) =>
        createBuildConfig("linux", "AppImage", version, false, false, undefined, undefined).pipe(
          Effect.map((config) => ({
            appId: config.appId,
            productName: config.productName,
            entry: (config.linux as { desktop: { entry: Record<string, string> } }).desktop.entry,
          })),
        );

      const stable = yield* linuxEntry("0.0.43-hyprws.5");
      assert.deepStrictEqual(stable, {
        appId: "com.t3tools.t3code",
        productName: "T3 Code (Beta)",
        entry: { StartupWMClass: "com.t3tools.T3Code", Name: "T3 Code (hyprws)" },
      });

      const nightly = yield* linuxEntry("0.0.43-hyprws-nightly.20260927.743");
      assert.equal(nightly.entry.Name, "T3 Code (hyprws Nightly)");
      assert.equal(nightly.productName, "T3 Code (Nightly)");
    }),
  );

  // Agent sandboxes set TMPDIR=~/.cache/tmp; asar's unpack match skips dot folders.
  it.effect("unpacks Windows natives from a stage under a dot folder", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-dot-stage-" });
        const sourceDir = path.join(tempDir, ".cache", "server");
        const files = ["node_modules/a/conpty/OpenConsole.exe", "node_modules/a/pty.node"];
        for (const file of files) {
          yield* fs.makeDirectory(path.dirname(path.join(sourceDir, file)), { recursive: true });
          yield* fs.writeFileString(path.join(sourceDir, file), "MZ");
        }

        const asarPath = path.join(tempDir, "server.asar");
        yield* packWindowsServerAsar({ sourceDir, asarPath, arch: "x64" });
        for (const file of files) {
          assert.isTrue(yield* fs.exists(path.join(`${asarPath}.unpacked`, file)), file);
        }
      }),
    ),
  );
});

// electron-updater names the channel file after the release tag's first
// prerelease identifier, so fork nightlies publish to `hyprws-nightly`.
it.effect("publishes fork nightlies to the hyprws-nightly update channel", () =>
  Effect.gen(function* () {
    const publishConfig = (channel: "latest" | "nightly") =>
      resolveGitHubPublishConfig(channel).pipe(
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({ env: { GITHUB_REPOSITORY: "RSI-Software/t3code-hyprws" } }),
          ),
        ),
      );

    assert.deepStrictEqual(yield* publishConfig("latest"), {
      provider: "github",
      owner: "RSI-Software",
      repo: "t3code-hyprws",
      releaseType: "release",
    });
    assert.deepStrictEqual(yield* publishConfig("nightly"), {
      provider: "github",
      owner: "RSI-Software",
      repo: "t3code-hyprws",
      releaseType: "prerelease",
      channel: "hyprws-nightly",
    });
  }),
);
