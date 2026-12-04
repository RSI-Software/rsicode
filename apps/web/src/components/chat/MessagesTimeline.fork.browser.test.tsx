// Fork-only (colleague-collab): a sent person mention keeps its face in the timeline.
import { EnvironmentId, MessageId } from "@t3tools/contracts";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import { personMentionRecordFork } from "@t3tools/shared/personMentions.fork";
import { createRef, type ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { MessagesTimeline } from "./MessagesTimeline";

vi.mock(import("~/state/colleagues.fork"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  return {
    ...(await original()),
    personGitHubLoginsAtomFork: Atom.make(new Map([["local\ncolleague:sam", "octocat"]])),
  };
});

type Props = ComponentProps<typeof MessagesTimeline>;
const CREATED_AT = "2026-03-17T19:12:28.000Z";

it("shows a sent mention's GitHub picture, and initials for someone with no login", async () => {
  const sam = personMentionRecordFork({ id: "sam", subject: "colleague:sam", name: "Sam" });
  const kim = personMentionRecordFork({ id: "kim", subject: "colleague:kim", name: "Kim" });
  const entry: Props["timelineEntries"][number] = {
    id: "entry-1",
    kind: "message",
    createdAt: CREATED_AT,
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
  };
  const container = document.createElement("div");
  container.style.cssText = "height: 600px; width: 900px; display: flex; flex-direction: column;";
  await using _screen = await render(
    <MessagesTimeline
      timelineEntries={[entry]}
      isWorking={false}
      listRef={createRef()}
      latestRun={null}
      turnDiffSummaries={[]}
      runs={[]}
      routeThreadKey="local:thread-mentions"
      onOpenThread={() => {}}
      onForkFromRun={async () => {}}
      supportsConversationRollback={false}
      onRevertToTurnCount={() => {}}
      isRevertingCheckpoint={false}
      onImageExpand={() => {}}
      activeThreadEnvironmentId={EnvironmentId.make("local")}
      markdownCwd={undefined}
      resolvedTheme="light"
      timestampFormat="locale"
      workspaceRoot={undefined}
      anchorMessageId={null}
      onAnchorReady={() => {}}
      onAnchorSizeChanged={() => {}}
      contentInsetEndAdjustment={0}
      emptyPlaceholderInset={0}
      liveFollowEnabled
      onIsAtEndChange={() => {}}
    />,
    { container },
  );
  const chip = (name: string) =>
    [...container.querySelectorAll("[data-thread-find-ignore]")].find((element) =>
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
