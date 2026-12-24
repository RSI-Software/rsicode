import { RegistryContext } from "@effect/atom-react";
import type { LegendListRef } from "@legendapp/list/react";
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { createRef } from "react";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import type { TimelineEntry } from "../../session-logic";
import { environmentPresentations } from "../../state/presentation";
import { environmentSession } from "../../state/session";
import { MessagesTimeline } from "../chat/MessagesTimeline";
import { threadSharesSubscription } from "./collaboratorAccess.fork";
import { mentions, readMentionFork } from "./MentionAttention.fork";
import { observeVisibleMentionsFork } from "./mentionVisibility.fork";

it("reads only visible mentioned messages and observes newly mounted rows", async () => {
  const read = vi.fn();
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  using _focus = { [Symbol.dispose]: () => focused.mockRestore() };
  // This observer needs DOM layout, not a router.
  await using screen = await render(
    <div data-testid="viewport">
      <div data-message-id="first">First message</div>
      <div data-testid="space" />
      <div data-message-id="second">Second message</div>
    </div>,
    { router: false },
  );
  const viewport = screen.getByTestId("viewport").element() as HTMLDivElement;
  viewport.style.height = "100px";
  viewport.style.overflow = "auto";
  screen.getByTestId("space").element().style.height = "300px";
  const stop = observeVisibleMentionsFork({
    viewport,
    messageIds: ["first", "second", "third"],
    onRead: read,
  });
  using _observer = { [Symbol.dispose]: stop };
  await vi.waitFor(() => expect(read.mock.calls).toEqual([["first"]]));
  viewport.scrollTop = viewport.scrollHeight;
  await vi.waitFor(() => expect(read.mock.calls).toEqual([["first"], ["second"]]));
  const third = document.createElement("div");
  third.dataset.messageId = "third";
  third.textContent = "Third message";
  third.style.height = "2000px";
  viewport.append(third);
  viewport.scrollTop = third.offsetTop - viewport.offsetTop - viewport.clientHeight + 4;
  await vi.waitFor(() => expect(read.mock.calls).toEqual([["first"], ["second"], ["third"]]));
});

it("reads nothing while the window is unfocused, then reads rows in view on focus", async () => {
  const read = vi.fn();
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  using _focus = { [Symbol.dispose]: () => focused.mockRestore() };
  await using screen = await render(
    <div data-testid="viewport">
      <div data-message-id="first">First message</div>
    </div>,
    { router: false },
  );
  const viewport = screen.getByTestId("viewport").element() as HTMLDivElement;
  const stop = observeVisibleMentionsFork({ viewport, messageIds: ["first"], onRead: read });
  using _observer = { [Symbol.dispose]: stop };
  // A later observer's first delivery follows the one under test in the same update.
  const delivered = vi.fn();
  const probe = new IntersectionObserver(delivered, { root: viewport });
  probe.observe(viewport.firstElementChild!);
  using _probe = { [Symbol.dispose]: () => probe.disconnect() };
  await vi.waitFor(() => expect(delivered).toHaveBeenCalled());
  expect(read).not.toHaveBeenCalled();
  focused.mockReturnValue(true);
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(read.mock.calls).toEqual([["first"]]));
});

it("opens, marks and reads a mention an agent sent mid-turn in a solo thread", async () => {
  const read = vi.fn();
  using _read = vi
    .spyOn(readMentionFork, "run")
    .mockImplementation((_registry, input) => Effect.sync(() => read(input)) as never);
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  using _focus = { [Symbol.dispose]: () => focused.mockRestore() };
  const environmentId = EnvironmentId.make("mine");
  const threadId = ThreadId.make("solo");
  const createdAt = "2026-03-17T19:12:28.000Z";
  // What the thread's machine serves: these atoms answer without a connection.
  const capabilities = { collaboratorsFork: true, mentionsFork: true };
  using _configs = vi
    .spyOn(environmentPresentations.serverConfigsAtom, "read")
    .mockReturnValue(new Map([[environmentId, { environment: { capabilities } } as never]]));
  using _session = vi
    .spyOn(environmentSession.sessionStateAtom(environmentId), "read")
    .mockReturnValue(
      AsyncResult.success({ authenticated: true, scopes: [AuthOrchestrationReadScope] } as never),
    );
  using _shares = vi
    .spyOn(threadSharesSubscription({ environmentId, input: { threadId } }), "read")
    .mockReturnValue(
      AsyncResult.success({
        host: "Hana Host",
        marksWrittenNames: true,
        sharedWith: [],
        collaborators: [],
      }),
    );
  using _mentions = vi
    .spyOn(mentions({ environmentId, input: {} }), "read")
    .mockReturnValue(
      AsyncResult.success([{ threadId, messageId: "sent", senderName: "Codex", createdAt }]),
    );
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  const prompt = (index: number): TimelineEntry => ({
    id: `entry-${index}`,
    kind: "message",
    createdAt,
    message: {
      id: MessageId.make(`message-${index}`),
      role: "user",
      text: `Prompt ${index}`,
      runId: null,
      createdAt,
      updatedAt: createdAt,
      streaming: false,
    },
  });
  const prompts = Array.from({ length: 60 }, (_, index) => prompt(index));
  const container = document.createElement("div");
  container.style.cssText = "height: 600px; width: 900px; display: flex; flex-direction: column;";
  await using screen = await render(
    <RegistryContext value={registry}>
      <MessagesTimeline
        isWorking={false}
        listRef={createRef<LegendListRef | null>()}
        latestRun={null}
        turnDiffSummaries={[]}
        runs={[]}
        routeThreadKey={`${environmentId}:${threadId}`}
        onOpenThread={() => {}}
        onForkFromRun={async () => {}}
        supportsConversationRollback={false}
        onRevertToTurnCount={() => {}}
        isRevertingCheckpoint={false}
        onImageExpand={() => {}}
        activeThreadEnvironmentId={environmentId}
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
        timelineEntries={[
          ...prompts.slice(0, 30),
          { id: "sent", kind: "sent-message", createdAt, runId: null, text: "@owner pick a name" },
          ...prompts.slice(30),
        ]}
        mentionRequestFork={{
          environmentId,
          threadId,
          messageId: MessageId.make("sent"),
          key: "open",
        }}
      />
    </RegistryContext>,
    { container },
  );
  await expect.element(screen.getByText("@Hana Host")).toBeInViewport();
  await vi.waitFor(() =>
    expect(read.mock.calls).toEqual([[{ environmentId, input: { threadId, messageId: "sent" } }]]),
  );
});
