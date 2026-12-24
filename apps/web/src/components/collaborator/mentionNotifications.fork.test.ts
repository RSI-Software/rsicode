import type { CollaboratorMentionFork } from "@t3tools/contracts/collaborator.fork";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { watchMentionsFork } from "./mentionNotifications.fork";

const threadId = ThreadId.make("thread");
const mention = (messageId: string, createdAt: string): CollaboratorMentionFork => ({
  threadId,
  messageId,
  senderName: "Codex",
  createdAt,
  sender: {
    kind: "agent",
    providerInstanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
  },
});

function watch() {
  const registry = AtomRegistry.make();
  const unread = Atom.make<ReadonlyArray<CollaboratorMentionFork> | null>(null);
  const known = new Set([threadId]);
  const notified: string[] = [];
  const watcher = watchMentionsFork(
    registry,
    EnvironmentId.make("one"),
    (raised) => {
      if (!known.has(raised.threadId)) return false;
      notified.push(raised.messageId);
      return true;
    },
    unread,
  );
  return {
    ...watcher,
    known,
    notified,
    serve: (rows: ReadonlyArray<CollaboratorMentionFork> | null) => registry.set(unread, rows),
  };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("notifies each new mention once, across a reconnect and a thread that loads late", () => {
  const { serve, announce, known, notified } = watch();
  const waiting = mention("waiting", "2026-09-13T06:00:00.000Z");
  const raised = mention("raised", "2026-09-13T07:00:00.000Z");
  serve([waiting]);
  expect(notified).toEqual([]);
  serve([waiting, raised]);
  serve(null);
  serve([waiting, raised]);
  expect(notified).toEqual(["raised"]);

  known.clear();
  serve([waiting, raised, mention("late", "2026-09-13T07:01:00.000Z")]);
  expect(notified).toEqual(["raised"]);
  known.add(threadId);
  announce();
  expect(notified).toEqual(["raised", "late"]);
});

it.each(["mention", "completion"] as const)(
  "covers a turn that ends with a mention when the %s arrives first",
  async (first) => {
    const { serve, coversCompletion } = watch();
    serve([]);
    const raise = () => serve([mention("raised", "2026-09-13T07:00:01.000Z")]);
    if (first === "mention") raise();
    const covered = coversCompletion(threadId, Date.parse("2026-09-13T07:00:01.200Z"));
    if (first === "completion") raise();
    await vi.runAllTimersAsync();
    expect(await covered).toBe(true);

    const next = coversCompletion(threadId, Date.parse("2026-09-13T07:01:00.000Z"));
    await vi.runAllTimersAsync();
    expect(await next).toBe(false);
  },
);
