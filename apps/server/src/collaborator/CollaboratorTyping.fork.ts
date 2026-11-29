// Fork-only (colleague-collab): who is writing in a shared or team thread's composer, with a
// read-only copy of their draft for those who joined. In memory only; a typist the server stops hearing from drops after `TYPING_TTL`.
import type { CollaboratorTypingStateFork, CollaboratorTypistFork } from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

// Clients heartbeat at least every two seconds while their draft is open.
const TYPING_TTL = Duration.seconds(5);

interface Typing {
  readonly threadId: string;
  readonly typist: CollaboratorTypistFork;
}

// A keepalive repeats the same draft, so only a change in who writes or what reaches viewers.
const sameState = (a: CollaboratorTypingStateFork, b: CollaboratorTypingStateFork) =>
  JSON.stringify(a) === JSON.stringify(b);

interface TypingContext {
  /** `draft`: the viewer joined, by a hand share or as the host; `presence`: team access alone. */
  readonly seen: "draft" | "presence" | undefined;
  /** Everyone the thread is shared with, in the order they joined. */
  readonly people: ReadonlyArray<string>;
  readonly you: string | undefined;
}

export const makeCollaboratorTyping = Effect.gen(function* () {
  const ref = yield* SubscriptionRef.make<ReadonlyArray<Typing>>([]);
  const expiries = yield* FiberMap.make<string>();
  const key = (threadId: string, { subject, device }: CollaboratorTypistFork) =>
    JSON.stringify([threadId, subject, device ?? null]);
  const same = (entry: Typing, threadId: string, typist: CollaboratorTypistFork) =>
    key(entry.threadId, entry.typist) === key(threadId, typist);
  const forget = (threadId: string, typist: CollaboratorTypistFork) =>
    SubscriptionRef.update(ref, (all) =>
      all.some((entry) => same(entry, threadId, typist))
        ? all.filter((entry) => !same(entry, threadId, typist))
        : all,
    );

  const start = Effect.fn("CollaboratorTypingFork.start")(function* (
    threadId: string,
    typist: CollaboratorTypistFork,
  ) {
    const entry = { threadId, typist };
    yield* SubscriptionRef.update(ref, (all) =>
      all.some((other) => same(other, threadId, typist))
        ? all.map((other) => (same(other, threadId, typist) ? entry : other))
        : [...all, entry],
    );
    // Each heartbeat restarts the countdown.
    yield* FiberMap.run(
      expiries,
      key(threadId, typist),
      Effect.sleep(TYPING_TTL).pipe(Effect.andThen(forget(threadId, typist))),
      { startImmediately: true },
    );
  });

  const remove = (threadId: string, match: (typist: CollaboratorTypistFork) => boolean) =>
    SubscriptionRef.get(ref).pipe(
      Effect.flatMap((all) =>
        Effect.forEach(
          all.filter((entry) => entry.threadId === threadId && match(entry.typist)),
          (entry) =>
            FiberMap.remove(expiries, key(threadId, entry.typist)).pipe(
              Effect.andThen(forget(threadId, entry.typist)),
            ),
          { discard: true },
        ),
      ),
    );

  /** Drops one device's draft; a person's other devices keep theirs. */
  const stop = Effect.fn("CollaboratorTypingFork.stop")(function* (
    threadId: string,
    { subject, device }: Pick<CollaboratorTypistFork, "subject" | "device">,
  ) {
    yield* remove(threadId, (typist) => typist.subject === subject && typist.device === device);
  });

  /** Drops every draft of the subject's, as unsharing does. */
  const drop = Effect.fn("CollaboratorTypingFork.drop")(function* (
    threadId: string,
    subject: string,
  ) {
    yield* remove(threadId, (typist) => typist.subject === subject);
  });

  return {
    start,
    stop,
    drop,
    /**
     * Everyone but `viewer` typing in the thread, re-emitted only on a change. A viewer who has
     * not joined sees only who types, so a draft's keystrokes reach them as no change.
     */
    state: (threadId: string, viewer: string, context: Stream.Stream<TypingContext>) =>
      Stream.zipLatestWith(
        context,
        SubscriptionRef.changes(ref),
        ({ seen, people, you }, all): CollaboratorTypingStateFork => ({
          shared: seen === "draft",
          ...(seen === "presence" ? { presenceOnly: true as const } : {}),
          typists:
            seen === undefined
              ? []
              : all.flatMap(({ threadId: id, typist: { draft, ...who } }) =>
                  id !== threadId || who.subject === viewer
                    ? []
                    : seen === "draft"
                      ? [draft === undefined ? who : { ...who, draft }]
                      : // Presence hides the draft, so one of only citations, kept while idle, is not typing.
                        draft === undefined || draft.text !== "" || draft.chips.length > 0
                        ? [who]
                        : [],
                ),
          ...(seen === "draft" ? { people } : {}),
          ...(you === undefined ? {} : { you, yourSubject: viewer }),
        }),
      ).pipe(Stream.changesWith(sameState)),
  };
});
