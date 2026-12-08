import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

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

const statusWith = (problems: NonNullable<BootServiceStatus["problems"]>) =>
  Effect.succeed({
    supported: true,
    installed: true,
    current: false,
    problems,
    unitPath: "",
    logPath: "",
  } satisfies BootServiceStatus);

it.layer(NodeServices.layer)("awaitPendingServiceUpdate", (it) => {
  it.effect("does not wait on a pending update left by a stopped service", () =>
    Effect.gen(function* () {
      const { baseDir } = yield* makeHome(pendingState);
      yield* awaitPendingServiceUpdate({ baseDir, status: statusWith(["service-stopped"]) });
    }),
  );
});
