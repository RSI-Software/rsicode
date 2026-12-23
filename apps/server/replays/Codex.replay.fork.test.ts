import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import * as Tracer from "effect/Tracer";
import * as Effect from "effect/Effect";

import { materializeReplayTranscriptWorkspace } from "@t3tools/provider-testing/replayTranscript";
import { forkSupersedes } from "../../../scripts/lib/fork-supersedes.ts";
import { CodexOrchestratorReplayHarness } from "../src/orchestration-v2/Adapters/CodexAdapter.testkit.ts";
import { findReplayFixture, runReplayFixture } from "../testkit/ProviderReplayFixtures.ts";

forkSupersedes({
  upstream:
    "apps/server/replays/Codex.replay.test.ts > persists recorded Codex snapshots through provider transactions in the real run consumer",
  reason:
    "a running turn's token counters join the shared commit, so the server writes less to disk",
  commit: "3643420167",
});

it.effect(
  "persists recorded Codex snapshots and running token counters through provider transactions",
  () =>
    Effect.gen(function* () {
      const fixture = findReplayFixture("multi_turn")!;
      const driver = fixture.providers.find((provider) => provider.driver === "codex")!;
      const writes: number[] = [];
      const tracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          const end = span.end.bind(span);
          span.end = (time, exit) => {
            end(time, exit);
            if (span.name === "orchestrationV2.EventSink.providerBatch") {
              writes.push(Number(span.attributes.get("orchestration_v2.batch_writes")));
            }
          };
          return span;
        },
      });
      yield* runReplayFixture({
        fixtureName: fixture.name,
        buildInput: fixture.buildInput,
        driver,
        harness: CodexOrchestratorReplayHarness,
        materializeWorkspace: (transcript, workspace) =>
          Effect.succeed(materializeReplayTranscriptWorkspace(transcript, workspace)),
      }).pipe(
        Effect.withTracer(tracer),
        Effect.withTracerEnabled(true),
        Effect.provide(NodeCrypto.layerSecureRandom),
      );
      assert.equal(
        writes.reduce((total, count) => total + count, 0),
        // Upstream's six snapshots, and one running token counter for each of the two turns.
        8,
      );
      assert.isTrue(writes.every((count) => count <= 3));
    }),
);
