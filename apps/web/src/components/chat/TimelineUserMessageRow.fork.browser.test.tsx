// Fork-only (colleague-collab): a sent person mention keeps its face in the timeline.
import { EnvironmentId, MessageId } from "@t3tools/contracts/baseSchemas";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import { personMentionRecordFork } from "@t3tools/shared/personMentions.fork";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { TimelineRowCtx } from "./timelineRowContext";
import { UserMessageRow } from "./TimelineUserMessageRow";

vi.mock(import("~/state/colleagues.fork"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  return {
    ...(await original()),
    personGitHubLoginsAtomFork: Atom.make(new Map([["local\ncolleague:sam", "octocat"]])),
  };
});

const CREATED_AT = "2026-03-17T19:12:28.000Z";

it("shows a sent mention's GitHub picture, and initials for someone with no login", async () => {
  const sam = personMentionRecordFork({ id: "sam", subject: "colleague:sam", name: "Sam" });
  const kim = personMentionRecordFork({ id: "kim", subject: "colleague:kim", name: "Kim" });
  await using screen = await render(
    <TimelineRowCtx
      value={
        {
          activeThreadEnvironmentId: EnvironmentId.make("local"),
          threadRef: null,
          timestampFormat: "locale",
          resolvedTheme: "light",
          skills: [],
          workflowOpening: null,
        } as never
      }
    >
      <UserMessageRow
        row={{
          kind: "message",
          id: "entry-1",
          createdAt: CREATED_AT,
          showAssistantMeta: false,
          showAssistantCopyButton: false,
          assistantCopyStreaming: false,
          message: {
            id: MessageId.make("message-1"),
            role: "user",
            text: `${formatComposerContextReference(sam)} and ${formatComposerContextReference(kim)}`,
            context: { version: 1, records: [sam, kim] },
            runId: null,
            createdAt: CREATED_AT,
            updatedAt: CREATED_AT,
            streaming: false,
          },
        }}
      />
    </TimelineRowCtx>,
  );
  const chip = (name: string) =>
    [...screen.container.querySelectorAll("[data-thread-find-ignore]")].find((element) =>
      element.textContent?.includes(name),
    );
  await vi.waitFor(() =>
    expect(chip("@Sam")?.querySelector("img")?.getAttribute("src")).toMatch(
      /^https:\/\/github\.com\/octocat\.png/,
    ),
  );
  expect(chip("@Kim")?.querySelector("img")).toBeNull();
  expect(chip("@Kim")?.querySelector("span[aria-hidden]")?.textContent).toBe("K");
});
