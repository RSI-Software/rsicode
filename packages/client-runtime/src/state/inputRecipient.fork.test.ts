import { EnvironmentId, RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import { presentThreadShell } from "./models.ts";
import { v2Now, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { isThreadWorking } from "./threadInbox.ts";
import { resolveThreadListStatus } from "./threadStatus.ts";

const environmentId = EnvironmentId.make("environment-v2");

it("shows a question as input only to the people it waits for", () => {
  const sam = { subject: "colleague:sam", name: "Sam" };
  const host = { subject: "host", name: "Jordan" };
  const seen = (
    neededFork: ReadonlyArray<typeof sam> | undefined,
    collaboratorFork?: "send" | "approve" | "frozen",
    collaboratorSubjectFork = sam.subject,
    kind: "user_input" | "command" = "user_input",
  ) => {
    const shell = presentThreadShell(environmentId, {
      ...v2ThreadShell,
      status: "waiting",
      ...(collaboratorFork && { collaboratorFork, collaboratorSubjectFork }),
      pendingRuntimeRequest: {
        kind,
        id: RuntimeRequestId.make("question"),
        createdAt: v2Now,
        ...(neededFork && { neededFork }),
      },
    });
    return [
      resolveThreadListStatus(shell),
      shell.hasPendingUserInput,
      isThreadWorking(shell),
      shell.waitsOnFork?.map(({ subject }) => subject),
    ];
  };
  const mine = ["input", true, false, undefined];
  const waitsOn = (...subjects: string[]) => ["waiting", false, false, subjects];
  expect(seen(undefined)).toEqual(mine);
  expect(seen([sam])).toEqual(waitsOn(sam.subject));
  expect(seen([])).toEqual(waitsOn());
  expect(seen([], "send")).toEqual(waitsOn());
  expect(seen([sam, host])).toEqual(mine);
  expect(seen([sam], "send")).toEqual(mine);
  expect(seen(undefined, "send")).toEqual(waitsOn("host"));
  expect(seen([sam], "send", "colleague:pat")).toEqual(waitsOn(sam.subject));
  // Neither may answer, whoever the question named.
  expect(seen([sam], "approve")).toEqual(waitsOn("host"));
  expect(seen([sam], "frozen")).toEqual(waitsOn("host"));
  // An approval names nobody, so everyone's row still shows it.
  expect(seen(undefined, "send", sam.subject, "command")[0]).toBe("approval");
});
