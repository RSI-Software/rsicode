import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import type { BootServiceStatus } from "../cloud/bootService.ts";
import { SERVICE_LAUNCHER_PROTOCOL, SERVICE_STATE_FILE } from "../cloud/serviceProtocol.ts";
import { awaitPendingServiceUpdate } from "./updatePendingWait.fork.ts";

const pendingState = JSON.stringify({
  protocol: SERVICE_LAUNCHER_PROTOCOL,
  activeVersion: "1.2.3",
  update: { id: "u", fromVersion: "1.2.3", targetVersion: "1.2.4", status: "pending" },
});

const makeHome = Effect.fn("test.make_pending_wait_home")(function* (state: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-update-wait-" });
  const statePath = path.join(baseDir, "runtime", SERVICE_STATE_FILE);
  yield* fs.makeDirectory(path.dirname(statePath), { recursive: true });
  yield* fs.writeFileString(statePath, state);
  return { baseDir };
});

const statusWith = (overrides: Partial<BootServiceStatus>) =>
  Effect.succeed({
    supported: true,
    installed: true,
    current: false,
    unitPath: "",
    logPath: "",
    ...overrides,
  } satisfies BootServiceStatus);

it.layer(NodeServices.layer)("awaitPendingServiceUpdate", (it) => {
  it.effect.each([
    ["a stopped service", { problems: ["service-stopped"] }],
    ["no installed service", { installed: false }],
    ["another home's service", { otherBaseDir: "/elsewhere" }],
  ] as const)("does not wait on a pending update with %s", ([, overrides]) =>
    Effect.gen(function* () {
      const { baseDir } = yield* makeHome(pendingState);
      yield* awaitPendingServiceUpdate({ baseDir, status: statusWith(overrides) });
    }),
  );

  it.effect("stops waiting once the service is uninstalled", () =>
    Effect.gen(function* () {
      const { baseDir } = yield* makeHome(pendingState);
      const firstRead = yield* Deferred.make<void>();
      let reads = 0;
      const status = Effect.suspend(() =>
        ++reads === 1
          ? Deferred.succeed(firstRead, undefined).pipe(Effect.andThen(statusWith({})))
          : statusWith({ installed: false }),
      );
      const wait = yield* awaitPendingServiceUpdate({ baseDir, status }).pipe(Effect.forkChild);
      yield* Deferred.await(firstRead);
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(wait);
    }),
  );
});
