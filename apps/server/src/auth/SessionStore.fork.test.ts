// Fork-only (colleague-collab): a colleague's last connect is when their app last left.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as SessionStore from "./SessionStore.ts";

const layer = SessionStore.layer.pipe(
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(
    Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
      getEnvironmentId: Effect.succeed(EnvironmentId.make("test-environment")),
    }),
  ),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-session-fork-test-" })),
);

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("SessionStore.layer", (it) => {
  it.effect("stamps a colleague session's last connect when its last socket closes", () =>
    Effect.gen(function* () {
      const sessions = yield* SessionStore.SessionStore;
      const colleague = yield* sessions.issue({ subject: "colleague:jordon" });
      const owner = yield* sessions.issue({ subject: "owner" });
      yield* sessions.markConnected(colleague.sessionId);
      yield* sessions.markConnected(colleague.sessionId);
      yield* sessions.markConnected(owner.sessionId);
      const connectedAt = yield* DateTime.now;
      yield* TestClock.adjust(Duration.hours(2));
      yield* sessions.markDisconnected(colleague.sessionId);
      yield* sessions.markDisconnected(owner.sessionId);
      const lastConnectedAt = () =>
        sessions
          .listActive()
          .pipe(
            Effect.map((list) =>
              Object.fromEntries(
                list.map((session) => [
                  session.subject,
                  session.lastConnectedAt?.epochMilliseconds,
                ]),
              ),
            ),
          );
      // One socket of two closed: still connected, so it keeps the connect time.
      expect(yield* lastConnectedAt()).toEqual({
        "colleague:jordon": connectedAt.epochMilliseconds,
        owner: connectedAt.epochMilliseconds,
      });
      yield* TestClock.adjust(Duration.hours(1));
      yield* sessions.markDisconnected(colleague.sessionId);
      expect((yield* lastConnectedAt())["colleague:jordon"]).toBe(
        DateTime.add(connectedAt, { hours: 3 }).epochMilliseconds,
      );
    }).pipe(Effect.provide(Layer.merge(layer, TestClock.layer()))),
  );
});
