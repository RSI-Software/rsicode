// Fork-owned (colleague-collab): a case's prompt as the server attributes it in a shared thread,
// and a colleague send's result as the server words it.
import * as Schema from "effect/Schema";

import {
  collaboratorAttribution,
  hostAttribution,
} from "../../apps/server/src/collaborator/CollaboratorMessages.fork.ts";
import { queuedSendStatusFork } from "../../apps/server/src/mcp/toolkits/colleague/handlers.fork.ts";

/** `sender` absent: the owner wrote it. `with`: the others the thread is shared with. */
export const SharedThreadFork = Schema.Struct({
  owner: Schema.String,
  with: Schema.Array(Schema.String),
  sender: Schema.optional(Schema.String),
});

const sharedThreadPromptFork = (shared: typeof SharedThreadFork.Type | undefined, text: string) =>
  shared === undefined || text === ""
    ? text
    : shared.sender === undefined
      ? hostAttribution(shared.owner, shared.with, text).text
      : collaboratorAttribution({ name: shared.sender, subject: "colleague:eval" }, text).text;

/** Attributes the case's prompt for message building only; cases with composer context keep theirs. */
export const sharedThreadSampleFork = <
  S extends {
    readonly testCase: {
      readonly prompt: string;
      readonly promptContext?: unknown;
      readonly sharedThreadFork?: typeof SharedThreadFork.Type | undefined;
    };
  },
>(
  sample: S,
): S =>
  sample.testCase.sharedThreadFork === undefined || sample.testCase.promptContext !== undefined
    ? sample
    : {
        ...sample,
        testCase: {
          ...sample.testCase,
          prompt: sharedThreadPromptFork(sample.testCase.sharedThreadFork, sample.testCase.prompt),
        },
      };

/** A copy of the case whose send mock, if it has no `status`, carries the handler's current one. */
export const colleagueSendCaseFork = <
  C extends { readonly setup: { readonly mocks?: Readonly<Record<string, unknown>> | undefined } },
>(
  testCase: C,
): C => {
  const mock = testCase.setup.mocks?.["t3_colleague_thread_send"];
  if (
    typeof mock !== "object" ||
    mock === null ||
    "status" in mock ||
    !("colleague" in mock) ||
    typeof mock.colleague !== "string"
  )
    return testCase;
  const send = { ...mock, status: queuedSendStatusFork(mock.colleague) };
  return {
    ...testCase,
    setup: {
      ...testCase.setup,
      mocks: { ...testCase.setup.mocks, t3_colleague_thread_send: send },
    },
  };
};
