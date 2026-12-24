// Fork-only (colleague-collab): the name this server's owner goes by with colleagues and in shared
// threads. Settings → Sharing & access sets it; unset, it is git's user.name.
import { CollaboratorNameFork, GitHubLoginFork } from "@t3tools/contracts/collaborator.fork";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";

const isName = Schema.is(CollaboratorNameFork);
const named = (name: string | undefined) => (name !== undefined && isName(name) ? name : undefined);

export const makeOwnNameFork = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const config = yield* ServerConfig.ServerConfig;
  const git = yield* GitVcsDriver.GitVcsDriver;
  /** The name an unset Settings field stands for, which the field shows as its placeholder. */
  const fallback = yield* Effect.cached(
    git
      .execute({
        operation: "OwnNameFork.gitName",
        cwd: config.cwd,
        args: ["config", "--get", "user.name"],
        allowNonZeroExit: true,
      })
      .pipe(
        Effect.map((result) => named(result.stdout.trim())),
        Effect.orElseSucceed(() => undefined),
      ),
  );
  const pick = (chosen: string | undefined) => {
    const name = named(chosen);
    return name === undefined ? fallback : Effect.succeed(name);
  };
  return {
    current: settings.getSettings.pipe(
      Effect.map((value) => value.displayNameFork),
      Effect.orElseSucceed(() => undefined),
      Effect.flatMap(pick),
    ),
    fallback,
    /** The name after each later settings change, only when it changed. */
    changes: settings.subscribeChanges.pipe(
      Effect.map((stream) =>
        stream.pipe(
          Stream.mapEffect((value) => pick(value.displayNameFork)),
          Stream.changes,
        ),
      ),
    ),
  };
});

const isLogin = Schema.is(GitHubLoginFork);
const linked = (login: string | undefined) =>
  login !== undefined && isLogin(login) ? login : undefined;

/** The GitHub login this server's owner linked in Settings for their picture; none unless set. */
export const makeOwnGitHubLoginFork = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  return {
    /** Fails when settings cannot be read: peers take a missing login as an unlink. */
    current: settings.getSettings.pipe(Effect.map((value) => linked(value.githubLoginFork))),
    /** The login after each later settings change, only when it changed. */
    changes: settings.subscribeChanges.pipe(
      Effect.map((stream) =>
        stream.pipe(
          Stream.map((value) => linked(value.githubLoginFork)),
          Stream.changes,
        ),
      ),
    ),
  };
});
