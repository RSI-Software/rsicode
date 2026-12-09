import { forkLiveDatabase } from "@t3tools/shared/devSeedSource.fork";
import { FORK_HOME_DIR_NAME } from "@t3tools/shared/legacyDataCopy.fork";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

export const FORK_SOURCE_DESCRIPTION = `Source database. Defaults to ~/${FORK_HOME_DIR_NAME}/userdata/statev2.sqlite, or ~/.t3/userdata/statev2.sqlite when ~/${FORK_HOME_DIR_NAME} is missing.`;
export const FORK_COMMAND_DESCRIPTION = `Rebuild the worktree dev database from a pruned snapshot of the live ~/${FORK_HOME_DIR_NAME} (else ~/.t3) data, then run migrations.`;

export class ForkLiveHomeError extends Schema.TaggedError<ForkLiveHomeError>()(
  "ForkLiveHomeError",
  {},
) {
  override get message(): string {
    return `Refusing to write RSI Code's live ~/${FORK_HOME_DIR_NAME} database. Use an isolated --base-dir.`;
  }
}

// stat follows symlinks, and a hard link shares the inode.
const fileIdentity = Effect.fn("migrate-dev-db.fileIdentity")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.stat(file).pipe(
    Effect.map((info) => Option.map(info.ino, (ino) => `${info.dev}:${ino}`)),
    Effect.orElseSucceed(() => Option.none<string>()),
  );
});

// Walks one component at a time, so `link/..` leaves the link's target, not the link's parent.
// A dangling link, or a link in a missing ancestor, still names the path it would create.
const resolveLinks = Effect.fn("migrate-dev-db.resolveLinks")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const absolute = path.isAbsolute(file) ? file : `${path.resolve()}${path.sep}${file}`;
  const separator = path.sep === "/" ? "/" : /[\\/]/;
  let resolved = path.parse(absolute).root;
  const pending = absolute.slice(resolved.length).split(separator);
  for (let hops = 0; pending.length > 0;) {
    const part = pending.shift() ?? "";
    if (part === "" || part === ".") continue;
    if (part === "..") {
      resolved = path.dirname(resolved);
      continue;
    }
    const next = path.join(resolved, part);
    const link = hops < 40 ? yield* fs.readLink(next).pipe(Effect.option) : Option.none<string>();
    if (Option.isNone(link)) {
      resolved = next;
      continue;
    }
    hops += 1;
    if (path.isAbsolute(link.value)) resolved = path.parse(link.value).root;
    pending.unshift(...link.value.slice(path.parse(link.value).root.length).split(separator));
  }
  return resolved;
});

/** Upstream's guards protect only `~/.t3`; this refuses a path that is, or links to, RSI Code's live database or its WAL files. */
export const refuseForkLiveDatabase = Effect.fn("migrate-dev-db.refuseForkLiveDatabase")(function* (
  databasePath: string,
) {
  const live = yield* forkLiveDatabase;
  const target = yield* fileIdentity(databasePath);
  const liveIdentities = yield* Effect.forEach([live, `${live}-wal`, `${live}-shm`], fileIdentity);
  if (
    (yield* resolveLinks(databasePath)) === (yield* resolveLinks(live)) ||
    (Option.isSome(target) &&
      liveIdentities.some(
        (candidate) => Option.isSome(candidate) && candidate.value === target.value,
      ))
  ) {
    return yield* new ForkLiveHomeError();
  }
});
