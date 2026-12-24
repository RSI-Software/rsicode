// Fork-only (colleague-collab): presence in shared threads. The open thread's composer reports
// viewing and typing, and shows each other person's unsent draft, read-only, above it; a team
// thread nobody joined shows only who is typing. One feed per environment says who views or
// types in every thread, for the sidebar.
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import type {
  CollaboratorDraftFork,
  CollaboratorParticipantFork,
  CollaboratorTypistFork,
} from "@t3tools/contracts/collaborator.fork";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg, useGT, useMessages } from "gt-react";
import { useContext, useEffect, useRef } from "react";

import {
  type ComposerThreadTarget,
  type DraftId,
  useComposerDraftStore,
} from "~/composerDraftStore";
import { connectionAtomRuntime } from "~/connection/runtime";
import { randomUUID } from "~/lib/utils";
import { useServerConfigs } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { Badge } from "../ui/badge";
import {
  collaboratorDraftFork,
  draftChipLabelFork,
  draftTextFork,
  withinActive,
} from "./collaboratorDraft.fork";

export const typingSubscription = createEnvironmentRpcSubscriptionAtomFamily(
  connectionAtomRuntime,
  {
    label: "environment-data:collaborator:typing",
    tag: WS_METHODS.collaboratorSubscribeTypingFork,
  },
);

const presenceSubscription = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:collaborator:presence",
  tag: WS_METHODS.collaboratorSubscribePresenceFork,
  transform: Stream.map(
    (feed) => new Map(feed.map(({ threadId, people }) => [threadId, people] as const)),
  ),
});

const NO_PEOPLE: ReadonlyArray<CollaboratorParticipantFork> = [];
const NO_PEOPLE_ATOM = Atom.make(NO_PEOPLE);

// One atom per thread, so a change in one thread re-renders only the cards that read it.
const threadPresenceAtom = Atom.family((key: string) => {
  const [environmentId, threadId] = JSON.parse(key) as [EnvironmentId, ThreadId];
  return Atom.make((get) => {
    const feed = get(presenceSubscription({ environmentId, input: {} }));
    return AsyncResult.isSuccess(feed) ? (feed.value.get(threadId) ?? NO_PEOPLE) : NO_PEOPLE;
  }).pipe(Atom.withEquality((a, b) => JSON.stringify(a) === JSON.stringify(b)));
});

/**
 * @public Every other participant in the thread and whether they view, type or are away; one
 * feed per environment, re-sent only when someone's state changes. Excludes the viewer.
 */
export function useThreadPresenceFork(environmentId: EnvironmentId, threadId: ThreadId) {
  const served =
    useServerConfigs().get(environmentId)?.environment?.capabilities?.collaboratorsFork === true;
  return useAtomValue(
    served ? threadPresenceAtom(JSON.stringify([environmentId, threadId])) : NO_PEOPLE_ATOM,
  );
}

const setTypingCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "share typing",
  tag: WS_METHODS.collaboratorSetTypingFork,
  // A stop must not overtake the start before it.
  concurrency: {
    mode: "serial",
    key: ({ environmentId, input }) => JSON.stringify([environmentId, input.threadId]),
  },
});

/** The host as cites key them: never a collaborator's name, which needs a letter or digit. */
export const HOST_KEY = "";

// At most four sends a second while the draft changes, the last always arriving.
const THROTTLE_MS = 250;
// The server forgets a typist after five seconds without one, so a paused draft stays shown.
const KEEPALIVE_MS = 2_000;
// The server forgets a viewer after 45 seconds without one.
const VIEWING_KEEPALIVE_MS = 20_000;
// Someone who leaves the window open untouched this long is away.
const IDLE_MS = 120_000;
const ACTIVITY_EVENTS = ["pointerdown", "keydown", "wheel", "touchstart"] as const;

/** Viewing: the thread is open in a visible, focused window used within `IDLE_MS`. */
const viewingNow = (activeAt: number) =>
  document.visibilityState === "visible" && document.hasFocus() && Date.now() - activeAt < IDLE_MS;

interface TypingThread {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly collaboratorFork?: OrchestrationV2ThreadShell["collaboratorFork"];
}

