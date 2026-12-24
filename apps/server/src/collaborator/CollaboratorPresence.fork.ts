// Fork-only (colleague-collab): who views or types in a shared or team thread, with a read-only
// copy of a typist's draft for those who joined. In memory only; each state lapses unless renewed.
import type {
  CollaboratorParticipantFork,
  CollaboratorPresenceFeedFork,
  CollaboratorTypingStateFork,
  CollaboratorTypistFork,
} from "@t3tools/contracts/collaborator.fork";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

// Clients heartbeat at least every two seconds while typing, and every twenty while viewing.
export const TYPING_TTL = Duration.seconds(5);
export const VIEWING_TTL = Duration.seconds(45);

interface Presence {
  readonly threadId: ThreadId;
  readonly typist: CollaboratorTypistFork;
  readonly typing: boolean;
  /** `undefined` from an older client; `false` means typing in a window nobody looks at. */
  readonly viewing: boolean | undefined;
}

const sameJson = <A>(a: A, b: A) => JSON.stringify(a) === JSON.stringify(b);

// A draft of only citations, kept while idle, is reading, not typing.
const writing = (draft: CollaboratorTypistFork["draft"]) =>
  draft === undefined || draft.text !== "" || draft.chips.length > 0;

interface TypingContext {
  /** `draft`: the viewer joined, by a hand share or as the host; `presence`: team access alone. */
  readonly seen: "draft" | "presence" | undefined;
  /** Everyone the thread is shared with, in the order they joined. */
  readonly people: ReadonlyArray<string>;
  readonly you: string | undefined;
}

/** Every host session shows as this one person. */
export const HOST_SUBJECT = "host";

/** The people a viewer sees in each thread shared to or by them, present or not. */
export interface PresenceContext {
  /** By thread, each participant's subject to name; presence adds anyone else readable. */
  readonly participants: ReadonlyMap<ThreadId, ReadonlyMap<string, string | undefined>>;
  readonly hostName: string | undefined;
}

const RANK = { away: 0, viewing: 1, typing: 2 } as const;

