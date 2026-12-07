import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { forkSupersedes } from "../../../../scripts/lib/fork-supersedes.ts";
import { resolveUserDataPath } from "./DesktopUserData.ts";

forkSupersedes({
  upstream:
    "apps/desktop/src/app/DesktopUserData.test.ts > preserves Windows credential keys from %s without copying browser databases",
  reason:
    "RSI Code copies stock T3 Code's whole profile, Local State included, before Electron opens it",
  commit: "bc830eb33c",
});
it.effect.each(["t3code", "T3 Code (Alpha)"])(
  "preserves Windows credential keys from %s without copying browser databases",
  (sourceName) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-v2-profile-" });
      const source = path.join(directory, sourceName);
      yield* fs.makeDirectory(source, { recursive: true });
      yield* fs.writeFileString(path.join(source, "Local State"), "stock state");
      const userDataPath = yield* resolveUserDataPath({
        appDataDirectory: directory,
        isDevelopment: false,
        platform: "win32",
      });
      assert.equal(userDataPath, path.join(directory, "rsicode"));
      assert.deepStrictEqual(yield* fs.readDirectory(directory), [sourceName]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
