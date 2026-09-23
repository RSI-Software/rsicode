import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { FORK_RELEASE_REPOSITORY } from "@t3tools/shared/forkVersion";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { forkSupersedes } from "../../../../scripts/lib/fork-supersedes.ts";
import * as ProcessRunner from "../processRunner.ts";
import { ensurePinnedRuntimeInstalled } from "./pinnedRuntime.ts";

it.layer(NodeServices.layer)("ensurePinnedRuntimeInstalled (fork)", (it) => {
  forkSupersedes({
    upstream:
      "apps/server/src/cloud/pinnedRuntime.test.ts > downloads draft preview release assets via the GitHub API when authenticated",
    reason: "the fork downloads authenticated release assets from its own GitHub repository",
    commit: "c9416eced6",
  });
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
});
