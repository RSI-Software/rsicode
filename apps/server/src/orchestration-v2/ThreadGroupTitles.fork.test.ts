import { expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { TEXT_GENERATION_TIMEOUT_MS_FORK } from "@t3tools/contracts/textGeneration.fork";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import { generateThreadGroupTitle } from "./ThreadGroupTitles.ts";

it.effect("bounds an unbounded group title and names its budget in the failure", () =>
  Effect.gen(function* () {
    let interrupted = false;
    const provider = TextGenerationOperations.fromRunner(
      "Test",
      (request) => {
        expect(request.operation).toBe("generateThreadTitle");
        return Effect.never.pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              interrupted = true;
            }),
          ),
        );
      },
      { timesResponse: true },
    );
    const pending = yield* generateThreadGroupTitle(provider, {
      cwd: "/repo",
      memberTitles: ["Manual ordering", "Visual groups"],
      modelSelection: {
        instanceId: ProviderInstanceId.make("opencode"),
        model: "zai/glm-5.3-flash",
      },
    }).pipe(Effect.flip, Effect.forkChild);
    yield* TestClock.adjust(TEXT_GENERATION_TIMEOUT_MS_FORK - 1);
    expect(interrupted).toBe(false);
    yield* TestClock.adjust(1);
    expect(yield* Fiber.join(pending)).toMatchObject({
      _tag: "TextGenerationError",
      detail: "The text generation model did not answer within 180 seconds.",
    });
    expect(interrupted).toBe(true);
  }),
);
