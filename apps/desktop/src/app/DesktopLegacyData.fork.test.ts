import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { afterEach, vi } from "vite-plus/test";

vi.mock("electron", () => ({ app: {} }));

import { retireLegacyService } from "./DesktopLegacyData.fork.ts";

afterEach(() => vi.unstubAllEnvs());

it.effect(
  "the desktop retires the old fork service and keeps its custom port on later starts",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const homeDirectory = yield* fs.makeTempDirectoryScoped({
        prefix: "rsicode-desktop-legacy-",
      });
      const legacyHome = path.join(homeDirectory, ".t3");
      const bin = path.join(homeDirectory, "bin");
      yield* fs.makeDirectory(path.join(legacyHome, "userdata"), { recursive: true });
      yield* fs.makeDirectory(bin);
      yield* fs.writeFileString(
        `${legacyHome}/userdata/desktop-last-started-version`,
        "0.1.15-hyprws.3",
      );
      // The old unit sets no port; its service.env does.
      yield* fs.writeFileString(`${legacyHome}/service.env`, "T3CODE_PORT=4000\n");
      yield* fs.writeFileString(
        `${bin}/systemctl`,
        `#!/bin/sh\necho "$@" >> "${bin}/calls"\n[ "$2" = show ] && printf '%s\\n' 'Environment=T3CODE_HOME=${legacyHome}' FragmentPath=/u/t3code.service ActiveState=active\nexit 0\n`,
      );
      yield* fs.chmod(`${bin}/systemctl`, 0o755);
      vi.stubEnv("PATH", bin);

      const environment = {
        appVersion: "0.1.16-rsi.1",
        platform: "linux",
        isDevelopment: false,
        homeDirectory,
        baseDir: path.join(homeDirectory, ".rsicode"),
      } as const;
      const port = yield* retireLegacyService(environment);
      assert.deepStrictEqual(port, Option.some(4000));
      assert.include(yield* fs.readFileString(`${bin}/calls`), "disable --now t3code.service");
      // Later starts find no live unit, and keep the port.
      yield* fs.writeFileString(`${bin}/calls`, "");
      yield* fs.remove(`${legacyHome}/userdata/desktop-last-started-version`);
      assert.deepStrictEqual(yield* retireLegacyService(environment), Option.some(4000));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
