// Fork-only (colleague-collab): several extra servers for one scenario, and saving two servers as
// colleagues through the same calls the app makes when someone accepts a colleague invite.
import {
  AuthAccessTokenType,
  AuthEnvironmentBootstrapTokenType,
  AuthTokenExchangeGrantType,
} from "@t3tools/contracts/auth";
import { COLLEAGUE_INVITE_LINK_PARAM } from "@t3tools/contracts/collaborator.fork";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { resolveRemotePairingTarget } from "@t3tools/shared/remote";
import * as NetService from "@t3tools/shared/Net";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import { APP_DIR } from "../e2e.config.ts";
import { ScenarioError } from "./shell.ts";
import { prepareHome, SCENARIO_MACHINE_ENV, start } from "./start-app.ts";
import { environmentId, rpcClient, runPromise } from "./t3.ts";
import { rpcClientAsFork } from "./t3.fork.ts";

/** One server a colleague runs: its T3 home, where it answers, and its owner's name. */
export interface ColleagueServerFork {
  readonly home: string;
  readonly origin: string;
  readonly name: string;
}

/**
 * Mirrors `runSecondServer` in `second-server.ts`, on `home`. `--dev-url` is the server itself, so
 * colleague links name it, unless `linkOrigin` stands in front of it; the web app's origin goes in
 * `T3CODE_DEV_ALLOWED_ORIGINS`.
 */
const runServerFork = Effect.fn("scenario.serverFork")(function* (
  devUrl: string,
  home: string,
  { label, linkOrigin }: ServerOwnerFork,
  ready: (host: string) => void,
) {
  const path = yield* Path.Path;
  const node = yield* HostProcess.ExecutablePath;
  const hostEnvironment = yield* HostProcess.Environment;
  const port = yield* (yield* NetService.NetService).reserveLoopbackPort();
  const host = `http://127.0.0.1:${port}`;
  yield* prepareHome(home);
  const token = yield* Deferred.make<void>();
  const server = yield* start({
    cwd: APP_DIR,
    command: node,
    args: [
      "apps/server/src/bin.ts",
      "serve",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--base-dir",
      home,
      "--dev-url",
      linkOrigin ?? host,
    ],
    env: {
      PATH: `${path.join(home, "bin")}:${hostEnvironment.PATH ?? ""}`,
      HOME: hostEnvironment.HOME,
      T3CODE_DEV_ALLOWED_ORIGINS: new URL(devUrl).origin,
      T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "0",
      ...SCENARIO_MACHINE_ENV,
      ...(label === undefined ? {} : { T3CODE_ENVIRONMENT_LABEL: label }),
    },
    onLine: (line) =>
      /^Token:\s*\S/.test(line) ? Deferred.succeed(token, undefined) : Effect.void,
  });
  const exited = server.exitCode.pipe(
    Effect.flatMap(
      (code) => new ScenarioError({ message: `${home} exited with code ${code} at startup.` }),
    ),
  );
  yield* Effect.raceFirst(Deferred.await(token), exited);
  yield* Effect.raceFirst(replayListedFork(home, host), exited);
  ready(host);
  return yield* Effect.never;
});

/** Mirrors `replayListed` in `second-server.ts`: waits until the replay agent lists recordings. */
const replayListedFork = Effect.fn("scenario.serverFork.replayListed")(function* (
  home: string,
  host: string,
) {
  const client = yield* rpcClient(home, host);
  yield* client["server.getConfig"]({}).pipe(
    Effect.filterOrFail(
      ({ providers }) =>
        providers.some(
          (provider) =>
            provider.instanceId === "devReplay" &&
            provider.models.some((model) => model.slug !== "default"),
        ),
      () => new ScenarioError({ message: `${home}'s replay agent lists no recordings.` }),
    ),
    Effect.retry({
      schedule: Schedule.spaced("250 millis"),
      times: 120,
      while: (error) => error._tag === "ScenarioError",
    }),
  );
}, Effect.scoped);

interface ServerOwnerFork {
  readonly name: string;
  readonly label?: string;
  readonly linkOrigin?: string;
}

