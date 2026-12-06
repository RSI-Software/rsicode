import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { PullRequestAttachmentStore } from "../src/pullRequest/PullRequestAttachmentStore.ts";

export function pullRequestAttachmentStoreTestLayer(
  overrides: Partial<PullRequestAttachmentStore["Service"]> = {},
): Layer.Layer<PullRequestAttachmentStore> {
  return Layer.succeed(PullRequestAttachmentStore, {
    createUploadUrl: () => Effect.die(new Error("Unexpected attachment upload")),
    resolvePendingPath: () => null,
    deletePending: () => Effect.void,
    ...overrides,
  });
}
