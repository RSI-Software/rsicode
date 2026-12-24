import { assert, it } from "@effect/vitest";
import type { CollaboratorPresenceFeedFork } from "@t3tools/contracts/collaborator.fork";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  makeCollaboratorPresence,
  type PresenceContext,
  TYPING_TTL,
  VIEWING_TTL,
} from "./CollaboratorPresence.fork.ts";

const shared = ThreadId.make("thread-shared");
const team = ThreadId.make("thread-team");
const hidden = ThreadId.make("thread-hidden");
const sam = { subject: "colleague:sam", name: "Sam", device: "a" };
const draft = (text: string) => ({ text, truncated: false, chips: [] });

// The host views a thread shared with Sam; Sam and the host's team thread need presence to show.
const context: PresenceContext = {
  participants: new Map([
    [
      shared,
      new Map([
        ["host", undefined],
        [sam.subject, sam.name],
      ]),
    ],
  ]),
  hostName: "Hana",
};

const watch = Effect.fn(function* (viewer: string) {
  const presence = yield* makeCollaboratorPresence;
  const seen = yield* Queue.unbounded<CollaboratorPresenceFeedFork>();
  yield* presence
    .feed(viewer, Stream.make(context), (threadId) => Effect.succeed(threadId !== hidden))
    .pipe(
      Stream.runForEach((feed) => Queue.offer(seen, feed)),
      Effect.forkChild,
    );
  return { presence, next: Queue.take(seen) };
});

const samIs = (state: "typing" | "viewing" | "away") => [
  { threadId: shared, people: [{ subject: sam.subject, name: "Sam", state }] },
];

it.effect("typing lapses to viewing, then away; an older client's straight to away", () =>
  Effect.gen(function* () {
    const { presence, next } = yield* watch("host");
    assert.deepStrictEqual(yield* next, samIs("away"));
    yield* presence.set(shared, { ...sam, draft: draft("Fix") }, { typing: true, viewing: true });
    assert.deepStrictEqual(yield* next, samIs("typing"));
    // A keystroke changes only the draft, which the feed never carries, so the next is the lapse.
    yield* presence.set(
      shared,
      { ...sam, draft: draft("Fix it") },
      { typing: true, viewing: true },
    );
    yield* TestClock.adjust(TYPING_TTL);
    assert.deepStrictEqual(yield* next, samIs("viewing"));
    yield* TestClock.adjust(VIEWING_TTL);
    assert.deepStrictEqual(yield* next, samIs("away"));
    yield* presence.set(shared, sam, { typing: true, viewing: undefined });
    assert.deepStrictEqual(yield* next, samIs("typing"));
    yield* TestClock.adjust(TYPING_TTL);
    assert.deepStrictEqual(yield* next, samIs("away"));
  }),
);

it.effect("an idle draft is viewing while looked at, and away once not", () =>
  Effect.gen(function* () {
    const { presence, next } = yield* watch("host");
    yield* next;
    yield* presence.set(shared, { ...sam, draft: draft("Fix") }, { typing: true, viewing: true });
    assert.deepStrictEqual(yield* next, samIs("typing"));
    // Gone idle, the draft keeps only its citations.
    const cited = { ...draft(""), citations: [] };
    yield* presence.set(shared, { ...sam, draft: cited }, { typing: true, viewing: true });
    assert.deepStrictEqual(yield* next, samIs("viewing"));
    yield* presence.set(shared, { ...sam, draft: cited }, { typing: true, viewing: false });
    assert.deepStrictEqual(yield* next, samIs("away"));
  }),
);

it.effect("leaving drops one device at once; the best device's state shows", () =>
  Effect.gen(function* () {
    const { presence, next } = yield* watch("host");
    yield* next;
    yield* presence.set(shared, sam, { typing: false, viewing: true });
    assert.deepStrictEqual(yield* next, samIs("viewing"));
    yield* presence.set(shared, { ...sam, device: "b" }, { typing: true, viewing: true });
    assert.deepStrictEqual(yield* next, samIs("typing"));
    yield* presence.stop(shared, { subject: sam.subject, device: "b" });
    assert.deepStrictEqual(yield* next, samIs("viewing"));
    yield* presence.stop(shared, sam);
    assert.deepStrictEqual(yield* next, samIs("away"));
  }),
);

it.effect("shows only readable threads, never the viewer, and names the host", () =>
  Effect.gen(function* () {
    const { presence, next } = yield* watch(sam.subject);
    // Sam sees the host as away, named, and never themself.
    const hostAway = {
      threadId: shared,
      people: [{ subject: "host", name: "Hana", state: "away" as const }],
    };
    assert.deepStrictEqual(yield* next, [hostAway]);
    yield* presence.set(shared, sam, { typing: true, viewing: true });
    yield* presence.set(hidden, { subject: "host" }, { typing: false, viewing: true });
    yield* presence.set(team, { subject: "host" }, { typing: false, viewing: true });
    assert.deepStrictEqual(yield* next, [
      hostAway,
      { threadId: team, people: [{ subject: "host", name: "Hana", state: "viewing" as const }] },
    ]);
  }),
);
