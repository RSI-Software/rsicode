import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopServerMode from "./DesktopServerMode.fork.ts";

const VERSION = "0.1.16-rsi-nightly.20261208.22";

// `running` holds the home's lock, as a running service does; `unit` is a unit for this home.
interface Setup {
  readonly mode?: "app" | "service";
  readonly running?: boolean;
  readonly unit?: boolean;
  readonly lan?: boolean;
  readonly failing?: ReadonlyArray<string>;
  readonly accepts?: (token: string) => boolean;
  readonly appVersion?: string;
  readonly platform?: string;
  readonly restarts?: boolean;
}

const statusJson = ({ unit = false, lan = false }: Setup) =>
  JSON.stringify({
    service: { installed: unit, installedVersion: unit ? VERSION : null, otherBaseDir: null },
    lan: { enabled: lan, hostOverride: null },
  });

const serverModeIn = (setup: Setup) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const fs = yield* FileSystem.FileSystem;
    const baseDir = yield* fs.makeTempDirectoryScoped();
    const stateDir = path.join(baseDir, "userdata");
    yield* fs.makeDirectory(stateDir, { recursive: true });
    const calls: Array<ReadonlyArray<string>> = [];
    const record = path.join(stateDir, "server-runtime.json");
    const installed = yield* Deferred.make<void>();
    const upCalled = yield* Deferred.make<void>();
    const started = fs.rename(`${record}.starting`, record);
    const spawner = ChildProcessSpawner.make((command) =>
      Effect.gen(function* () {
        const { command: cli, args } = command as unknown as {
          readonly command: string;
          readonly args: ReadonlyArray<string>;
        };
        calls.push([cli, ...args.slice(0, -2)]);
        if (args[0] === "up") yield* Deferred.succeed(upCalled, undefined);
        // The installed service is still starting, and migrating the database, until `started`.
        if (setup.restarts && args[0] === "service" && args[1] === "install") {
          yield* fs.rename(record, `${record}.starting`);
          yield* Deferred.succeed(installed, undefined);
        }
        const failing = [args[0]!, `${args[0]} ${args[1]}`];
        // `up` cannot migrate the database while a starting service owns the home.
        const starting = setup.restarts && args[0] === "up" && !(yield* fs.exists(record));
        const exitCode = starting || failing.some((name) => setup.failing?.includes(name)) ? 1 : 0;
        const stdout =
          args[1] === "pairing"
            ? JSON.stringify({ credential: `pairing-${calls.length}` })
            : args[0] === "auth"
              ? `issued-${calls.length}\n`
              : args[0] === "status"
                ? statusJson(setup)
                : "";
        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(exitCode)),
          exitStatus: Effect.succeed({
            _tag: "Exited",
            code: ChildProcessSpawner.ExitCode(exitCode),
          }),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: Stream.make(new TextEncoder().encode(stdout)),
          stderr: Stream.make(new TextEncoder().encode(exitCode === 0 ? "" : `${args[0]} refused`)),
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        });
      }).pipe(Effect.orDie),
    );
    const accepts = setup.accepts ?? ((token: string) => token === "saved");
    // The client each pairing token was exchanged as, as the server records it.
    const exchanges: Array<Record<string, string>> = [];
    const service = HttpClient.make((request) =>
      Effect.sync(() => {
        if (!request.url.endsWith("/oauth/token")) {
          const token = request.headers.authorization?.replace("Bearer ", "") ?? "";
          return HttpClientResponse.fromWeb(
            request,
            Response.json({
              authenticated: accepts(token),
              sessionId: `session-of-${token}`,
              auth: {
                policy: "loopback-browser",
                bootstrapMethods: ["one-time-token"],
                sessionMethods: ["bearer-access-token"],
                sessionCookieName: "t3_session",
              },
            }),
          );
        }
        const body = request.body as unknown as { readonly body: Uint8Array };
        const form = new URLSearchParams(new TextDecoder().decode(body.body));
        exchanges.push(Object.fromEntries(form));
        return HttpClientResponse.fromWeb(
          request,
          Response.json({
            access_token: `issued-from-${form.get("subject_token")}`,
            issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
            token_type: "Bearer",
            expires_in: 3600,
            scope: "standard",
          }),
        );
      }),
    );
    const environment = DesktopEnvironment.DesktopEnvironment.of({
      path,
      platform: setup.platform ?? "linux",
      isPackaged: true,
      appVersion: setup.appVersion ?? "0.0.1",
      homeDirectory: baseDir,
      baseDir,
      stateDir,
      serverRoot: "/opt/RSI Code/resources/app.asar",
      appImagePath: Option.none(),
    } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]);
    if (setup.mode) yield* fs.writeFileString(path.join(stateDir, "server-mode.fork"), setup.mode);
    yield* fs.writeFileString(
      path.join(stateDir, "server-runtime.json"),
      JSON.stringify({
        pid: process.pid,
        port: 3773,
        serviceManaged: true,
        serverVersion: VERSION,
      }),
    );
    // Releasing the lock is the service stopping.
    let stopService = Effect.void;
    if (setup.running) {
      const lock = new NodeSqlite.DatabaseSync(path.join(stateDir, "server-owner.sqlite"));
      lock.exec("BEGIN EXCLUSIVE;");
      stopService = Effect.sync(() => lock.isOpen && lock.close());
      yield* Effect.addFinalizer(() => stopService);
    }
    const serverMode = yield* DesktopServerMode.make.pipe(
      Effect.provideService(DesktopEnvironment.DesktopEnvironment, environment),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(HttpClient.HttpClient, service),
    );
    // Read-only status probes are free to change; tests compare only the commands that act.
    const commands = () =>
      calls.map((call) => call.slice(1).join(" ")).filter((command) => command !== "status --json");
    return {
      serverMode,
      calls,
      commands,
      exchanges,
      baseDir,
      stateDir,
      stopService,
      installed: Deferred.await(installed),
      upCalled: Deferred.await(upCalled),
      started,
    };
  });

