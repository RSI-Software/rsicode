import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { dropResumableFamilies, runMigrateDevDb } from "./migrate-dev-db.ts";
import { runSqliteState } from "./t3-sqlite-state.ts";

it.layer(Layer.merge(NodeServices.layer, NodeCrypto.layerDigest))(
  "dev database guards (fork)",
  (it) => {
    it.effect.skipIf(!symlinksSupported)("refuse RSI Code's live home as they refuse ~/.t3", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "fork-live-home-" });
        const live = path.join(home, ".rsicode");
        const liveDatabase = path.join(live, "userdata", "statev2.sqlite");
        yield* fs.makeDirectory(path.dirname(liveDatabase), { recursive: true });
        const options = { sharedHome: path.join(home, ".t3") };
        const refused = <A, E extends { readonly _tag: string }, R>(
          effect: Effect.Effect<A, E, R>,
        ) =>
          effect.pipe(
            Effect.flip,
            Effect.map((error) => error._tag),
            Effect.provideService(HostProcess.HomeDirectory, home),
          );

        // Before the live database exists, a dangling link would create it.
        const dangling = path.join(home, "dangling.sqlite");
        yield* fs.symlink(liveDatabase, dangling);
        const beforeLive = yield* refused(dropResumableFamilies(dangling, options));
        // `hop/..` is the live userdata directory, not `home`.
        yield* fs.makeDirectory(path.join(live, "userdata", "nest"));
        yield* fs.symlink(path.join(".rsicode", "userdata", "nest"), path.join(home, "hop"));
        const relative = path.join(home, "relative.sqlite");
        yield* fs.symlink("hop/../statev2.sqlite", relative);
        const beforeLiveRelative = yield* refused(dropResumableFamilies(relative, options));
        assert.isFalse(yield* fs.exists(liveDatabase));

        yield* fs.writeFileString(liveDatabase, "");
        const alias = path.join(home, "alias");
        yield* fs.symlink(live, alias);
        const hardLink = path.join(home, "linked.sqlite");
        yield* fs.link(liveDatabase, hardLink);
        const refusals = yield* Effect.all([
          refused(
            runMigrateDevDb(
              { baseDir: alias, source: hardLink, projects: 1, threadsPerProject: 1 },
              options,
            ),
          ),
          refused(dropResumableFamilies(hardLink, options)),
          refused(runSqliteState({ operation: "exec", baseDir: live, sql: "SELECT 1" }, options)),
        ]);
        assert.deepStrictEqual(
          [beforeLive, beforeLiveRelative, ...refusals],
          Array.from({ length: 5 }, () => "ForkLiveHomeError"),
        );
      }).pipe(Effect.scoped),
    );
  },
);
