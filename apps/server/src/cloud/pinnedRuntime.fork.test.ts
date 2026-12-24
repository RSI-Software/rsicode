import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { FORK_RELEASE_REPOSITORY } from "@t3tools/shared/forkVersion";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProcessRunner from "../processRunner.ts";
import { ensurePinnedRuntimeInstalled, pointServicePathAtRuntime } from "./pinnedRuntime.ts";
import { takeServiceLauncherContextFork } from "./serviceLauncherContext.fork.ts";
import { SERVICE_LAUNCHER_CONTEXT_ENV } from "./serviceProtocol.ts";

it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "points a service child's PATH at its runtime after the CLI took its context",
  () =>
    Effect.gen(function* () {
      const environment: NodeJS.ProcessEnv = {
        PATH: "/home/user/.t3/runtime/versions/1.0.0:/usr/bin",
        [SERVICE_LAUNCHER_CONTEXT_ENV]: "{}",
      };
      takeServiceLauncherContextFork(environment);
      yield* pointServicePathAtRuntime("/home/user/.t3", "1.1.0").pipe(
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HostProcess.Environment, environment),
        Effect.provide(NodeServices.layer),
      );
      assert.equal(environment.PATH, "/home/user/.t3/runtime/versions/1.1.0:/usr/bin");
    }),
);

it.layer(NodeServices.layer)("ensurePinnedRuntimeInstalled (fork)", (it) => {
  it.effect("downloads draft preview release assets via the GitHub API when authenticated", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pinned-preview-" });
      const version = "1.2.4-preview.20261112.4603";
      const archive = new TextEncoder().encode("not really a tarball");
      const digest = yield* Effect.promise(() => crypto.subtle.digest("SHA-256", archive));
      const hex = Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
      const archiveName = `t3-${version}-linux-x64.tar.gz`;
      const releases = `https://api.github.com/repos/${FORK_RELEASE_REPOSITORY}/releases`;
      const checksumUrl = `${releases}/assets/101`;
      const archiveUrl = `${releases}/assets/102`;
      const responses = [
        {
          url: `${releases}?per_page=100&page=1`,
          accept: "application/vnd.github+json",
          body: Response.json([
            {
              tag_name: `v${version}`,
              draft: true,
              assets: [
                { name: "SHA256SUMS", url: checksumUrl },
                { name: archiveName, url: archiveUrl },
              ],
            },
          ]),
        },
        {
          url: checksumUrl,
          accept: "application/octet-stream",
          body: new Response(`${hex}  ${archiveName}\n`),
        },
        { url: archiveUrl, accept: "application/octet-stream", body: new Response(archive) },
      ];
      const requests: string[] = [];
      const paths = yield* ensurePinnedRuntimeInstalled({
        baseDir,
        version,
        fs,
        path,
        platform: "linux",
        arch: "x64",
        githubToken: "gh-secret",
        httpClient: HttpClient.make((request) => {
          const expected = responses.find(({ url }) => url === request.url);
          if (expected === undefined) return Effect.die(`unexpected url ${request.url}`);
          requests.push(request.url);
          assert.equal(request.headers.accept, expected.accept);
          assert.equal(request.headers.authorization, "Bearer gh-secret");
          return Effect.succeed(HttpClientResponse.fromWeb(request, expected.body));
        }),
        runner: ProcessRunner.ProcessRunner.of({
          run: ({ command, args }) => {
            const stagingDir = args[args.indexOf("-C") + 1];
            if (command !== "tar" || stagingDir === undefined) {
              return Effect.die(`unexpected command ${command}`);
            }
            return fs.writeFileString(path.join(stagingDir, "t3"), "#!/bin/sh\n").pipe(
              Effect.orDie,
              Effect.as({
                stdout: "",
                stderr: "",
                code: ChildProcessSpawner.ExitCode(0),
                timedOut: false,
                stdoutTruncated: false,
                stderrTruncated: false,
                stdoutInvalidUtf8: false,
                stderrInvalidUtf8: false,
              }),
            );
          },
        }),
        validate: () => Effect.void,
      });
      assert.equal(paths.entryPath, path.join(paths.versionDir, "t3"));
      assert.deepEqual(
        requests,
        responses.map(({ url }) => url),
      );
    }),
  );

  it.effect("runs rsicode, also from a version installed before it existed", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pinned-rsicode-" });
      const versionsDir = path.join(baseDir, "runtime/versions");
      const version = "0.1.15-rsi-nightly.20261207.11";
      // As nightly .11 left it: only `t3`, already complete, so nothing is fetched.
      const legacyDir = path.join(versionsDir, version);
      yield* fs.makeDirectory(legacyDir, { recursive: true });
      yield* fs.writeFileString(path.join(legacyDir, "t3"), "#!/bin/sh\n");
      yield* fs.writeFileString(path.join(legacyDir, ".install-complete"), `${version}\n`);
      const paths = yield* ensurePinnedRuntimeInstalled({
        baseDir,
        version,
        fs,
        path,
        platform: "linux",
        arch: "x64",
        httpClient: HttpClient.make((request) => Effect.die(`unexpected url ${request.url}`)),
        runner: ProcessRunner.ProcessRunner.of({ run: () => Effect.die("unexpected command") }),
        validate: () => Effect.void,
      });
      assert.equal(paths.entryPath, path.join(legacyDir, "rsicode"));
      assert.equal(yield* fs.readLink(paths.entryPath), "t3");
    }),
  );
});
