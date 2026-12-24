import {
  DesktopServerModeFork,
  DesktopServerModeStateFork,
} from "@t3tools/contracts/serverMode.fork";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopLifecycle from "../../app/DesktopLifecycle.ts";
import * as DesktopServerMode from "../../app/DesktopServerMode.fork.ts";
import { SERVER_MODE_GET_FORK, SERVER_MODE_SET_FORK } from "../../app/serverModePreload.fork.ts";
import { makeIpcMethod } from "../DesktopIpc.ts";

export const getServerMode = makeIpcMethod({
  channel: SERVER_MODE_GET_FORK,
  payload: Schema.Void,
  result: DesktopServerModeStateFork,
  handler: () => DesktopServerMode.serverModeState,
});

export const setServerMode = makeIpcMethod({
  channel: SERVER_MODE_SET_FORK,
  payload: DesktopServerModeFork,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.serverModeFork.set")(function* (mode) {
    yield* DesktopServerMode.chooseMode(mode);
    yield* (yield* DesktopLifecycle.DesktopLifecycle).relaunch(`serverModeFork=${mode}`);
  }),
});
