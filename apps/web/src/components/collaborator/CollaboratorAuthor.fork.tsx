// Fork-only (colleague-collab): on a collaborator's copy, the host's messages carry the host's name,
// as saved with the colleague, or "the host"; never "You".
import { useAtomValue } from "@effect/atom-react";
import {
  arrayElementsEqual,
  parseThreadKey,
  threadKey,
} from "@t3tools/client-runtime/state/entities";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useGT } from "gt-react";
import { use } from "react";

import { useThreadRouteRef } from "~/hooks/useThreadRouteTarget";
import { savedColleagueKeysAtomFork } from "~/state/colleagues.fork";
import { environmentPresentations } from "~/state/presentation";
import { environmentThreadDetails } from "~/state/threads";
import { MessageAuthorHeading } from "../chat/TimelineRowParts";
import { TimelineRowCtx, type TimelineRowSharedState } from "../chat/timelineRowContext";
import type { resolveUserMessagePresentation } from "@t3tools/client-runtime/user-message";
import { threadSharesSubscription, useCollaboratorSessionFork } from "./collaboratorAccess.fork";
import {
  colleagueLoginKeyFork,
  savedColleagueNamesFork,
  type ThreadLineAuthorFork,
} from "./colleaguePeople.logic.fork";
import { collaboratorsServedFork } from "./collaboratorShareDialogState.fork";
import { PersonAvatarFork, usePersonGitHubLoginFork } from "./PersonAvatar.fork";
import { useSharerNamesFork } from "./SharedThreadCard.fork";
import { collaboratorMessages } from "./useCollaboratorRequests.fork";

type Attribution = ReturnType<typeof resolveUserMessagePresentation>["attribution"];

function useHostLabel(environmentId: EnvironmentId) {
  const gt = useGT();
  const name = useSharerNamesFork().get(environmentId);
  return { name, label: name === undefined ? gt`The host` : gt`${{ name }} (host)` };
}

/** Above the host's message on a collaborator's copy. `announce` reads it out where no heading does. */
export function HostMessageNameFork({
  environmentId,
  attribution,
  announce = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly attribution: Attribution | undefined;
  readonly announce?: boolean;
}) {
  const collaborator = useCollaboratorSessionFork(environmentId);
  return collaborator && attribution === null ? (
    <HostName environmentId={environmentId} announce={announce} />
  ) : null;
}

function HostName({
  environmentId,
  announce,
}: {
  readonly environmentId: EnvironmentId;
  readonly announce: boolean;
}) {
  const { name, label } = useHostLabel(environmentId);
  const githubLogin = usePersonGitHubLoginFork(environmentId)("host");
  return (
    <p className="me-1 text-2xs text-muted-foreground" aria-hidden={announce ? undefined : true}>
      <PersonAvatarFork
        name={name ?? label}
        githubLogin={githubLogin}
        size={14}
        className={INLINE_AVATAR_CLASS}
      />
      <span aria-hidden>{name ?? label}</span>
      <span className="sr-only">{label}</span>
    </p>
  );
}

/**
 * A collaborator's own messages carry their name, so each "You" heading on their copy is the host's.
 * A saved colleague's heading, or their agent's, drops upstream's "(guest)".
 */
export function useHostHeadingFork(heading: string) {
  const gt = useGT();
  const { activeThreadEnvironmentId: environmentId, threadRef } = use(TimelineRowCtx);
  const collaborator = useCollaboratorSessionFork(environmentId);
  const colleagueNames = useColleagueNamesFork(threadRef);
  if (collaborator && heading === gt({ context: "author of the user's own message" })`You`) {
    return <HostHeading environmentId={environmentId} />;
  }
  const colleague = colleagueNames.find((name) => heading === gt`${{ name }} (guest)`);
  // Not `MessageAuthorHeading`, which would check this name again.
  return colleague === undefined ? null : <h3 className="sr-only select-none">{colleague}</h3>;
}

function HostHeading({ environmentId }: { readonly environmentId: EnvironmentId }) {
  return <MessageAuthorHeading>{useHostLabel(environmentId).label}</MessageAuthorHeading>;
}