/** Starts one server per owner name, each on its own T3 home, for the web app at `devUrl`. */
export async function startServersFork(devUrl: string, owners: ReadonlyArray<ServerOwnerFork>) {
  const started = owners.map((owner) => ({
    owner,
    ready: Promise.withResolvers<ColleagueServerFork>(),
  }));
  const fiber = Effect.runFork(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      // Fresh per batch, removed once its servers stop: no other batch or fixture shares it.
      const homes = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
        prefix: "t3-colleagues-",
      });
      yield* Effect.forEach(
        started,
        ({ owner, ready }, index) => {
          const home = path.join(homes, String(index));
          return runServerFork(devUrl, home, owner, (origin) =>
            ready.resolve({ name: owner.name, home, origin }),
          );
        },
        { concurrency: "unbounded", discard: true },
      );
    }).pipe(Effect.scoped, Effect.provide([NodeServices.layer, NetService.layer])),
  );
  fiber.addObserver((exit) => {
    const error = Exit.isFailure(exit) ? Cause.squash(exit.cause) : new Error("Servers stopped.");
    for (const { ready } of started) ready.reject(error);
  });
  const stop = () => Effect.runPromise(Fiber.interrupt(fiber)).then(() => undefined);
  try {
    const servers = await Promise.all(started.map(({ ready }) => ready.promise));
    return { servers, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

/** As the app does, pairs with the server a share link names: its origin and the session's bearer. */
export const pairWithLinkFork = Effect.fn("scenario.pairWithLinkFork")(function* (
  pairingUrl: string,
) {
  const { credential, httpBaseUrl } = resolveRemotePairingTarget({ pairingUrl });
  const target = new URL(httpBaseUrl).origin;
  const auth = yield* HttpApiClient.make(EnvironmentHttpApi, { baseUrl: target });
  const session = yield* auth.auth.token({
    headers: {},
    payload: {
      grant_type: AuthTokenExchangeGrantType,
      subject_token: credential,
      subject_token_type: AuthEnvironmentBootstrapTokenType,
      requested_token_type: AuthAccessTokenType,
    },
  });
  return { target, token: session.access_token };
});

/**
 * `accepter` accepts `sharer`'s colleague invite link, as the app does: invite, save, and connect.
 * Each side's subject for the other is what `colleague.shareThreadFork` there takes;
 * `tokenAtSharer` signs in at the sharer as the accepter. `remove` undoes both sides and names.
 */
export async function makeColleaguesFork(
  sharer: ColleagueServerFork,
  accepter: ColleagueServerFork,
) {
  const sides = [sharer, accepter];
  const priorNames = await runPromise(
    Effect.forEach(sides, (side) =>
      Effect.gen(function* () {
        const client = yield* rpcClient(side.home, side.origin);
        return (yield* client["server.getSettings"]({})).displayNameFork;
      }).pipe(Effect.scoped),
    ),
  );
  // The web app's server holds every scenario's state: a name left set leaks into the next one.
  const restoreNames = () =>
    runPromise(
      // Every side, even when another is offline.
      Effect.validate(
        sides,
        (side, index) =>
          Effect.gen(function* () {
            const client = yield* rpcClient(side.home, side.origin);
            yield* client["server.updateSettings"]({
              patch: { displayNameFork: priorNames[index] ?? "" },
            });
          }).pipe(Effect.scoped),
        { discard: true },
      ),
    );
  // A failed restore never hides the failure that came first.
  const restoreAfter = (error: unknown) =>
    restoreNames().then(
      () => Promise.reject(error),
      (restoreError: unknown) => {
        const errors = [error].concat(restoreError);
        // Test reports print only the message, never the nested errors.
        const detail = errors.map((cause) =>
          cause instanceof Error ? cause.message : String(cause),
        );
        return Promise.reject(
          new AggregateError(
            errors,
            `${detail[0]}; restoring names failed too: ${detail.slice(1).join("; ")}`,
          ),
        );
      },
    );
  const subjects = await runPromise(
    Effect.gen(function* () {
      const host = yield* rpcClient(sharer.home, sharer.origin);
      const own = yield* rpcClient(accepter.home, accepter.origin);
      // Unset, each side goes by the machine's git user.name.
      yield* host["server.updateSettings"]({ patch: { displayNameFork: sharer.name } });
      yield* own["server.updateSettings"]({ patch: { displayNameFork: accepter.name } });
      const { pairingUrl } = yield* host["colleague.inviteLinkFork"]({
        name: accepter.name,
        linkBaseUrl: sharer.origin,
      });
      const invite = new URL(pairingUrl).searchParams.get(COLLEAGUE_INVITE_LINK_PARAM);
      if (!invite) return yield* new ScenarioError({ message: `No invite in ${pairingUrl}` });
      const { target, token } = yield* pairWithLinkFork(pairingUrl);
      const asInvited = yield* rpcClientAsFork(target, token);
      // Step 1's grant id stays with this side's server, as the app keeps it.
      const { grantId, ...grant } = yield* own["colleague.inviteFork"]({
        environmentId: EnvironmentId.make(yield* environmentId(target)),
        name: sharer.name,
        linkBaseUrl: accepter.origin,
      });
      const saved = yield* asInvited["colleague.saveFork"]({
        grant,
        invite,
        linkBaseUrl: target,
      });
      if (saved.returnReachable === false) {
        return yield* new ScenarioError({
          message: `${sharer.name} cannot reach ${accepter.origin}`,
        });
      }
      yield* own["colleague.connectFork"]({
        subject: grant.subject,
        name: saved.name ?? sharer.name,
        grant: saved,
        ...(grantId === undefined ? {} : { grantId }),
      });
      return { atSharer: saved.subject, atAccepter: grant.subject, tokenAtSharer: token };
    }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer)),
  ).catch(restoreAfter);
  return {
    ...subjects,
    remove: () =>
      runPromise(
        Effect.gen(function* () {
          const own = yield* rpcClient(accepter.home, accepter.origin);
          yield* own["colleague.removeFork"]({ subject: subjects.atAccepter });
        }).pipe(Effect.scoped),
      ).then(restoreNames, restoreAfter),
  };
}
