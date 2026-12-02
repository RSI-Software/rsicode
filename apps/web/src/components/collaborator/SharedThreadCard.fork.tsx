// Fork-only (colleague-collab): a shared thread carries an icon mark on its sidebar card, and its
// hover card says who has it. Mine: people icon, with a link badge when a guest has it by link;
// shared with me: a person with an arrow in.
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ArrowDownLeftIcon, LinkIcon, UserRoundIcon, UsersIcon } from "lucide-react";
import type { ReactNode } from "react";

import {
  colleagueGitHubLoginByEnvironmentAtomFork,
  colleagueNamesAtomFork,
} from "~/state/colleagues.fork";
import { environmentSummaries } from "~/state/presentation";
import { PersonAvatarFork } from "./PersonAvatar.fork";
import { hostNamesAtomFork, sharedWithAtomFork, type SharedWithFork } from "./colleagueShare.fork";

export const SHARED_THREAD_CARD_CLASS_FORK =
  "before:absolute before:inset-y-2 before:start-0 before:w-0.5 before:rounded-full before:bg-primary/70";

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
 * One read for the whole list. A thread of mine shared only through its team project gets no mark;
 * its hover card still says all colleagues read it (`sharingFork`).
 */
export function useSharedCardPropsFork() {
  const nameByEnvironment = useSharerNamesFork();
  const hostByEnvironment = useAtomValue(hostNamesAtomFork);
  const githubLoginByEnvironment = useAtomValue(colleagueGitHubLoginByEnvironmentAtomFork);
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
    // A frozen copy is no longer shared: the host stopped, so it carries no mark.
    if (thread.collaboratorFork === "frozen") return {};
    if (thread.collaboratorFork !== undefined) {
      return {
        sharedByFork: {
          from: nameByEnvironment.get(thread.environmentId) ?? null,
          host: hostByEnvironment.get(thread.environmentId) ?? null,
          machine: machineByEnvironment.get(thread.environmentId) ?? null,
          githubLogin: githubLoginByEnvironment.get(thread.environmentId),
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

/** The card's accessible name stays the title; this describes it, so focus also says who has it. */
export const sharedByIdFork = (threadKey: string) => `sidebar-shared-by-${threadKey}`;

const ICON_CLASS = "size-3.5 shrink-0 text-primary";

const BADGE_CLASS = "absolute -right-1 -bottom-1 size-2.5 rounded-full";
// Each badge's ring matches the surface it sits on: the sidebar card, or the hover card.
const CARD_BADGE_CLASS = `${BADGE_CLASS} bg-sidebar text-primary`;
const HOVER_BADGE_CLASS = `${BADGE_CLASS} bg-popover text-muted-foreground`;
type IconProps = { readonly className: string; readonly badgeClass: string };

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
function ReceivedIconFork({ className, badgeClass }: IconProps) {
  return (
    <BadgedFork badge={<ArrowDownLeftIcon strokeWidth={3} className={badgeClass} />}>
      <UserRoundIcon className={className} />
    </BadgedFork>
  );
}

/** Mine: people, with a link badge when a guest has it by link. */
function SharedIconFork({
  className,
  badgeClass,
  guests,
}: IconProps & { readonly guests: boolean }) {
  if (!guests) return <UsersIcon aria-hidden className={className} />;
  return (
    <BadgedFork badge={<LinkIcon strokeWidth={3} className={badgeClass} />}>
      <UsersIcon className={className} />
    </BadgedFork>
  );
}

function useShareLabelFork() {
  const gt = useGT();
  return (share: SharedCardFork) => {
    if ("sharedWith" in share) {
      const { colleagues, guests } = share.sharedWith;
      const names = [...colleagues, ...guests.map((name) => gt("{name} (guest)", { name }))].join(
        ", ",
      );
      return share.team
        ? gt("Shared with {names} and all colleagues", { names })
        : gt("Shared with {names}", { names });
    }
    if (share.viaTeam) return gt("Team project");
    const from = share.from ?? share.host;
    return from === null ? gt("Shared with you") : gt("Shared by {name}", { name: from });
  };
}

/** The card's mark: icon only, so it never crowds out the machine label. */
export function SharedByFork({
  id,
  share,
}: {
  readonly id: string;
  readonly share: SharedCardFork;
}) {
  const label = useShareLabelFork()(share);
  return (
    <span role="img" aria-label={label} className="inline-flex shrink-0 items-center">
      <span id={id} className="sr-only">
        {label}
      </span>
      {"sharedWith" in share ? (
        <SharedIconFork
          className={ICON_CLASS}
          badgeClass={CARD_BADGE_CLASS}
          guests={share.sharedWith.guests.length > 0}
        />
      ) : (
        <ReceivedIconFork className={ICON_CLASS} badgeClass={CARD_BADGE_CLASS} />
      )}
    </span>
  );
}

/** The hover card's sharing row: the card's mark, then who has it. */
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
        <ReceivedIconFork
          className="size-3 shrink-0 text-muted-foreground"
          badgeClass={HOVER_BADGE_CLASS}
        />
        <span className="min-w-0 truncate text-muted-foreground">
          {share.viaTeam ? gt("Team project") : gt("Shared with you")}
        </span>
      </div>
    );
  }
  const { colleagues, guests } = share.sharedWith;
  const people = [
    ...colleagues.map((name) => ({ name, guest: false })),
    ...guests.map((name) => ({ name, guest: true })),
  ];
  return (
    <div className="flex min-w-0 items-start gap-2">
      <SharedIconFork
        className="mt-0.5 size-3 shrink-0 text-muted-foreground"
        badgeClass={HOVER_BADGE_CLASS}
        guests={guests.length > 0}
      />
      <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
        {share.team ? <span className="text-muted-foreground">{gt("All colleagues")}</span> : null}
        {people.map(({ name, guest }, index) => (
          <span
            // oxlint-disable-next-line react/no-array-index-key -- two people can share a name
            key={`${index}:${name}`}
            className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-foreground/75"
          >
            {guest ? (
              <BadgedFork badge={<LinkIcon strokeWidth={3} className={HOVER_BADGE_CLASS} />}>
                <PersonAvatarFork name={name} />
              </BadgedFork>
            ) : (
              <PersonAvatarFork name={name} />
            )}
            <span className="min-w-0 truncate">{name}</span>
          </span>
        ))}
      </div>
    </div>
  );
}