/** Presence needs a live hand share: a frozen copy and a read-only team thread have none. */
export const typingServedFork = (access: OrchestrationV2ThreadShell["collaboratorFork"]) =>
  access !== "frozen" && access !== "read";

/** One subscription per open thread; heartbeats only while the server says someone sees it. */
export function CollaboratorTypingFork({
  thread,
  draftTarget,
}: {
  readonly thread: TypingThread;
  readonly draftTarget: ComposerThreadTarget;
}) {
  const served =
    useServerConfigs().get(thread.environmentId)?.environment?.capabilities?.collaboratorsFork ===
    true;
  return served && typingServedFork(thread.collaboratorFork) ? (
    <ThreadTyping
      environmentId={thread.environmentId}
      threadId={thread.id}
      // A queued-message edit types into a draft of its own.
      editDraftId={typeof draftTarget === "string" ? draftTarget : null}
    />
  ) : null;
}

function ThreadTyping({
  environmentId,
  threadId,
  editDraftId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly editDraftId: DraftId | null;
}) {
  const registry = useContext(RegistryContext);
  const state = useEnvironmentQuery(
    typingSubscription({ environmentId, input: { threadId } }),
  ).data;
  const seen = state?.shared === true ? "draft" : state?.presenceOnly === true ? "presence" : null;
  const typists = state?.typists ?? [];
  // Survives the restart when someone joins, so a draft being written shows at once.
  const editedAtRef = useRef(Number.NEGATIVE_INFINITY);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sends presence and the draft from outside React, so keystrokes never re-render; unsharing or unmount stops
  useEffect(() => {
    if (seen === null) return;
    const target = editDraftId ?? scopeThreadRef(environmentId, threadId);
    const readDraft = () => useComposerDraftStore.getState().getComposerDraft(target);
    // This composer's own slot, so a person's other devices never replace or stop its draft.
    const device = randomUUID();
    const send = (input: { typing: boolean; viewing?: boolean; draft?: CollaboratorDraftFork }) =>
      runAtomCommand(
        registry,
        setTypingCommand,
        { environmentId, input: { threadId, device, ...input } },
        { reportFailure: false, reportDefect: false },
      );
    let source = readDraft();
    // Whether the server holds this draft, so emptying it must say so.
    let open = false;
    let activeAt = Date.now();
    // Whether the server holds this composer as viewing.
    let viewing = false;
    let sentAt = Number.NEGATIVE_INFINITY;
    let sending = false;
    let pending = false;
    let closed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let dueAt = Number.POSITIVE_INFINITY;
    const flushAfter = (delay: number) => {
      if (Date.now() + delay >= dueAt) return;
      clearTimeout(timer);
      dueAt = Date.now() + delay;
      timer = setTimeout(flush, delay);
    };
    const throttled = () => Math.max(0, THROTTLE_MS - (Date.now() - sentAt));
    // One send in flight at a time; changes meanwhile coalesce into the next.
    const flush = () => {
      dueAt = Number.POSITIVE_INFINITY;
      if (sending) {
        pending = true;
        return;
      }
      const active = withinActive(
        collaboratorDraftFork(source, threadId),
        Date.now() - editedAtRef.current,
      );
      // Presence says only that someone types, which cited passages alone are not.
      const draft =
        seen === "draft" || active === null || active.text !== "" || active.chips.length > 0
          ? active
          : null;
      const nowViewing = viewingNow(activeAt);
      if (draft === null && !open && !nowViewing && !viewing) return;
      open = draft !== null;
      viewing = nowViewing;
      sending = true;
      sentAt = Date.now();
      const input =
        seen === "draft" && draft !== null
          ? { typing: true, viewing, draft }
          : { typing: open, viewing };
      void send(input).then(() => {
        sending = false;
        if (closed) return;
        if (pending) {
          pending = false;
          flushAfter(throttled());
        } else if (open || viewing) {
          // Wakes at the idle deadline too, so going idle reads as away on time.
          const idleIn = viewing ? Math.max(0, activeAt + IDLE_MS - Date.now()) : Infinity;
          flushAfter(Math.min(open ? KEEPALIVE_MS : VIEWING_KEEPALIVE_MS, idleIn));
        }
      });
    };
    const unsubscribe = useComposerDraftStore.subscribe(() => {
      const next = readDraft();
      if (next === source) return;
      source = next;
      editedAtRef.current = Date.now();
      flushAfter(throttled());
    });
    // Only a change between viewing and away sends at once; the keepalive renews the rest.
    const recheck = () => {
      if (viewingNow(activeAt) !== viewing) flushAfter(throttled());
    };
    const onActivity = () => {
      activeAt = Date.now();
      recheck();
    };
    for (const type of ACTIVITY_EVENTS)
      window.addEventListener(type, onActivity, { passive: true });
    window.addEventListener("focus", recheck);
    window.addEventListener("blur", recheck);
    document.addEventListener("visibilitychange", recheck);
    // A draft already open, as after a reload, shares its citations without waiting for an edit.
    flush();
    return () => {
      closed = true;
      clearTimeout(timer);
      unsubscribe();
      for (const type of ACTIVITY_EVENTS) window.removeEventListener(type, onActivity);
      window.removeEventListener("focus", recheck);
      window.removeEventListener("blur", recheck);
      document.removeEventListener("visibilitychange", recheck);
      if (open || viewing) void send({ typing: false });
    };
  }, [registry, environmentId, threadId, editDraftId, seen]);

  // A draft of only this thread's citations shows on the cited passages instead.
  const writing = typists.filter(
    ({ draft }) => draft === undefined || draft.text !== "" || draft.chips.length > 0,
  );
  return writing.length === 0 ? null : (
    <div className="mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-2 px-3 pb-2">
      {writing.map((typist) => (
        <DraftPreview key={`${typist.subject}:${typist.device ?? ""}`} typist={typist} />
      ))}
    </div>
  );
}

