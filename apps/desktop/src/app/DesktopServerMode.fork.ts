// Fork: the app can manage this machine's server as the always-on background service, sharing the
// app's T3 home, instead of running it in-process. Same-home trust: the app's user owns the home's
// database, so the bundled CLI mints a pairing token that the app exchanges as the desktop client.
import {
  bootstrapRemoteBearerSession,
  fetchRemoteSessionState,
} from "@t3tools/client-runtime/authorization";
import {
  PRIMARY_LOCAL_ENVIRONMENT_ID,
  type DesktopEnvironmentBootstrap,
} from "@t3tools/contracts/ipc";
import type { DesktopServerModeFork } from "@t3tools/contracts/serverMode.fork";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { forkRuntimeEntryName } from "@t3tools/shared/cliLauncherName.fork";
import { SERVER_MODE_FILE_FORK } from "@t3tools/shared/desktopSocket.fork";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";

import * as DesktopHomeOwner from "../backend/DesktopHomeOwner.ts";
import * as DesktopServerExposure from "../backend/DesktopServerExposure.ts";
import * as DesktopCliShim from "./DesktopCliShim.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import { makeComponentLogger } from "./DesktopObservability.ts";
import * as DesktopServiceLinkFork from "./DesktopServiceLink.fork.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";

const { logInfo, logWarning } = makeComponentLogger("desktop-server-mode-fork");

const SERVICE_READY_TIMEOUT = Duration.minutes(3);
const SERVICE_READY_POLL = Duration.millis(500);
// The client the app's own server's session carries, so authorized clients show the desktop app.
const DESKTOP_CLIENT = { label: "T3 Code Desktop", deviceType: "desktop" } as const;
const SUPERVISE_POLL = Duration.seconds(5);
// Past systemd's own restart (RestartSec=5) and a slow start, so the app steps in only for a
// service that stays down.
const SUPERVISE_DOWN_CHECKS = 12;

// The launcher's state: a pending update means it is backing up or swapping versions, not down.
const decodeServiceState = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      update: Schema.optional(Schema.NullOr(Schema.Struct({ status: Schema.String }))),
    }),
  ),
);
const decodePairing = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ credential: Schema.String })),
);
// The fields of `rsicode status --json` the app reads.
const decodeStatus = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      service: Schema.Struct({
        installed: Schema.Boolean,
        installedVersion: Schema.NullOr(Schema.String),
        otherBaseDir: Schema.NullOr(Schema.String),
      }),
      lan: Schema.Struct({ enabled: Schema.Boolean, hostOverride: Schema.NullOr(Schema.String) }),
    }),
  ),
);

export class DesktopServerModeErrorFork extends Schema.TaggedError<DesktopServerModeErrorFork>()(
  "DesktopServerModeErrorFork",
  {
    message: Schema.String,
    // Bounded, for logs: the CLI subcommand that failed and its exit code.
    step: Schema.optional(Schema.String),
    exitCode: Schema.optional(Schema.Number),
  },
) {}
const failedStep = (error: DesktopServerModeErrorFork) => ({
  step: error.step ?? null,
  exitCode: error.exitCode ?? null,
});

export class DesktopServerModeServiceFork extends Context.Service<
  DesktopServerModeServiceFork,
  {
    readonly state: Effect.Effect<{
      readonly mode: DesktopServerModeFork;
      readonly error: string | null;
    }>;
    readonly setMode: (
      mode: DesktopServerModeFork,
    ) => Effect.Effect<void, DesktopServerModeErrorFork>;
    readonly startService: (
      lan: boolean,
    ) => Effect.Effect<Option.Option<{ url: URL; port: number; lan: boolean }>>;
    readonly checkService: (
      onMoved: (port: number) => Effect.Effect<void>,
      onNewSession: Effect.Effect<void>,
    ) => Effect.Effect<void>;
    readonly serviceUrl: Effect.Effect<Option.Option<URL>>;
    readonly bearerToken: Effect.Effect<Option.Option<string>>;
    readonly adopt: Effect.Effect<Option.Option<boolean>>;
  }
