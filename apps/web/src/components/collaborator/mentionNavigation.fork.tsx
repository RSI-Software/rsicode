import { useAtomValue } from "@effect/atom-react";
import type { LegendListRef } from "@legendapp/list/react";
import { getUserQueuedThreadRuns } from "@t3tools/client-runtime/state/thread-workflows";
import {
  parseScopedThreadKey,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import {
  MessageId,
  type EnvironmentId,
  type RunAttemptId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useLocation } from "@tanstack/react-router";
import { T, getMessages, msg } from "gt-react";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import {
  use,
  useEffect,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import { HiddenThreadContext } from "../chat/backgroundThread";
import { useStableCallback } from "~/hooks/useStableCallback";
import { environmentThreadDetails, threadEnvironment } from "~/state/threads";
import { useEnvironmentScope } from "~/state/session";
import { isThreadRoutePathname } from "~/threadRoutes";
import { useAtomCommand } from "~/state/use-atom-command";
import { Alert, AlertDescription } from "../ui/alert";
import {
  citedThreadSnapshot,
  loadCitedHistory,
  waitForSettledThread,
  type CitedHistory,
  type CitedThreadSnapshot,
} from "../chat/citationProcedure";
import type { MessagesTimelineRow } from "../chat/MessagesTimeline.logic";
import type { TimelineEntry } from "../../session-logic";
import { observeVisibleMentionsFork } from "./mentionVisibility.fork";
import { mentions, readMentionFork, useMentionsFork } from "./MentionAttention.fork";

function mentionFromHashFork(hash: string): { messageId: MessageId } | null {
  const message = new URLSearchParams(hash.replace(/^#/, "")).get("message");
  return message ? { messageId: MessageId.make(message) } : null;
}

export function useMentionRequestFork(threadKey: string) {
  const hash = useLocation({ select: (location) => location.hash });
  const key = useLocation({ select: (location) => location.state.__TSR_key });
  const pathname = useLocation({ select: (location) => location.pathname });
  const mention = mentionFromHashFork(hash);
  const ref = parseScopedThreadKey(threadKey);
  return mention && ref && isThreadRoutePathname(pathname, ref)
    ? { ...mention, ...ref, key: `${key ?? hash}:${threadKey}` }
    : null;
}

export type MentionRequestFork = NonNullable<ReturnType<typeof useMentionRequestFork>>;

/** Whether an entry or row shows the mentioned text: a message, or a `send_to_user` item by its own id. */
const showsMentionFork = (shown: TimelineEntry | MessagesTimelineRow, messageId: MessageId) =>
  shown.kind === "message"
    ? shown.message.id === messageId
    : shown.kind === "sent-message" && shown.id === messageId;

/** Opens the run and superseded attempt folding the mentioned message, once per activation. */
export function useMentionFoldsFork(input: {
  request: MentionRequestFork | null;
  entries: ReadonlyArray<TimelineEntry>;
  foldRunIds: () => ReadonlyMap<string, RunId>;
  expandRun: (runId: RunId) => void;
  setExpandedAttemptIds: Dispatch<SetStateAction<ReadonlySet<RunAttemptId>>>;
}) {
  const { request } = input;
  const [expandedFor, setExpandedFor] = useState<string | null>(null);
  if (!request && expandedFor !== null) setExpandedFor(null);
  const entry =
    request && expandedFor !== request.key
      ? input.entries.find((candidate) => showsMentionFork(candidate, request.messageId))
      : undefined;
  if (request && entry) {
    setExpandedFor(request.key);
    const runId = input.foldRunIds().get(entry.id);
    if (runId) input.expandRun(runId);
    const attempt = entry.attempt;
    if (attempt?.status === "superseded")
      input.setExpandedAttemptIds((previous) => new Set(previous).add(attempt.id));
  }
}

/** Returns a render-phase check that expands the queue once when the mention targets a queued run. */
export function useQueuedMentionRevealFork(environmentId: EnvironmentId, threadId: ThreadId) {
  const [revealed, setRevealed] = useState<string | null>(null);
  const mention = useMentionRequestFork(scopedThreadKey(scopeThreadRef(environmentId, threadId)));
  return (items: ReadonlyArray<{ readonly messageId?: string | null }>, reveal: () => void) => {
    if (
      mention !== null &&
      items.some((item) => item.messageId === mention.messageId) &&
      revealed !== mention.key
    ) {
      setRevealed(mention.key);
      reveal();
    }
  };
}
type MentionRequest = MentionRequestFork;

const MENTION_ARRIVAL_GRACE_MS = 5_000;
type LoadThrough = Parameters<typeof loadCitedHistory>[0]["loadThrough"];

/**
 * A reopened thread shows its retained snapshot as live until the stream replays what it missed,
 * so a fresh mention first reads as missing. It gets one grace to arrive before it counts as gone,
 * taken before paging when newer than the thread: paging toward it would read all older history.
 */
export function mentionHistoryReadersFork(
  registry: AtomRegistry.AtomRegistry,
  snapshot: Atom.Atom<CitedThreadSnapshot | null>,
  signal: AbortSignal,
  loadThrough: LoadThrough,
  fresh: () => boolean,
) {
  const arrived = Atom.make((get) => {
    const value = get(snapshot);
    return value?.message ? value : null;
  });
  let waited = false;
  const awaitArrival = async () => {
    if (waited || signal.aborted) return false;
    waited = true;
    const grace = new AbortController();
    const timer = setTimeout(() => grace.abort(), MENTION_ARRIVAL_GRACE_MS);
    const value = await waitForSettledThread(
      registry,
      arrived,
      AbortSignal.any([signal, grace.signal]),
    );
    clearTimeout(timer);
    return value !== null;
  };
  return {
    readThread: async () => {
      const value = await waitForSettledThread(registry, snapshot, signal);
      if (value?.message !== null || value.loadFailed) return value;
      if (value.hasMoreHistory && (waited || !fresh())) return value;
      await awaitArrival();
      return signal.aborted ? null : waitForSettledThread(registry, snapshot, signal);
    },
    loadThrough: async (): ReturnType<LoadThrough> => {
      const result = await loadThrough();
      if (result._tag !== "noop" && result._tag !== "error") return result;
      return (await awaitArrival()) ? { _tag: "loaded" } : result;
    },
  };
}

const mentionHistory = Atom.family((request: MentionRequest) => {
  const ref = { environmentId: request.environmentId, threadId: request.threadId };
  const snapshot = Atom.make((get) => {
    const thread = get(environmentThreadDetails.quietThreadAtom(ref));
    if (
      thread &&
      getUserQueuedThreadRuns(thread.projection).some(
        (run) => run.userMessageId === request.messageId,
      )
    ) {
      return { message: "assistant" as const, hasMoreHistory: false, deferredTurnFolds: 0 };
    }
    const value = citedThreadSnapshot({
      thread,
      history: get(environmentThreadDetails.historyAtom(ref)),
      status: get(environmentThreadDetails.statusAtom(ref)),
      error: get(environmentThreadDetails.errorAtom(ref)),
      catchingUp: get(environmentThreadDetails.catchingUpAtom(ref)),
      messageId: request.messageId,
    });
    // The shared paging procedure accepts assistant messages; mentions target human messages.
    return value?.message === "other" ? { ...value, message: "assistant" as const } : value;
  });
  const fresh = (registry: AtomRegistry.AtomRegistry) => {
    const rows = AsyncResult.value(
      registry.get(mentions({ environmentId: request.environmentId, input: {} })),
    );
    const createdAt = Option.getOrNull(rows)?.find(
      (row) => row.threadId === request.threadId && row.messageId === request.messageId,
    )?.createdAt;
    const updatedAt = registry.get(environmentThreadDetails.updatedAtAtom(ref));
    return (
      createdAt !== undefined &&
      updatedAt !== null &&
      Date.parse(createdAt) > DateTime.toEpochMillis(updatedAt)
    );
  };
  return Atom.make((get): CitedHistory => {
    const controller = new AbortController();
    get.addFinalizer(() => controller.abort());
    void loadCitedHistory({
      signal: controller.signal,
      ...mentionHistoryReadersFork(
        get.registry,
        snapshot,
        controller.signal,
        async () => {
          const result = await runAtomCommand(
            get.registry,
            threadEnvironment.loadEarlierHistory,
            {
              environmentId: request.environmentId,
              input: {
                threadId: request.threadId,
                throughEntryId: request.messageId,
                detach: true,
              },
            },
            { label: "load mentioned message", reportFailure: false },
          );
          if (result._tag === "Success") return result.value;
          const resolve = await getMessages();
          return { _tag: "error", message: resolve(msg("Could not load message.")) };
        },
        () => fresh(get.registry),
      ),
    }).then((result) => {
      if (result._tag !== "aborted") get.setSelf({ _tag: result._tag });
    });
    return { _tag: "loading" };
  });
});
const noHistory = Atom.make<CitedHistory>({ _tag: "loading" });
const noThread = Atom.make(null);

export function useMentionNavigationFork({
  request,
  rows,
  listRef,
  viewport,
  ready,
  navigate,
}: {
  request: MentionRequest | null;
  rows: readonly MessagesTimelineRow[];
  listRef: RefObject<LegendListRef | null>;
  viewport: HTMLElement | null;
  ready: boolean;
  navigate: () => void;
}) {
  const history = useAtomValue(request ? mentionHistory(request) : noHistory);
  const thread = useAtomValue(
    request ? environmentThreadDetails.quietThreadAtom(request) : noThread,
  );
  const queued =
    request !== null &&
    thread !== null &&
    getUserQueuedThreadRuns(thread.projection).some(
      (run) => run.userMessageId === request.messageId,
    );
  const [finished, setFinished] = useState<string | null>(null);
  const onNavigate = useStableCallback(navigate);
  const rowIndex = request ? rows.findIndex((row) => showsMentionFork(row, request.messageId)) : -1;
  const pending = request !== null && finished !== request.key && history._tag !== "failed";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- positions the virtual list on the message selected from personal thread-card attention
  useEffect(() => {
    if (!pending) return;
    onNavigate();
    const list = listRef.current;
    if (!ready || !list || (!queued && rowIndex < 0) || !request) return;
    let active = true;
    const scroll = queued
      ? list.scrollToEnd({ animated: false })
      : list.scrollToIndex({ index: rowIndex, viewPosition: 0.35, animated: false });
    void scroll.then(
      () => {
        if (!active) return;
        if (queued) {
          const target = [
            ...(viewport?.querySelectorAll<HTMLElement>("[data-message-id]") ?? []),
          ].find((element) => element.dataset.messageId === request.messageId);
          target?.scrollIntoView({ block: "center", behavior: "instant" });
        }
        onNavigate();
        setFinished(request.key);
      },
      () => {
        if (active) setFinished(request.key);
      },
    );
    return () => {
      active = false;
    };
  }, [pending, ready, rowIndex, request, listRef, viewport, queued, onNavigate]);
  return {
    pending,
    failed: history._tag === "failed",
    rowId: pending && rowIndex >= 0 ? rows[rowIndex]?.id : undefined,
  };
}

export function useVisibleMentionReadsFork(
  viewport: HTMLElement | null,
  ref: ScopedThreadRef | null,
) {
  const canRead = useEnvironmentScope(ref?.environmentId ?? null, AuthOrchestrationReadScope);
  const byEnvironment = useMentionsFork();
  const unread = ref
    ? (byEnvironment.get(ref.environmentId) ?? []).filter((row) => row.threadId === ref.threadId)
    : [];
  const read = useStableCallback(useAtomCommand(readMentionFork));
  // A chat kept mounted under Settings reads nothing; showing it again re-observes rows in view.
  const hidden = use(HiddenThreadContext);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes visible human messages and records only the current recipient's mention receipts
  useEffect(() => {
    if (hidden || !canRead || !viewport || !ref || unread.length === 0) return;
    return observeVisibleMentionsFork({
      viewport,
      messageIds: unread.map((mention) => mention.messageId),
      onRead: (id) => {
        void read({
          environmentId: ref.environmentId,
          input: { threadId: ref.threadId, messageId: MessageId.make(id) },
        });
      },
    });
  }, [hidden, canRead, viewport, ref, unread, read]);
}

export function MentionOpenFailedFork({ failed }: { failed: boolean }) {
  return failed ? (
    <Alert variant="error" role="status" className="absolute inset-x-2 top-2 z-20">
      <AlertDescription>
        <T>Could not open the mentioned message.</T>
      </AlertDescription>
    </Alert>
  ) : null;
}
