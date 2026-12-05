// Fork-only (colleague-collab): on a collaborator's copy of a shared thread, a screen reader names
// another saved colleague and their agent without "(guest)", and still calls a one-time guest a guest.
import { CommandId, MessageId, ThreadId } from "@t3tools/contracts";
import { expect } from "e2e";
import * as Effect from "effect/Effect";
import { FetchHttpClient } from "effect/http";

import { T3_HOME } from "../e2e.config.ts";
import { makeColleaguesFork, pairWithLinkFork, startServersFork } from "./colleagues.fork.ts";
import { makeState, rpcClient, runPromise, test, WEB } from "./t3.ts";
import { rpcClientAsFork } from "./t3.fork.ts";

test(
  "A collaborator's copy names a third saved colleague, not a guest",
  WEB,
  async ({ t3, app, browser, screen }) => {
    await t3.project("mine");
    const origin = app.baseUrl ?? "";
    const { servers, stop } = await startServersFork(origin, ["Jordon", "Casey"]);
    try {
      const [jordon, casey] = servers;
      if (jordon === undefined || casey === undefined) throw new Error("A server did not start.");
      const sam = await makeColleaguesFork(jordon, { home: T3_HOME, origin, name: "Sam" });
      try {
        const third = await makeColleaguesFork(jordon, casey);
        try {
          const project = await makeState(jordon.home).state.project("jordon-work");
          const title = "Jordon's launch plan";
          const { threadId } = await makeState(jordon.home).state.thread({
            project,
            title,
            messages: ["Plan the launch"],
          });
          const thread = ThreadId.make(threadId);
          await runPromise(
            Effect.gen(function* () {
              const host = yield* rpcClient(jordon.home, jordon.origin);
              for (const subject of [sam.atSharer, third.atSharer]) {
                yield* host["colleague.shareThreadFork"]({
                  threadId: thread,
                  subject,
                  access: "send",
                });
              }
              const { pairingUrl } = yield* host["collaborator.shareThreadFork"]({
                threadId: thread,
                collaboratorName: "Alex",
                access: "send",
                linkBaseUrl: jordon.origin,
              });
              const alex = yield* pairWithLinkFork(pairingUrl);
              const say = Effect.fn("scenario.say")(function* (
                token: string,
                id: string,
                text: string,
                agent?: { readonly name: string },
              ) {
                const as = yield* rpcClientAsFork(jordon.origin, token);
                yield* as["orchestration.dispatchCommand"]({
                  type: "message.dispatch",
                  commandId: CommandId.make(id),
                  threadId: thread,
                  messageId: MessageId.make(id),
                  text,
                  attachments: [],
                  dispatchMode: { type: "queue_after_active" },
                  createdBy: "user",
                  creationSource: "web",
                  // The collaborator's agent sends as theirs, as its MCP tool does.
                  ...(agent && {
                    context: {
                      version: 1,
                      records: [],
                      collaboratorFork: { name: agent.name, text, agent: true },
                    },
                  }),
                });
              }, Effect.scoped);
              yield* say(third.tokenAtSharer, "casey-line", "I can take the copy");
              yield* say(third.tokenAtSharer, "casey-agent-line", "Drafted the copy", {
                name: "Casey",
              });
              yield* say(alex.token, "alex-line", "Happy to review it");
            }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer)),
          );
          await t3.open();
          await screen.getByText(title, { exact: true }).click({ timeout: 20_000 });
          await expect(screen.getByText("Happy to review it")).toBeVisible({ timeout: 20_000 });
          // The panel and the marks come from one share list: Sam, Casey and Alex each Can send.
          await expect(screen.getByText("Can send", { exact: true })).toHaveCount(3, {
            timeout: 20_000,
          });
          // Boxes each line's screen-reader heading in red, for the capture only; no added text, which
          // would join the heading's name.
          await browser.evaluate(() => {
            const style = document.createElement("style");
            style.textContent = `h3.sr-only { position: static !important; width: auto !important;
              height: auto !important; clip: auto !important; clip-path: none !important; margin: 0 0 2px auto !important;
              overflow: visible !important; outline: 2px solid #dc2626; padding: 0 4px;
              font: 600 12px monospace; color: #dc2626; }`;
            document.head.append(style);
            // Casey's line at the top, so Casey, Casey's agent and Alex share one capture.
            const casey = document.evaluate(
              "//*[text()='I can take the copy']",
              document,
              null,
              XPathResult.FIRST_ORDERED_NODE_TYPE,
            ).singleNodeValue;
            if (casey instanceof Element) casey.scrollIntoView({ block: "start" });
            return null;
          });
          await app.screenshot("collaborator-copy-names");
          await expect(
            screen.getByRole("heading", { name: "Alex (guest)", exact: true }),
          ).toHaveCount(1);
          await expect(screen.getByRole("heading", { name: "Casey", exact: true })).toHaveCount(1);
          await expect(
            screen.getByRole("heading", { name: "Casey's agent", exact: true }),
          ).toHaveCount(1);
        } finally {
          await third.remove();
        }
      } finally {
        await sam.remove();
      }
    } finally {
      await stop();
    }
  },
);