>()("@t3tools/desktop/app/DesktopServerMode.fork/DesktopServerModeServiceFork") {}

export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const httpClient = yield* HttpClient.HttpClient;
  const modePath = environment.path.join(environment.stateDir, SERVER_MODE_FILE_FORK);
  const sessionPath = environment.path.join(environment.stateDir, "service-session.fork");
  // The CLI's bot session, the sign-in before desktop sessions and under a local-only policy.
  const botTokenPath = environment.path.join(environment.stateDir, "service-token.fork");
  const serviceRef = yield* Ref.make(Option.none<URL>());
  const errorRef = yield* Ref.make<string | null>(null);
  const tokenRef = yield* Ref.make(Option.none<string>());

  const homeContext = yield* Effect.context<
    FileSystem.FileSystem | Path.Path | DesktopEnvironment.DesktopEnvironment
  >();
  // The lock proves the record's server is alive; a live PID alone may be reused.
  const runningService = Effect.gen(function* () {
    if (!(yield* DesktopHomeOwner.isHomeOwnershipLockedFork())) return Option.none();
    const owner = yield* DesktopHomeOwner.readLiveHomeOwner();
    return Option.filter(owner, (record) => record.serviceManaged === true);
  }).pipe(Effect.provideContext(homeContext));

  const readMode = fs.readFileString(modePath).pipe(
    Effect.map((text) => (text.trim() === "service" ? ("service" as const) : ("app" as const))),
    Effect.orElseSucceed(() => "app" as const),
  );

  // The shim runs this app's bundled CLI from a stable path; the service pins its own runtime.
  const appCli = DesktopCliShim.install.pipe(
    Effect.provideContext(homeContext),
    Effect.flatMap(
      Option.match({
        onSome: Effect.succeed,
        onNone: () =>
          Effect.fail(
            new DesktopServerModeErrorFork({
              message: "The background service needs an installed build of the app.",
            }),
          ),
      }),
    ),
  );
  // A version's own runtime, so the home's database is never opened by another version.
  const runtimeCli = (version: string) =>
    path.join(
      environment.baseDir,
      "runtime",
      "versions",
      version,
      forkRuntimeEntryName(version, environment.platform),
    );
  const runCli = Effect.fn("DesktopServerModeFork.runCli")(
    function* (args: ReadonlyArray<string>, cli: string) {
      const handle = yield* spawner.spawn(
        ChildProcess.make(cli, [...args, "--base-dir", environment.baseDir], {
          stdin: "ignore",
        }),
      );
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
          handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
          handle.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      // stderr is the CLI's own reason for the user; stdout may hold an issued token.
      if (exitCode !== 0) {
        return yield* new DesktopServerModeErrorFork({
          message: stderr.trim() || `${args[0]} exited with ${exitCode}`,
          step: args.slice(0, 2).join(" "),
          exitCode,
        });
      }
      return stdout;
    },
    Effect.scoped,
    Effect.catchTags({
      PlatformError: (cause) =>
        Effect.fail(new DesktopServerModeErrorFork({ message: cause.message })),
    }),
  );

  // The one detector: an installed unit for this home (stopped or starting too), or a running
  // service. Network access comes from the CLI, which parses service.env as the server does.
  // An unreadable status fails: unknown, so callers keep the saved choice.
  const findService = Effect.gen(function* () {
    // No installed build, so nothing can have set up a service. Windows: the app cannot spawn
    // its `.cmd` launcher without a shell, so it never manages a service there.
    if (!environment.isPackaged || environment.platform === "win32") return Option.none();
    const status = yield* runCli(["status", "--json"], yield* appCli).pipe(
      Effect.flatMap((text) =>
        decodeStatus(text).pipe(
          Effect.mapError((cause) => new DesktopServerModeErrorFork({ message: cause.message })),
        ),
      ),
    );
    const unit = status.service.installed && status.service.otherBaseDir === null;
    if (!unit && Option.isNone(yield* runningService)) return Option.none();
    const { lan } = status;
    return Option.some({
      installedVersion: unit
        ? Option.fromNullishOr(status.service.installedVersion)
        : Option.none(),
      lan: lan.hostOverride === null ? lan.enabled : !isLocalLoopbackHost(lan.hostOverride),
    });
  }).pipe(Effect.withSpan("DesktopServerModeFork.findService"));

  // Polls the lock, so a restart's old record never counts.
  const awaitService = Effect.gen(function* () {
    while (true) {
      const record = yield* runningService;
      if (Option.isSome(record)) return record.value;
      yield* Effect.sleep(SERVICE_READY_POLL);
    }
  }).pipe(
    Effect.timeoutOrElse({
      duration: SERVICE_READY_TIMEOUT,
      orElse: () =>
        Effect.fail(new DesktopServerModeErrorFork({ message: "The service did not start." })),
    }),
    Effect.withSpan("DesktopServerModeFork.awaitService"),
  );

  // None when the service does not answer in time.
  const readSession = (url: URL, token: string) =>
    fetchRemoteSessionState({ httpBaseUrl: url.href, bearerToken: token }).pipe(
      Effect.provideService(HttpClient.HttpClient, httpClient),
      Effect.option,
      Effect.withSpan("DesktopServerModeFork.readSession"),
    );
  const sessionAccepted = (url: URL, token: string) =>
    readSession(url, token).pipe(Effect.map(Option.map((session) => session.authenticated)));
  const isAccepted = (url: URL, token: string) =>
    sessionAccepted(url, token).pipe(Effect.map(Option.getOrElse(() => false)));

  const readSaved = (file: string) =>
    fs.readFileString(file).pipe(
      Effect.map((text) => text.trim()),
      Effect.orElseSucceed(() => ""),
    );
  const save = (file: string, token: string) =>
    fs
      .writeFileString(file, token, { mode: 0o600 })
      .pipe(Effect.mapError((cause) => new DesktopServerModeErrorFork({ message: String(cause) })));

  // A one-time pairing token, exchanged as the app's own server's sign-in is.
  const desktopSession = Effect.fn("DesktopServerModeFork.desktopSession")(function* (
    url: URL,
    cli: string,
  ) {
    const args = ["auth", "pairing", "create", "--label", DESKTOP_CLIENT.label, "--json"];
    const { credential } = yield* runCli(args, cli).pipe(Effect.flatMap(decodePairing));
    const session = yield* bootstrapRemoteBearerSession({
      httpBaseUrl: url.href,
      credential,
      clientMetadata: DESKTOP_CLIENT,
    }).pipe(Effect.provideService(HttpClient.HttpClient, httpClient));
    return session.access_token;
  });

  // Once the app signs in as the desktop, its old bot session goes; a failure retries next time.
  const retireBotSession = Effect.fn("DesktopServerModeFork.retireBotSession")(function* (
    url: URL,
    cli: string,
  ) {
    const bot = yield* readSaved(botTokenPath);
    if (bot === "") return;
    // Unanswered, the file stays for the next launch to try again.
    const session = yield* readSession(url, bot);
    if (Option.isNone(session)) return;
    if (session.value.authenticated) {
      if (session.value.sessionId === undefined) return;
      yield* runCli(["auth", "session", "revoke", session.value.sessionId], cli);
    }
    yield* fs.remove(botTokenPath);
  });

  // Reuses the saved session while the service accepts it, so launches do not pile up sessions.
  // A local-only policy refuses pairing tokens, so there the app keeps the CLI's session.
  const signIn = Effect.fn("DesktopServerModeFork.signIn")(function* (
    url: URL,
    version: string | undefined,
  ) {
    const saved = yield* readSaved(sessionPath);
    const cli = version === undefined ? undefined : runtimeCli(version);
    const reuse = saved !== "" && (yield* isAccepted(url, saved));
    const desktop = reuse
      ? Option.some(saved)
      : cli === undefined
        ? Option.none<string>()
        : yield* desktopSession(url, cli).pipe(
            Effect.tapError((error) =>
              logWarning("desktop sign-in refused; using the CLI's session", {
                error: error._tag,
              }),
            ),
            Effect.option,
          );
    if (Option.isSome(desktop) && (reuse || (yield* isAccepted(url, desktop.value)))) {
      // Unsaved, it still serves this launch; the bot session stays as the next launch's fallback.
      const kept =
        reuse ||
        (yield* save(sessionPath, desktop.value).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        ));
      if (kept && cli !== undefined) yield* Effect.ignore(retireBotSession(url, cli));
      return desktop.value;
    }
    const bot = yield* readSaved(botTokenPath);
    if (bot !== "" && (yield* isAccepted(url, bot))) return bot;
    if (cli === undefined) {
      return yield* new DesktopServerModeErrorFork({ message: "The service has no version." });
    }
    const args = ["auth", "session", "issue", "--label", "Desktop app", "--token-only"];
    const token = (yield* runCli(args, cli)).trim();
    if (!(yield* isAccepted(url, token))) {
      return yield* new DesktopServerModeErrorFork({
        message: "The service did not accept the app's sign-in.",
      });
    }
    yield* save(botTokenPath, token);
    return token;
  });

  const startService = Effect.fn("DesktopServerModeFork.startService")(
    function* (lan: boolean) {
      // Every launch: `service install` installs, or updates after an app update, and is a no-op when
      // current; `up` then applies the app's network access, restarting only when that changed.
      const app = yield* appCli;
      const cli = yield* runCli(["service", "install"], app).pipe(
        Effect.as(app),
        // Refused (a newer version, a server update still pending) or failed: a service still
        // installed for this home keeps its own version and runs `up`; the next launch retries.
        Effect.catch((failure) =>
          findService.pipe(
            Effect.flatMap((found) =>
              Option.match(
                Option.flatMap(found, (service) => service.installedVersion),
                {
                  onSome: (version) =>
                    logWarning("service install failed; keeping the installed service", {
                      error: failure.message,
                      version,
                    }).pipe(Effect.as(runtimeCli(version))),
                  onNone: () => Effect.fail(failure),
                },
              ),
            ),
          ),
        ),
      );
      // An install restarts the service, which migrates the database as it starts; `up` opens it
      // too, and fails on a schema it may not migrate while the service owns the home.
      // After a failed install the service may be stopped, and `up` is what restarts it.
      if (cli === app) yield* awaitService;
      yield* runCli(["up", lan ? "--lan" : "--no-lan"], cli);
      const record = yield* awaitService;
      const url = new URL(`http://127.0.0.1:${record.port}`);
      const token = yield* signIn(url, record.serverVersion);
      const bound = yield* findService.pipe(
        Effect.map(Option.map((service) => service.lan)),
        Effect.orElseSucceed(() => Option.none<boolean>()),
      );
      yield* Ref.set(tokenRef, Option.some(token));
      yield* Ref.set(serviceRef, Option.some(url));
      yield* logInfo("using the background service", { url: url.href });
      return Option.some({
        url,
        port: record.port,
        lan: Option.getOrElse(bound, () => lan),
      });
    },
    // Removed, so it releases the home the app's own server needs; the next launch tries again.
    Effect.catch((error) =>
      Effect.gen(function* () {
        yield* Ref.set(errorRef, error.message);
        yield* logWarning("background service unavailable; running the server in the app", {
          error: error.message,
        });
        yield* Effect.ignore(
          appCli.pipe(Effect.flatMap((cli) => runCli(["service", "uninstall"], cli))),
        );
        return Option.none<{ url: URL; port: number; lan: boolean }>();
      }),
    ),
  );

  const updatePending = fs
    .readFileString(path.join(environment.baseDir, "runtime", "service-state.json"))
    .pipe(
      Effect.flatMap(decodeServiceState),
      Effect.map((state) => state.update?.status === "pending"),
      Effect.orElseSucceed(() => false),
    );

  // Recovery never acts after the service is turned off.
  const modeLock = yield* Semaphore.make(1);
  const downChecksRef = yield* Ref.make(0);
  // Checks to skip after a failed sign-in, so a refusing service does not pile up sessions.
  const signInWaitRef = yield* Ref.make(0);
  const whileService = <A, E>(effect: Effect.Effect<A, E>) =>
    modeLock.withPermit(
      Effect.flatMap(readMode, (mode) =>
        mode === "service" ? Effect.asVoid(effect) : Effect.void,
      ),
    );

  // The app's own server restarts with the app's backoff; the service restarts itself, so the
  // app restarts only a unit for this home that stays down, and never reinstalls a removed one.
  // A moved port updates the URL, which the window reads; a new session needs a reload.
  const checkService = Effect.fn("DesktopServerModeFork.checkService")(function* (
    onMoved: (port: number) => Effect.Effect<void>,
    onNewSession: Effect.Effect<void>,
  ) {
    const url = yield* Ref.get(serviceRef);
    const token = yield* Ref.get(tokenRef);
    if (Option.isNone(url) || Option.isNone(token)) return;
    const record = yield* runningService;
    if (Option.isNone(record)) {
      // A held lock with no record yet is a server still starting, such as a long database reclaim.
      if (
        yield* DesktopHomeOwner.isHomeOwnershipLockedFork().pipe(Effect.provideContext(homeContext))
      ) {
        return yield* Ref.set(downChecksRef, 0);
      }
      const downChecks = yield* Ref.updateAndGet(downChecksRef, (n) => n + 1);
      if (downChecks < SUPERVISE_DOWN_CHECKS) return;
      yield* Ref.set(downChecksRef, 0);
      return yield* whileService(
        Effect.gen(function* () {
          const version = Option.flatMap(yield* findService, (found) => found.installedVersion);
          if (Option.isNone(version) || (yield* updatePending)) return;
          yield* logWarning("background service stayed down; restarting it");
          yield* runCli(["service", "restart"], runtimeCli(version.value));
        }),
      ).pipe(
        Effect.catch((error) => logWarning("background service restart failed", failedStep(error))),
      );
    }
    yield* Ref.set(downChecksRef, 0);
    const current = new URL(`http://127.0.0.1:${record.value.port}`);
    const moved = current.href !== url.value.href;
    // Published only once it answers, so the window never drops the environment to a dead URL.
    const accepted = yield* sessionAccepted(current, token.value);
    if (Option.isNone(accepted) || (accepted.value && !moved)) return;
    if (
      !accepted.value &&
      (yield* Ref.getAndUpdate(signInWaitRef, (n) => Math.max(0, n - 1))) > 0
    ) {
      return;
    }
    yield* whileService(
      Effect.gen(function* () {
        const next = accepted.value
          ? token.value
          : yield* signIn(current, record.value.serverVersion);
        yield* Ref.set(tokenRef, Option.some(next));
        yield* Ref.set(serviceRef, Option.some(current));
        if (moved) {
          yield* logInfo("background service moved", { url: current.href });
          yield* onMoved(record.value.port);
        }
        if (next !== token.value) yield* onNewSession;
      }),
    ).pipe(
      Effect.catch((error) =>
        Ref.set(signInWaitRef, SUPERVISE_DOWN_CHECKS).pipe(
          Effect.andThen(logWarning("background service sign-in failed", failedStep(error))),
        ),
      ),
    );
  });

  // Unsaved, a service already set up for this home is adopted with its network access.
  const adopt = Effect.gen(function* () {
    if (yield* fs.exists(modePath).pipe(Effect.orElseSucceed(() => true))) return Option.none();
    const found = yield* findService.pipe(Effect.orElseSucceed(() => Option.none()));
    return Option.map(found, (service) => service.lan);
  }).pipe(Effect.withSpan("DesktopServerModeFork.adopt"));

  const setMode = Effect.fn("DesktopServerModeFork.setMode")(function* (
    mode: DesktopServerModeFork,
  ) {
    // Removed, not stopped: an enabled unit returns at login and holds the home the app's server needs.
    if (mode === "app" && Option.isSome(yield* findService)) {
      yield* runCli(["service", "uninstall"], yield* appCli);
    }
    yield* fs
      .writeFileString(modePath, mode)
      .pipe(Effect.mapError((cause) => new DesktopServerModeErrorFork({ message: String(cause) })));
  }, modeLock.withPermit);

  return DesktopServerModeServiceFork.of({
    state: Effect.all({ mode: readMode, error: Ref.get(errorRef) }),
    setMode,
    startService,
    checkService,
    serviceUrl: Ref.get(serviceRef),
    bearerToken: Ref.get(tokenRef),
    adopt,
  });
});

