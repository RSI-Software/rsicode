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

  it.effect("packages Linux releases under the RSI Code identity", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = (version: string) =>
        createBuildConfig("linux", "AppImage", version, false, false, undefined, undefined);

      const stable = yield* config("0.0.43-hyprws.5");
      assert.equal(stable.productName, "RSI Code");
      assert.deepStrictEqual(stable.appImage, { artifactName: "rsicode-${arch}.${ext}" });
      assert.nestedPropertyVal(stable, "linux.desktop.entry.Name", "RSI Code");

      const nightly = yield* config("0.0.43-hyprws-nightly.20260927.743");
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
        "extraMetadata.name": "rsicode",
        "extraMetadata.author": "RSI Software",
        "extraMetadata.homepage": "https://github.com/RSI-Software/t3code-rsi",
      });
      assert.include(
        (nightly.extraMetadata as { description: string }).description,
        "An unofficial fork based on the T3 Code source code",
      );

      const repoRoot = path.join(import.meta.dirname, "..");
      const metainfo = path.join(
        repoRoot,
        "apps/desktop/resources/linux/nz.rsi.rsicode.metainfo.xml",
      );
      assert.deepNestedPropertyVal(nightly, "deb.fpm", [
        `${metainfo}=/usr/share/metainfo/nz.rsi.rsicode.metainfo.xml`,
        `${path.join(repoRoot, "LICENSE")}=/usr/share/doc/rsicode/copyright`,
      ]);
      const xml = yield* fs.readFileString(metainfo);
      assert.include(xml, "<name>RSI Code</name>");
      assert.include(xml, "<name>RSI Software</name>");
      assert.include(xml, "An unofficial fork based on the T3 Code source code");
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
            ConfigProvider.fromEnv({ env: { GITHUB_REPOSITORY: "RSI-Software/t3code-rsi" } }),
          ),
        ),
      );

    assert.deepStrictEqual(yield* publishConfig("latest"), {
      provider: "github",
      owner: "RSI-Software",
      repo: "t3code-rsi",
      releaseType: "release",
    });
    assert.deepStrictEqual(yield* publishConfig("nightly"), {
      provider: "github",
      owner: "RSI-Software",
      repo: "t3code-rsi",
      releaseType: "prerelease",
      channel: "hyprws-nightly",
    });
  }),
);