const KIND_NAMES: Readonly<Record<string, string>> = {
  image: msg("Image"),
  file: msg("File"),
  terminal: msg("Terminal"),
  "review-comment": msg("Review comment"),
  "preview-annotation": msg("Preview annotation"),
  thread: msg("Thread"),
  response: msg("Response"),
  environment: msg("Environment"),
  citation: msg("Citation"),
};

// A kind this client does not know yet shows as its own words.
const kindName = (kind: string, messages: ReturnType<typeof useMessages>) => {
  const known = KIND_NAMES[kind];
  if (known !== undefined) return messages(known);
  const spaced = kind.replace(/-/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

/** Static text, its end kept when clamped, since the latest words matter most. */
function DraftPreview({ typist }: { readonly typist: CollaboratorTypistFork }) {
  const gt = useGT();
  const messages = useMessages();
  const { name, draft } = typist;
  const caption =
    draft === undefined
      ? name === undefined
        ? gt`The host is typing…`
        : gt`${{ name }} is typing…`
      : name === undefined
        ? gt`The host is writing`
        : gt`${{ name }} is writing`;
  return (
    <figure className="flex min-w-0 flex-col gap-1 rounded-xl border border-dashed border-border bg-background px-3 py-2">
      <figcaption className="text-muted-foreground text-xs">{caption}</figcaption>
      {draft !== undefined && draft.text.trim() !== "" ? (
        <div className="flex max-h-[4lh] flex-col justify-end overflow-hidden text-foreground/80 text-sm">
          <p className="shrink-0 whitespace-pre-wrap wrap-anywhere">
            {draft.truncated ? "…" : null}
            {draftTextFork(draft, messages)}
          </p>
        </div>
      ) : null}
      {draft !== undefined && draft.chips.length > 0 ? (
        <ul className="flex flex-wrap gap-1">
          {draft.chips.map((chip, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- chips carry no id, and two can share a label
            <li key={index} className="flex min-w-0">
              <Badge variant="secondary" size="sm" className="max-w-56">
                <span className="min-w-0 truncate">
                  {gt`${{ kind: kindName(chip.kind, messages) }}: ${{ label: draftChipLabelFork(chip, messages) }}`}
                </span>
              </Badge>
            </li>
          ))}
        </ul>
      ) : null}
    </figure>
  );
}
