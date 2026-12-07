import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import type { DesktopEnvironment } from "./DesktopEnvironment.ts";
import { launcherPath } from "./DesktopCliShim.ts";

it.effect("names the Linux desktop launcher from the app version", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const environment = {
      path,
      baseDir: "/state",
      platform: "linux",
    } as DesktopEnvironment["Service"];
    expect(launcherPath({ ...environment, appVersion: "0.1.15" })).toBe("/state/bin/t3");
    expect(launcherPath({ ...environment, appVersion: "0.1.15-rsi-nightly.20261208.1" })).toBe(
      "/state/bin/rsicode",
    );
  }).pipe(Effect.provide(Path.layer)),
);
