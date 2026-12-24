import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { FORK_RELEASE_REPOSITORY } from "@t3tools/shared/forkVersion";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { forkSupersedes } from "../../../../scripts/lib/fork-supersedes.ts";
import { cliName } from "../cliIdentity.fork.ts";
import { posixLauncherScript } from "../cloud/pinnedRuntime.ts";
import { repointLauncher, resolveNewestVersion } from "./update.ts";

forkSupersedes({
  upstream:
    "apps/server/src/cli/update.test.ts > authenticates each release page until the requested channel is found",
  reason: "the fork lists its own releases, not upstream's",
  commit: "24c6c5c942",
});
it.effect("authenticates each release page until the requested channel is found", () =>
  Effect.gen(function* () {
    const pages: string[] = [];
    const httpClient = HttpClient.make((request) => {
      const url = new URL(request.url);
      assert.equal(url.origin, "https://api.github.com");
      assert.equal(url.pathname, `/repos/${FORK_RELEASE_REPOSITORY}/releases`);
      assert.equal(request.headers.accept, "application/vnd.github+json");
      assert.equal(request.headers.authorization, "Bearer gh-token");
      const page = url.searchParams.get("page") ?? "";
      pages.push(`${page}/${url.searchParams.get("per_page")}`);
      const tag_name = page === "1" ? "v1.2.4-preview.20260101.1" : "v1.2.3";
      return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json([{ tag_name }])));
    });
    const version = yield* resolveNewestVersion("stable").pipe(
      Effect.provideService(HostProcess.Environment, { GH_TOKEN: "gh-token" }),
      Effect.provideService(HttpClient.HttpClient, httpClient),
    );
    assert.equal(version, "1.2.3");
    assert.deepStrictEqual(pages, ["1/20", "1/100", "2/100"]);
  }),
);

it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "repoints the installed launcher, not the in-version t3 link a nightly .11 update ran (RSI-1887)",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const baseDir = path.join(root, "home");
      const binDir = path.join(root, "bin");
      const versionDir = path.join(baseDir, "runtime", "versions", "1.0.0-rsi.1");
      const launchedAs = path.join(versionDir, "t3");
      const launcher = path.join(binDir, cliName);
      const targetEntryPath = path.join(baseDir, "runtime", "versions", "1.1.0-rsi.1", "rsicode");
      yield* fs.makeDirectory(versionDir, { recursive: true });
      yield* fs.makeDirectory(binDir, { recursive: true });
      yield* fs.writeFileString(path.join(versionDir, "rsicode"), "");
      yield* fs.chmod(path.join(versionDir, "rsicode"), 0o755);
      yield* fs.symlink("rsicode", launchedAs);
      yield* fs.writeFileString(launcher, posixLauncherScript(launchedAs));
      yield* fs.chmod(launcher, 0o755);

      const repointed = yield* repointLauncher({ launchedAs, baseDir, targetEntryPath }).pipe(
        Effect.provideService(HostProcess.Environment, {
          PATH: "",
          T3CODE_INSTALL_BIN_DIR: binDir,
        }),
      );

      assert.equal(Option.getOrUndefined(repointed), launcher);
      assert.equal(yield* fs.readFileString(launcher), posixLauncherScript(targetEntryPath));
      assert.equal(yield* fs.readLink(launchedAs), "rsicode");
    }).pipe(
      Effect.scoped,
      Effect.provide(NodeServices.layer),
      Effect.provideService(HostProcess.Platform, "linux"),
    ),
);
