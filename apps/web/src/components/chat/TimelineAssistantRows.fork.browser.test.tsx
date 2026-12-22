// Fork-only (colleague-collab): an agent's `@Name` shows as a chip only where it notifies someone.
import { RegistryProvider } from "@effect/atom-react";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  type CollaboratorThreadSharesResultFork,
  EnvironmentId,
  MessageId,
  ThreadId,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { threadSharesAtomFork } from "../collaborator/CollaboratorAuthor.fork";
import { AssistantTimelineRow } from "./TimelineAssistantRows";
import { TimelineRowActivityCtx, TimelineRowCtx } from "./timelineRowContext";

const threadRef = {
  environmentId: EnvironmentId.make("local"),
  threadId: ThreadId.make("shared"),
};
const shares = {
  sharedWith: [{ subject: "colleague:sam", name: "Sam", access: "send" as const }],
  collaborators: [],
  host: "Jordan Lee",
};
const CREATED_AT = "2026-12-22T00:00:00.000Z";

const reply = (served: CollaboratorThreadSharesResultFork) => (
  <RegistryProvider initialValues={[[threadSharesAtomFork(threadKey(threadRef)), served]]}>
    <TimelineRowCtx
      value={
        {
          activeThreadEnvironmentId: EnvironmentId.make("local"),
          threadRef,
          routeThreadKey: "shared",
          timestampFormat: "locale",
          resolvedTheme: "light",
          skills: [],
          citationRequest: null,
          listRef: { current: null },
        } as never
      }
    >
      <TimelineRowActivityCtx value={{} as never}>
        <AssistantTimelineRow
          row={
            {
              kind: "message",
              id: "entry-1",
              createdAt: CREATED_AT,
              showAssistantMeta: false,
              message: {
                id: MessageId.make("message-1"),
                role: "assistant",
                text: "**@Jordan:** which one? @Sam can wait, `@Sam` cannot.",
                runId: null,
                createdAt: CREATED_AT,
                updatedAt: CREATED_AT,
                streaming: false,
              },
            } as never
          }
        />
      </TimelineRowActivityCtx>
    </TimelineRowCtx>
  </RegistryProvider>
);
const chips = (container: Element) =>
  [...container.querySelectorAll('[data-slot="context-chip-label"]')].map(
    (chip) => chip.textContent,
  );

it("shows each person a finished reply names as a chip, where the host notifies them", async () => {
  await using screen = await render(reply({ ...shares, marksWrittenNames: true }));
  await vi.waitFor(() => expect(chips(screen.container)).toEqual(["@Jordan", "@Sam"]));
  expect(screen.container.querySelector("code")?.textContent).toBe("@Sam");
});

it("keeps the names as text on a host that notifies nobody", async () => {
  await using screen = await render(reply(shares));
  await vi.waitFor(() => expect(screen.container.textContent).toContain("@Sam can wait"));
  expect(chips(screen.container)).toEqual([]);
});