// Optional, so upstream tests that build these services without the fork layer still run.
const withService = <A, E, R>(
  use: (service: DesktopServerModeServiceFork["Service"]) => Effect.Effect<A, E, R>,
  fallback: Effect.Effect<A>,
) =>
  Effect.serviceOption(DesktopServerModeServiceFork).pipe(
    Effect.flatMap(Option.match({ onNone: () => fallback, onSome: use })),
  );

/** The fork has no local-environment switch, so a saved upstream "off" is cleared. */
export const keepLocalEnvironmentOn = withService(
  () =>
    Effect.gen(function* () {
      const settings = yield* DesktopAppSettings.DesktopAppSettings;
      yield* Effect.ignore(settings.setLocalEnvironmentEnabled(true));
    }),
  Effect.void,
);

const exposureMode = (lan: boolean) => (lan ? "network-accessible" : "local-only");

/** Service mode at startup: starts the service and opens the window on it. False runs the app's server. */
export const startAsPrimary = withService(
  (s) =>
    Effect.gen(function* () {
      const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
      const adoptedLan = yield* s.adopt;
      if (Option.isSome(adoptedLan)) {
        yield* appSettings
          .setServerExposureMode(exposureMode(adoptedLan.value))
          .pipe(Effect.andThen(s.setMode("service")), Effect.ignore);
      }
      if ((yield* s.state).mode !== "service") return false;
      const desktopWindow = yield* DesktopWindow.DesktopWindow;
      yield* desktopWindow.showConnectingSplash;
      const settings = yield* appSettings.get;
      const service = yield* s.startService(settings.serverExposureMode === "network-accessible");
      if (Option.isNone(service)) return false;
      // The service's real bind, which a T3CODE_HOST in service.env can override.
      const exposure = exposureMode(service.value.lan);
      if (exposure !== settings.serverExposureMode) {
        yield* Effect.ignore(appSettings.setServerExposureMode(exposure));
      }
      const serverExposure = yield* DesktopServerExposure.DesktopServerExposure;
      yield* serverExposure.configureFromSettings({ port: service.value.port });
      yield* desktopWindow.handleBackendReady(service.value.url);
      // A spawned server gets the app's channels as fds; the service takes them on sockets.
      const { stateDir } = yield* DesktopEnvironment.DesktopEnvironment;
      yield* DesktopServiceLinkFork.linkAll(stateDir).pipe(Effect.forkScoped);
      // The window reads the service's URL on its own; its bearer only on a reload.
      const onMoved = (port: number) =>
        Effect.asVoid(serverExposure.configureFromSettings({ port }));
      yield* Effect.forkScoped(
        s
          .checkService(onMoved, desktopWindow.runMainContentsCommand("reload"))
          .pipe(Effect.repeat(Schedule.spaced(SUPERVISE_POLL))),
      );
      return true;
    }),
  Effect.succeed(false),
);
/** The app's verified bearer for the service, when this launch uses it. */
export const serviceBearerToken = withService((s) => s.bearerToken, Effect.succeedNone);
export const serverModeState = withService(
  (s) => s.state,
  Effect.succeed({ mode: "app" as DesktopServerModeFork, error: null }),
);
export const chooseMode = (mode: DesktopServerModeFork) =>
  withService((s) => s.setMode(mode), Effect.die("no server mode service"));

/** The service as this app's primary environment, "This machine"; the label comes from its descriptor. */
export const primaryBootstrap = Effect.gen(function* () {
  const url = yield* withService((s) => s.serviceUrl, Effect.succeedNone);
  if (Option.isNone(url)) return [];
  return [
    {
      id: PRIMARY_LOCAL_ENVIRONMENT_ID,
      label: "",
      runningDistro: null,
      httpBaseUrl: url.value.href,
      wsBaseUrl: url.value.href.replace(/^http:/, "ws:"),
    } satisfies DesktopEnvironmentBootstrap,
  ];
});

export const layer = Layer.effect(DesktopServerModeServiceFork, make);
