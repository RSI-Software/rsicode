import * as HostProcess from "@t3tools/shared/HostProcess";
import { FORK_HOME_DIR_NAME } from "@t3tools/shared/legacyDataCopy.fork";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

export const FORK_SOURCE_DESCRIPTION = `Source database. Defaults to ~/${FORK_HOME_DIR_NAME}/userdata/statev2.sqlite.`;

/** RSI Code's live database is the default source, in place of upstream's `~/.t3`. */
export const forkDevDbSource = Effect.fn("migrate-dev-db.forkDevDbSource")(function* (
  source: Option.Option<string>,
) {
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const result: { readonly source?: string } = {
    source: Option.getOrElse(source, () =>
      path.join(home, FORK_HOME_DIR_NAME, "userdata", "statev2.sqlite"),
    ),
  };
  return result;
});
