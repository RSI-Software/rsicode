// Fork-only (colleague-collab): a shared thread's hover card says who has it. Mine: people icon,
// with a link badge when a guest has it by link; shared with me: a person with an arrow in.
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ArrowDownLeftIcon, LinkIcon, UserRoundIcon, UsersIcon } from "lucide-react";
import type { ReactNode } from "react";

import { colleagueNamesAtomFork, personGitHubLoginsAtomFork } from "~/state/colleagues.fork";
import { environmentSummaries } from "~/state/presentation";
import { colleagueLoginKeyFork } from "./colleaguePeople.logic.fork";
import { PersonAvatarFork } from "./PersonAvatar.fork";
import { hostNamesAtomFork, sharedWithAtomFork, type SharedWithFork } from "./colleagueShare.fork";

/** Who shared each environment's threads: the colleagues saved on this app's own server. */
export function useSharerNamesFork() {
  return useAtomValue(colleagueNamesAtomFork);
}

/**
 * Shared with me: the saved colleague on its environment (null for a one-time guest copy), the
 * host's own name when known, their machine's own label and GitHub login, and whether I read it only
 * through their team project. Mine: who I shared it with, colleagues and guests, and whether its
 * project is a team project.
 */
export type SharedCardFork =
  | {
      readonly from: string | null;
      readonly host: string | null;
      readonly machine: string | null;
      readonly githubLogin: string | undefined;
      readonly viaTeam: boolean;
    }
  | { readonly sharedWith: SharedWithFork; readonly team: boolean };

const TEAM_ONLY: SharedCardFork = { sharedWith: { colleagues: [], guests: [] }, team: true };

/**
 * One read for the whole list. A thread of mine shared only through its team project still says,
 * on its hover card, that all colleagues read it (`sharingFork`).
 */
export function useSharedCardPropsFork() {
  const nameByEnvironment = useSharerNamesFork();
  const hostByEnvironment = useAtomValue(hostNamesAtomFork);
  const githubLogins = useAtomValue(personGitHubLoginsAtomFork);
  // The catalog's own labels: the sidebar's labels name a colleague's machine after them.
  const machineByEnvironment = new Map(
    useAtomValue(environmentSummaries.identitiesAtom).map(
      ({ environmentId, label }) => [environmentId, label] as const,
    ),
  );
  const sharedWithByThread = useAtomValue(sharedWithAtomFork);
  return (
    thread: {
      readonly environmentId: EnvironmentId;
      readonly id: ThreadId;
      readonly collaboratorFork?: string | undefined;
      readonly collaboratorViaTeamFork?: boolean | undefined;
    },
    project: { readonly teamFork?: boolean | undefined } | undefined,
  ): { readonly sharedByFork?: SharedCardFork; readonly sharingFork?: SharedCardFork } => {
    // A frozen copy is no longer shared: the host stopped.
    if (thread.collaboratorFork === "frozen") return {};
    if (thread.collaboratorFork !== undefined) {
      return {
        sharedByFork: {
          from: nameByEnvironment.get(thread.environmentId) ?? null,
          host: hostByEnvironment.get(thread.environmentId) ?? null,
          machine: machineByEnvironment.get(thread.environmentId) ?? null,
          githubLogin: githubLogins.get(colleagueLoginKeyFork(thread.environmentId, "host")),
          viaTeam: thread.collaboratorViaTeamFork === true,
        },
      };
    }
    const sharedWith = sharedWithByThread.get(
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
    );
    const team = project?.teamFork === true;
    if (sharedWith !== undefined) return { sharedByFork: { sharedWith, team } };
    return team ? { sharingFork: TEAM_ONLY } : {};
  };
}

const BADGE_CLASS =
  "absolute -right-1 -bottom-1 size-2.5 rounded-full bg-popover text-muted-foreground";

/** An icon with a small badge on its lower corner. */
function BadgedFork({
  children,
  badge,
}: {
  readonly children: ReactNode;
  readonly badge: ReactNode;
}) {
  return (
    <span aria-hidden className="relative inline-flex shrink-0">
      {children}
      {badge}
    </span>
  );
}

/** Shared with me: a person with a small arrow pointing in. */
function ReceivedIconFork({ className }: { readonly className: string }) {
  return (
    <BadgedFork badge={<ArrowDownLeftIcon strokeWidth={3} className={BADGE_CLASS} />}>
      <UserRoundIcon className={className} />
    </BadgedFork>
  );
}

/** Mine: people, with a link badge when a guest has it by link. */
function SharedIconFork({
  className,
  guests,
}: {
  readonly className: string;
  readonly guests: boolean;
}) {
  if (!guests) return <UsersIcon aria-hidden className={className} />;
  return (
    <BadgedFork badge={<LinkIcon strokeWidth={3} className={BADGE_CLASS} />}>
      <UsersIcon className={className} />
    </BadgedFork>
  );
}

/** The hover card's sharing row: an icon, then who has it. */
export function ThreadHoverCardSharingFork({
  share,
}: {
  readonly share: SharedCardFork | undefined;
}) {
  const gt = useGT();
  if (share === undefined) return null;
  // Shared with me: the host row above names who has it (`ThreadHoverCardHostFork`).
  if (!("sharedWith" in share)) {
    return (
      <div className="flex min-w-0 items-center gap-2">
        <ReceivedIconFork className="size-3 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate text-muted-foreground">
          {share.viaTeam ? gt`Team project` : gt`Shared with you`}
        </span>
      </div>
    );
  }
  const { colleagues, guests } = share.sharedWith;
  const people = [
    ...colleagues.map((person) => ({ ...person, guest: false })),
    ...guests.map((name) => ({ name, githubLogin: undefined, guest: true })),
  ];
  return (
    <div className="flex min-w-0 items-start gap-2">
      <SharedIconFork
        className="mt-0.5 size-3 shrink-0 text-muted-foreground"
        guests={guests.length > 0}
      />
      <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
        {share.team ? <span className="text-muted-foreground">{gt`All colleagues`}</span> : null}
        {people.map(({ name, githubLogin, guest }, index) => (
          <span
            // oxlint-disable-next-line react/no-array-index-key -- two people can share a name
            key={`${index}:${name}`}
            className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-foreground/75"
          >
            {guest ? (
              <BadgedFork badge={<LinkIcon strokeWidth={3} className={BADGE_CLASS} />}>
                <PersonAvatarFork name={name} />
              </BadgedFork>
            ) : (
              <PersonAvatarFork name={name} githubLogin={githubLogin} />
            )}
            <span className="min-w-0 truncate">{name}</span>
          </span>
        ))}
      </div>
    </div>
  );
}
