import { assert, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { renderBootServiceUnit } from "./cloud/bootService.ts";
import { ServiceLauncherHostProcess } from "./cloud/serviceLauncherClient.ts";
import { takeServiceLauncherContextFork } from "./cloud/serviceLauncherContext.fork.ts";
import {
  SERVICE_LAUNCHER_CONTEXT_ENV,
  SERVICE_LAUNCHER_PROTOCOL,
} from "./cloud/serviceProtocol.ts";
import * as ProcessRunner from "./processRunner.ts";
import * as ServerOwnership from "./serverOwnership.ts";

// The CLI entry moves the context out of the environment before ownership reads it.
it.effect("a trial child owns its home during the update it is trialling", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-owner-trial-" });
    const baseDir = path.join(root, ".t3");
    yield* fs.makeDirectory(path.join(baseDir, "userdata"), { recursive: true });
    yield* fs.makeDirectory(path.join(baseDir, "runtime"));
    const update = {
      id: "handoff",
      fromVersion: "0.1.14",
      targetVersion: "0.1.15",
      dbPath: path.join(baseDir, "userdata", "statev2.sqlite"),
      status: "pending",
    };
    yield* fs.writeFileString(
      path.join(baseDir, "runtime", "service-state.json"),
      JSON.stringify({ protocol: SERVICE_LAUNCHER_PROTOCOL, activeVersion: "0.1.14", update }),
    );
    const unitPath = path.join(root, ".config", "systemd", "user", "t3code.service");
    yield* fs.makeDirectory(path.dirname(unitPath), { recursive: true });
    yield* fs.writeFileString(
      unitPath,
      renderBootServiceUnit({ program: [], baseDir, logPath: "", unitPath: "" }),
    );
    const environment: NodeJS.ProcessEnv = {
      [SERVICE_LAUNCHER_CONTEXT_ENV]: JSON.stringify({ update }),
    };
    takeServiceLauncherContextFork(environment);

    const result = yield* Effect.scoped(
      ServerOwnership.acquireServerOwnership(path.join(baseDir, "userdata", "server-runtime.json")),
    ).pipe(
      Effect.provideService(
        ProcessRunner.ProcessRunner,
        ProcessRunner.ProcessRunner.of({
          run: () =>
            Effect.succeed({
              stdout: "active\n",
              stderr: "",
              code: ChildProcessSpawner.ExitCode(0),
              timedOut: false,
              stdoutTruncated: false,
              stderrTruncated: false,
              stdoutInvalidUtf8: false,
              stderrInvalidUtf8: false,
            }),
        }),
      ),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.UserId, 1000),
      Effect.provideService(HostProcess.HomeDirectory, root),
      Effect.provideService(HostProcess.Environment, environment),
      Effect.provideService(ServiceLauncherHostProcess, {
        connected: true,
        send: () => false,
        on: () => undefined,
        off: () => undefined,
      }),
      Effect.result,
    );
    assert.equal(result._tag === "Failure" ? result.failure._tag : result._tag, "Success");
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