const INLINE_AVATAR_CLASS = "me-1 inline-grid align-middle";

/** The row's thread, or the routed one; none on a page with no thread. */
function useThreadRefFork() {
  const row = use(TimelineRowCtx) as TimelineRowSharedState | null;
  const routeThread = useThreadRouteRef();
  return row?.threadRef ?? routeThread;
}

/** The thread's shares, where its machine serves collaborators; null until they load. */
const threadSharesAtomFork = Atom.family((key: string) => {
  const { environmentId, threadId } = parseThreadKey(key);
  return Atom.make((get) =>
    collaboratorsServedFork(get(environmentPresentations.serverConfigsAtom), environmentId)
      ? AsyncResult.getOrElse(
          get(threadSharesSubscription({ environmentId, input: { threadId } })),
          () => null,
        )
      : null,
  );
});

const NO_SHARES = Atom.make(null);
const NO_COLLEAGUE_NAMES = Atom.make<ReadonlyArray<string>>([]);

/** Each thread's `savedColleagueNamesFork` over its loaded and waiting lines, once for all its rows. */
const colleagueNamesAtomFork = Atom.family((key: string) => {
  const { environmentId, threadId } = parseThreadKey(key);
  return Atom.make((get): ReadonlyArray<string> => {
    const sharedWith = get(threadSharesAtomFork(key))?.sharedWith ?? [];
    if (sharedWith.length === 0) return [];
    const waiting = AsyncResult.getOrElse(
      get(collaboratorMessages({ environmentId, input: {} })),
      () => null,
    );
    const projection = get(
      environmentThreadDetails.quietThreadAtom({ environmentId, threadId }),
    )?.projection;
    const lines: ThreadLineAuthorFork[] = (waiting ?? []).filter(
      (line) => line.threadId === threadId,
    );
    // Older history pages land only in `visibleTurnItems`.
    const older = (projection?.visibleTurnItems ?? []).flatMap(({ item }) =>
      item.type === "user_message" ? [item] : [],
    );
    for (const { context } of [...(projection?.messages ?? []), ...older]) {
      if (context?.guest) lines.push({ name: context.guest.name });
      if (context?.collaboratorFork) lines.push(context.collaboratorFork);
    }
    const linkGuest = projection?.thread.guestShare?.guestName;
    if (linkGuest) lines.push({ name: linkGuest });
    const saved = get(savedColleagueKeysAtomFork);
    const next = savedColleagueNamesFork(
      sharedWith,
      (subject) => saved.has(colleagueLoginKeyFork(environmentId, subject)),
      lines,
    );
    const previous = Option.getOrNull(get.self<ReadonlyArray<string>>());
    return previous !== null && arrayElementsEqual(previous, next) ? previous : next;
  });
});

function useColleagueNamesFork(thread: ScopedThreadRef | null) {
  return useAtomValue(
    thread === null ? NO_COLLEAGUE_NAMES : colleagueNamesAtomFork(threadKey(thread)),
  );
}

/** A saved colleague's name above their line, without the "(guest)" a screen reader would hear. */
export function useColleagueMessageNameFork(name: string) {
  return useColleagueNamesFork(useThreadRefFork()).includes(name) ? (
    <p className="me-1 text-2xs text-guest-foreground">
      <GuestPictureFork name={name} />
      {name}
    </p>
  ) : null;
}

/**
 * The face beside a guest's or collaborator's name above their message. The message carries only
 * their name, so it is matched among the thread's people for their subject; none on a page with no
 * thread, as a guest's own.
 */
export function GuestPictureFork({ name }: { readonly name: string }) {
  const thread = useThreadRefFork();
  const shares = useAtomValue(
    thread === null ? NO_SHARES : threadSharesAtomFork(threadKey(thread)),
  );
  const loginOf = usePersonGitHubLoginFork(thread?.environmentId ?? null);
  if (thread === null) return null;
  const matches = shares?.sharedWith.filter((person) => person.name === name) ?? [];
  return (
    <PersonAvatarFork
      name={name}
      githubLogin={matches.length === 1 ? loginOf(matches[0]!.subject) : undefined}
      size={14}
      className={INLINE_AVATAR_CLASS}
    />
  );
}