it.layer(NodeServices.layer)("DesktopServerModeFork", (it) => {
  it.effect("runs `up` with the app's network access and reuses an accepted session", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { serverMode, commands, stateDir } = yield* serverModeIn({
        mode: "service",
        running: true,
        unit: true,
        lan: true,
      });
      yield* fs.writeFileString(`${stateDir}/service-session.fork`, "saved\n");

      const started = yield* serverMode.startService(true);

      expect(commands()).toEqual(["service install", "up --lan"]);
      expect(Option.map(started, ({ url, port, lan }) => [url.href, port, lan])).toEqual(
        Option.some(["http://127.0.0.1:3773/", 3773, true]),
      );
      expect(yield* serverMode.bearerToken).toEqual(Option.some("saved"));
      expect(yield* serverMode.state).toEqual({ mode: "service", error: null });
    }),
  );

  it.effect("runs `up` once the service the install restarted is up", () =>
    Effect.gen(function* () {
      const { serverMode, commands, installed, started } = yield* serverModeIn({
        mode: "service",
        running: true,
        unit: true,
        restarts: true,
        accepts: () => true,
      });

      const starting = yield* Effect.forkChild(serverMode.startService(false));
      yield* installed;
      // Real time for an `up` that does not wait to run and fail; the app's own wait is test time.
      yield* TestClock.withLive(Effect.sleep("50 millis"));
      yield* started;
      yield* TestClock.adjust("1 second");
      expect(Option.isSome(yield* Fiber.join(starting))).toBe(true);
      expect(commands().slice(0, 2)).toEqual(["service install", "up --no-lan"]);
    }),
  );

  it.effect("after a failed install, this home's service keeps its own version and runs `up`", () =>
    Effect.gen(function* () {
      // A newer app's failed upgrade, say over a pending server update.
      const { serverMode, calls, commands, baseDir } = yield* serverModeIn({
        mode: "service",
        running: true,
        unit: true,
        failing: ["service"],
        accepts: () => true,
        appVersion: "9.0.0",
      });

      expect(Option.isSome(yield* serverMode.startService(false))).toBe(true);
      expect(calls.find((call) => call[1] === "up")).toEqual([
        `${baseDir}/runtime/versions/${VERSION}/rsicode`,
        "up",
        "--no-lan",
      ]);
      expect(commands()).not.toContain("service uninstall");
    }),
  );

  it.effect("after a failed install, `up` runs at once to restart a stopped service", () =>
    Effect.gen(function* () {
      const { serverMode, commands, upCalled } = yield* serverModeIn({
        mode: "service",
        unit: true,
        failing: ["service"],
      });

      const starting = yield* Effect.forkChild(serverMode.startService(false));
      // No service is up and test time stands still, so an `up` that waits never runs.
      yield* upCalled;
      expect(commands()).toEqual(["service install", "up --no-lan"]);
      yield* Fiber.interrupt(starting);
    }),
  );

  it.effect("a failed install with no service for this home shows why", () =>
    Effect.gen(function* () {
      const { serverMode, commands } = yield* serverModeIn({
        mode: "service",
        failing: ["service"],
      });

      expect(yield* serverMode.startService(false)).toEqual(Option.none());
      expect(commands()).not.toContain("up --no-lan");
      expect((yield* serverMode.state).error).toBe("service refused");
    }),
  );

  it.effect("a failed `up` or a refused sign-in removes the service and shows why", () =>
    Effect.gen(function* () {
      for (const setup of [{ failing: ["up"] }, { accepts: () => false }]) {
        const { serverMode, commands } = yield* serverModeIn({
          mode: "service",
          running: true,
          unit: true,
          ...setup,
        });

        expect(yield* serverMode.startService(false)).toEqual(Option.none());
        expect(commands().at(-1)).toBe("service uninstall");
        expect((yield* serverMode.state).error).not.toBeNull();
        expect(yield* serverMode.bearerToken).toEqual(Option.none());
      }
    }),
  );

  it.effect("signs in again as the desktop app and revokes the CLI's old session", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { serverMode, calls, commands, exchanges, baseDir, stateDir } = yield* serverModeIn({
        mode: "service",
        running: true,
        accepts: (token) => token === "bot" || token.startsWith("issued-from"),
      });
      yield* fs.writeFileString(`${stateDir}/service-session.fork`, "revoked");
      yield* fs.writeFileString(`${stateDir}/service-token.fork`, "bot");

      yield* serverMode.startService(false);

      expect(calls.filter((call) => call[1] === "auth").map((call) => call[0])).toEqual([
        `${baseDir}/runtime/versions/${VERSION}/rsicode`,
        `${baseDir}/runtime/versions/${VERSION}/rsicode`,
      ]);
      expect(commands().filter((command) => command.startsWith("auth"))).toEqual([
        "auth pairing create --label T3 Code Desktop --json",
        "auth session revoke session-of-bot",
      ]);
      // Signed in as the desktop app, as with the app's own server, never as the CLI's bot.
      expect(exchanges.map((form) => [form.client_label, form.client_device_type])).toEqual([
        ["T3 Code Desktop", "desktop"],
      ]);
      expect(Option.some(yield* fs.readFileString(`${stateDir}/service-session.fork`))).toEqual(
        yield* serverMode.bearerToken,
      );
      expect(yield* fs.exists(`${stateDir}/service-token.fork`)).toBe(false);
    }),
  );

  it.effect("a local-only policy keeps the CLI's session and the service", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { serverMode, commands, stateDir } = yield* serverModeIn({
        mode: "service",
        running: true,
        unit: true,
        failing: ["auth pairing"],
        accepts: (token) => token.startsWith("issued"),
      });

      expect(Option.isSome(yield* serverMode.startService(false))).toBe(true);
      expect(commands().filter((command) => command.startsWith("auth"))).toEqual([
        "auth pairing create --label T3 Code Desktop --json",
        "auth session issue --label Desktop app --token-only",
      ]);
      expect(commands()).not.toContain("service uninstall");
      expect(Option.some(yield* fs.readFileString(`${stateDir}/service-token.fork`))).toEqual(
        yield* serverMode.bearerToken,
      );
    }),
  );

  it.effect("follows a moved port without a reload, and reloads only for a new session", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      let valid = (token: string): boolean => token === "saved";
      const { serverMode, commands, stateDir } = yield* serverModeIn({
        mode: "service",
        running: true,
        unit: true,
        accepts: (token) => valid(token),
      });
      yield* fs.writeFileString(`${stateDir}/service-session.fork`, "saved");
      yield* serverMode.startService(false);
      const started = commands().length;
      const moves: Array<number> = [];
      let reloads = 0;
      const check = serverMode.checkService(
        (port) => Effect.sync(() => moves.push(port)),
        Effect.sync(() => reloads++),
      );
      const runtime = `${stateDir}/server-runtime.json`;
      const record = JSON.parse(yield* fs.readFileString(runtime));
      yield* fs.writeFileString(runtime, JSON.stringify({ ...record, port: 3774 }));

      yield* check;
      expect(Option.map(yield* serverMode.serviceUrl, (url) => url.port)).toEqual(
        Option.some("3774"),
      );
      expect([moves, reloads, commands().slice(started)]).toEqual([[3774], 0, []]);

      valid = (token) => token.startsWith("issued");
      yield* check;
      expect(commands().slice(started)).toEqual([
        "auth pairing create --label T3 Code Desktop --json",
      ]);
      expect(Option.map(yield* serverMode.bearerToken, valid)).toEqual(Option.some(true));
      expect(reloads).toBe(1);

      // A service that refuses every sign-in is asked again only after a wait.
      valid = () => false;
      const issued = () => commands().filter((command) => command.startsWith("auth")).length;
      yield* check;
      const refused = issued();
      for (let n = 0; n < 12; n++) yield* check;
      expect(issued()).toBe(refused);
      yield* check;
      expect(issued()).toBeGreaterThan(refused);
    }),
  );

  it.effect("restarts this home's unit that stays down, never mid-update or once turned off", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { serverMode, commands, stopService, baseDir, stateDir } = yield* serverModeIn({
        mode: "service",
        running: true,
        unit: true,
        accepts: () => true,
      });
      yield* serverMode.startService(false);
      const started = commands().length;
      const check = serverMode.checkService(() => Effect.void, Effect.void);

      // A held lock with no record yet is a server still starting.
      yield* fs.remove(`${stateDir}/server-runtime.json`);
      for (let n = 0; n < 12; n++) yield* check;
      expect(commands().slice(started)).toEqual([]);
      yield* stopService;

      // An update's backup holds the service down; the app leaves it be.
      const state = `${baseDir}/runtime/service-state.json`;
      yield* fs.makeDirectory(`${baseDir}/runtime`, { recursive: true });
      yield* fs.writeFileString(state, JSON.stringify({ update: { status: "pending" } }));
      for (let n = 0; n < 12; n++) yield* check;
      expect(commands().slice(started)).toEqual([]);

      // Brief misses are systemd's own restart; the app waits them out.
      yield* fs.remove(state);
      for (let n = 1; n < 12; n++) yield* check;
      expect(commands().slice(started)).toEqual([]);
      yield* check;
      expect(commands().slice(started)).toEqual(["service restart"]);

      yield* serverMode.setMode("app");
      for (let n = 0; n < 12; n++) yield* check;
      expect(commands().slice(started)).toEqual(["service restart", "service uninstall"]);
    }),
  );

  it.effect("adopts this home's unit, stopped too, never a stale record", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { serverMode, stateDir } = yield* serverModeIn({ unit: true, lan: false });

      expect(yield* serverMode.adopt).toEqual(Option.some(false));
      // The caller saves the mode once the network setting is saved.
      expect(yield* fs.exists(`${stateDir}/server-mode.fork`)).toBe(false);
      // A live PID with no lock is a stale record whose PID was reused.
      expect(yield* (yield* serverModeIn({})).serverMode.adopt).toEqual(Option.none());
      // Windows: the app cannot run its launcher, so it never takes on a service.
      const windows = yield* serverModeIn({ unit: true, platform: "win32" });
      expect(yield* windows.serverMode.adopt).toEqual(Option.none());
    }),
  );

  it.effect("turning off removes this home's unit, and just saves with none", () =>
    Effect.gen(function* () {
      for (const unit of [true, false]) {
        const { serverMode, commands } = yield* serverModeIn({ mode: "service", unit });

        yield* serverMode.setMode("app");

        expect(commands()).toEqual(unit ? ["service uninstall"] : []);
        expect((yield* serverMode.state).mode).toBe("app");
      }
    }),
  );

  it.effect("an unreadable status keeps the saved choice", () =>
    Effect.gen(function* () {
      const setup = { running: true, unit: true, failing: ["status"], accepts: () => true };
      const unsaved = yield* serverModeIn(setup);
      expect(yield* unsaved.serverMode.adopt).toEqual(Option.none());

      const { serverMode, commands } = yield* serverModeIn({ ...setup, mode: "service" });
      expect(Option.map(yield* serverMode.startService(true), ({ lan }) => lan)).toEqual(
        Option.some(true),
      );
      expect(yield* Effect.flip(serverMode.setMode("app"))).toBeInstanceOf(
        DesktopServerMode.DesktopServerModeErrorFork,
      );
      expect(commands()).not.toContain("service uninstall");
      expect((yield* serverMode.state).mode).toBe("service");
    }),
  );
});