export const makeCollaboratorPresence = Effect.gen(function* () {
  const ref = yield* SubscriptionRef.make<ReadonlyArray<Presence>>([]);
  const expiries = yield* FiberMap.make<string>();
  const key = (
    threadId: string,
    { subject, device }: Pick<CollaboratorTypistFork, "subject" | "device">,
  ) => JSON.stringify([threadId, subject, device ?? null]);
  const same = (entry: Presence, threadId: string, typist: CollaboratorTypistFork) =>
    key(entry.threadId, entry.typist) === key(threadId, typist);
  const update = (
    threadId: ThreadId,
    typist: CollaboratorTypistFork,
    f: (entry: Presence) => Presence | undefined,
  ) =>
    SubscriptionRef.update(ref, (all) =>
      all.some((entry) => same(entry, threadId, typist))
        ? all.flatMap((entry) => {
            if (!same(entry, threadId, typist)) return [entry];
            const next = f(entry);
            return next === undefined ? [] : [next];
          })
        : all,
    );

  /** A heartbeat: typing, viewing, or both; each restarts its countdown. */
  const set = Effect.fn("CollaboratorPresenceFork.set")(function* (
    threadId: ThreadId,
    typist: CollaboratorTypistFork,
    state: { readonly typing: boolean; readonly viewing: boolean | undefined },
  ) {
    const { draft: _draft, ...bare } = typist;
    const clean: Presence = { threadId, typist: state.typing ? typist : bare, ...state };
    yield* SubscriptionRef.update(ref, (all) =>
      all.some((other) => same(other, threadId, typist))
        ? all.map((other) => (same(other, threadId, typist) ? clean : other))
        : [...all, clean],
    );
    const lapse = Effect.gen(function* () {
      if (state.typing) {
        yield* Effect.sleep(TYPING_TTL);
        // A typist who stops sending stays viewing until that lapses too.
        yield* update(threadId, typist, (current) =>
          current.viewing ? { ...current, typing: false, typist: bare } : undefined,
        );
        if (!state.viewing) return;
      }
      yield* Effect.sleep(VIEWING_TTL);
      yield* update(threadId, typist, () => undefined);
    });
    yield* FiberMap.run(expiries, key(threadId, typist), lapse, { startImmediately: true });
  });

  const remove = (threadId: ThreadId, match: (typist: CollaboratorTypistFork) => boolean) =>
    SubscriptionRef.get(ref).pipe(
      Effect.flatMap((all) =>
        Effect.forEach(
          all.filter((entry) => entry.threadId === threadId && match(entry.typist)),
          (entry) =>
            FiberMap.remove(expiries, key(threadId, entry.typist)).pipe(
              Effect.andThen(update(threadId, entry.typist, () => undefined)),
            ),
          { discard: true },
        ),
      ),
    );

  /** One device leaves the thread; a person's other devices keep theirs. */
  const stop = Effect.fn("CollaboratorPresenceFork.stop")(function* (
    threadId: ThreadId,
    { subject, device }: Pick<CollaboratorTypistFork, "subject" | "device">,
  ) {
    yield* remove(threadId, (typist) => typist.subject === subject && typist.device === device);
  });

  /** Drops every device of the subject's, as unsharing does. */
  const drop = Effect.fn("CollaboratorPresenceFork.drop")(function* (
    threadId: ThreadId,
    subject: string,
  ) {
    yield* remove(threadId, (typist) => typist.subject === subject);
  });

  return {
    set,
    stop,
    drop,
    /**
     * Everyone but `viewer` typing in the thread, re-emitted only on a change. A viewer who has
     * not joined sees only who types, so a draft's keystrokes reach them as no change.
     */
    state: (threadId: ThreadId, viewer: string, context: Stream.Stream<TypingContext>) =>
      Stream.zipLatestWith(
        context,
        SubscriptionRef.changes(ref),
        ({ seen, people, you }, all): CollaboratorTypingStateFork => ({
          shared: seen === "draft",
          ...(seen === "presence" ? { presenceOnly: true as const } : {}),
          typists:
            seen === undefined
              ? []
              : all.flatMap(({ threadId: id, typing, viewing, typist: { draft, ...who } }) =>
                  id !== threadId || !typing || who.subject === viewer
                    ? []
                    : seen === "draft"
                      ? [draft === undefined ? who : { ...who, draft }]
                      : // With no draft to show, "is typing" is presence, as in the feed.
                        writing(draft) && viewing !== false
                        ? [who]
                        : [],
                ),
          ...(seen === "draft" ? { people } : {}),
          ...(you === undefined ? {} : { you, yourSubject: viewer }),
        }),
      ).pipe(Stream.changesWith(sameJson)),
    /**
     * Each readable thread's other participants and their best state across devices, re-emitted
     * only when someone's state changes, never on a draft's keystrokes.
     */
    feed: (
      viewer: string,
      context: Stream.Stream<PresenceContext>,
      reads: (threadId: ThreadId) => Effect.Effect<boolean>,
    ) =>
      Stream.zipLatest(context, SubscriptionRef.changes(ref)).pipe(
        Stream.mapEffect(([{ participants, hostName }, all]) =>
          Effect.gen(function* () {
            const threads = new Map<ThreadId, Map<string, CollaboratorParticipantFork>>();
            const named = (subject: string, name: string | undefined) => {
              const shown = name ?? (subject === HOST_SUBJECT ? hostName : undefined);
              return shown === undefined ? {} : { name: shown };
            };
            for (const [threadId, people] of participants) {
              const row = new Map<string, CollaboratorParticipantFork>();
              for (const [subject, name] of people) {
                if (subject !== viewer)
                  row.set(subject, { subject, ...named(subject, name), state: "away" });
              }
              threads.set(threadId, row);
            }
            // Presence in a thread outside the shares, as on a team thread, shows if readable.
            const outside = new Set(
              all.flatMap(({ threadId }) => (threads.has(threadId) ? [] : [threadId])),
            );
            const readable = new Set(yield* Effect.filter(outside, reads));
            for (const { threadId, typist, typing, viewing } of all) {
              // A draft left open in an unfocused or idle window is away, not typing.
              if (typist.subject === viewer || viewing === false) continue;
              const row =
                threads.get(threadId) ??
                (readable.has(threadId)
                  ? new Map<string, CollaboratorParticipantFork>()
                  : undefined);
              if (row === undefined) continue;
              threads.set(threadId, row);
              const known = row.get(typist.subject);
              const state: CollaboratorParticipantFork["state"] =
                typing && writing(typist.draft) ? "typing" : "viewing";
              if (known !== undefined && RANK[known.state] >= RANK[state]) continue;
              row.set(typist.subject, {
                subject: typist.subject,
                ...named(typist.subject, known?.name ?? typist.name),
                state,
              });
            }
            return [...threads].flatMap(([threadId, row]): CollaboratorPresenceFeedFork =>
              row.size === 0 ? [] : [{ threadId, people: [...row.values()] }],
            );
          }),
        ),
        Stream.changesWith(sameJson),
        // One span for the subscription; its per-change access reads share it.
        Stream.withSpan("CollaboratorPresenceFork.feed"),
      ),
  };
});
