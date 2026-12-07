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
  assert.equal(resolveDesktopUpdateChannel("0.0.17-rsi-nightly.20260413.42"), "nightly");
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

      assert.deepStrictEqual(yield* linuxTargets("0.1.15-rsi.1"), ["AppImage"]);
      assert.deepStrictEqual(yield* linuxTargets("0.1.15-rsi-nightly.20261208.1"), ["AppImage"]);
      assert.deepStrictEqual(yield* linuxTargets("0.1.0"), ["AppImage", "deb"]);
    }),
  );

  it.effect("packages Linux releases under the RSI Code identity", () =>
    Effect.gen(function* () {
      const config = (version: string) =>
        createBuildConfig("linux", "AppImage", version, false, false, undefined, undefined);

      const stable = yield* config("0.1.15-rsi.1");
      assert.equal(stable.productName, "RSI Code");
      assert.deepStrictEqual(stable.appImage, { artifactName: "rsicode-${arch}.${ext}" });
      assert.nestedPropertyVal(stable, "linux.desktop.entry.Name", "RSI Code");

      const nightly = yield* config("0.1.15-rsi-nightly.20261208.1");
      assert.include(nightly, {
        appId: "nz.rsi.rsicode",
        productName: "RSI Code Nightly",
        artifactName: "rsicode-${version}-${arch}.${ext}",
      });
      assert.deepStrictEqual(nightly.appImage, {
        artifactName: "rsicode-nightly-${arch}.${ext}",
      });
      assert.deepNestedInclude(nightly, {
        "linux.executableName": "rsicode",
        "linux.maintainer": "RSI Software",
        "linux.protocols": [{ name: "RSI Code", schemes: ["rsicode"] }],
        "linux.desktop.entry": {
          Name: "RSI Code Nightly",
          StartupWMClass: "nz.rsi.rsicode",
        },
        "extraMetadata.author": "RSI Software",
        "extraMetadata.homepage": "https://github.com/RSI-Software/rsicode",
      });
    }),
  );

  it.effect("packages Windows releases under the RSI Code names without Linux packaging", () =>
    Effect.gen(function* () {
      const config = yield* createBuildConfig(
        "win",
        "nsis",
        "0.1.15-rsi-nightly.20261208.1",
        false,
        false,
        undefined,
        undefined,
      );
      assert.include(config, {
        appId: "nz.rsi.rsicode",
        productName: "RSI Code Nightly",
        artifactName: "rsicode-${version}-${arch}.${ext}",
      });
      assert.notInclude(String(config.afterPack), "linux-after-pack");
      assert.notProperty(config, "linux");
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
// prerelease identifier, so fork nightlies publish to `rsi-nightly`.
it.effect("publishes fork nightlies to the rsi-nightly update channel", () =>
  Effect.gen(function* () {
    const publishConfig = (channel: "latest" | "nightly") =>
      resolveGitHubPublishConfig(channel).pipe(
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({ env: { GITHUB_REPOSITORY: "RSI-Software/rsicode" } }),
          ),
        ),
      );

    assert.deepStrictEqual(yield* publishConfig("latest"), {
      provider: "github",
      owner: "RSI-Software",
      repo: "rsicode",
      releaseType: "release",
    });
    assert.deepStrictEqual(yield* publishConfig("nightly"), {
      provider: "github",
      owner: "RSI-Software",
      repo: "rsicode",
      releaseType: "prerelease",
      channel: "rsi-nightly",
    });
  }),
);
