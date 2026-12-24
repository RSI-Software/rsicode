import type { PullRequestRef } from "@t3tools/contracts/pullRequest";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Stream from "effect/Stream";

import type * as ProjectionStore from "./ProjectionStore.ts";
import {
  threadPullRequestKeyOf,
  visibleThreadPullRequests,
} from "../sourceControl/threadPullRequests.ts";

// Matches PullRequestService's CHECKS_CACHE_TTL (15s).
const CHECKS_CACHE_TTL_MS_FORK = 15_000;

/**
 * True while `feeds` holds a running host-event fiber for `pullRequest`.
 * A host whose `changeRequestEvents` ends immediately (e.g. GitHub without App sign-in or
 * refused `/event-subscriptions`) exits its fiber, removing the entry so check polling takes over.
 */
export const hasActiveFeedFork = (
  feeds: FiberMap.FiberMap<string> | undefined,
  pullRequest: string,
): Effect.Effect<boolean> =>
  feeds === undefined ? Effect.succeed(false) : FiberMap.has(feeds, pullRequest);

/**
 * Invalidates only if the initial read is still inside the 15s checks/fingerprint cache TTL,
 * avoiding steady-state detail-cache busting on the 20s poll cadence while preventing a stale
 * first poll right after watch start from pushing wake latency past 30s.
 */
export const invalidateIfFreshReadFork = (
  lastReadAt: number,
  invalidate: () => Effect.Effect<void>,
): Effect.Effect<void> =>
  Effect.flatMap(Clock.currentTimeMillis, (now) =>
    now - lastReadAt < CHECKS_CACHE_TTL_MS_FORK ? invalidate() : Effect.void,
  );

/**
 * Reads each newly watched pull request immediately and starts its host-event feed right away
 * so live GitHub App feeds attach before the next 2m sweep and skip unnecessary check polls.
 */
export const readAndFollowFork = Effect.fn("PullRequestWatchReactor.readAndFollow")(
  function* (input: {
    readonly pullRequests: ReadonlySet<string>;
    readonly threadId: ThreadId;
    readonly projections: Pick<
      ProjectionStore.ProjectionStoreV2["Service"],
      "getThreadsWithPullRequests"
    >;
    readonly feeds: FiberMap.FiberMap<string>;
    readonly changes: (reference: PullRequestRef) => Effect.Effect<Stream.Stream<void>>;
    readonly readOnChange: (pullRequest: string) => Effect.Effect<void>;
    readonly inBackgroundVcs: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
    readonly identityOf: (link: ThreadPullRequestLink) => Omit<PullRequestRef, "projectId">;
  }) {
    yield* Effect.forEach(input.pullRequests, input.readOnChange, { discard: true });
    yield* input.projections.getThreadsWithPullRequests(input.threadId).pipe(
      Effect.flatMap((threads) =>
        Effect.forEach(
          threads.flatMap((thread) =>
            visibleThreadPullRequests(thread.pullRequests ?? [])
              .filter(
                (link) =>
                  link.watch !== undefined && input.pullRequests.has(threadPullRequestKeyOf(link)),
              )
              .map((link) => ({
                pullRequest: threadPullRequestKeyOf(link),
                reference: { projectId: thread.projectId, ...input.identityOf(link) },
              })),
          ),
          ({ pullRequest, reference }) =>
            Effect.gen(function* () {
              if (yield* FiberMap.has(input.feeds, pullRequest)) return;
              const feed = yield* input.inBackgroundVcs(input.changes(reference));
              yield* FiberMap.run(
                input.feeds,
                pullRequest,
              )(
                input.inBackgroundVcs(
                  feed.pipe(
                    Stream.buffer({ capacity: 1, strategy: "sliding" }),
                    Stream.runForEach(() => input.readOnChange(pullRequest)),
                  ),
                ),
              );
            }),
          { discard: true },
        ),
      ),
      Effect.ignore,
    );
  },
);
