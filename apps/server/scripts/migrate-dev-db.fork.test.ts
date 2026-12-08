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
        yield* fs.writeFileString(liveDatabase, "");
        const alias = path.join(home, "alias");
        yield* fs.symlink(live, alias);
        const link = path.join(home, "linked.sqlite");
        yield* fs.link(liveDatabase, link);
        const options = { sharedHome: path.join(home, ".t3") };

        const refusals = yield* Effect.all([
          runMigrateDevDb(
            { baseDir: alias, source: link, projects: 1, threadsPerProject: 1 },
            options,
          ).pipe(Effect.flip),
          dropResumableFamilies(link, options).pipe(Effect.flip),
          runSqliteState({ operation: "exec", baseDir: alias, sql: "SELECT 1" }, options).pipe(
            Effect.flip,
          ),
        ]).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
        assert.deepStrictEqual(
          refusals.map((error) => error._tag),
          ["ForkLiveHomeError", "ForkLiveHomeError", "ForkLiveHomeError"],
        );
      }).pipe(Effect.scoped),
    );
  },
);
