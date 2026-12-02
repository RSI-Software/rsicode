// Fork-only (colleague-collab): a sidebar card's bottom-right says who is in the thread. Other
// people's faces, then the agent's icon; a ring says who views, a "…" who types, and an @ marks
// whoever mentioned you, person or agent.
import { useAtomValue } from "@effect/atom-react";
import type { CollaboratorMentionFork, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { T, Var, useGT } from "gt-react";
import { AtSignIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { usePrimaryEnvironmentId } from "~/state/environments";
import {
  colleagueGitHubLoginByEnvironmentAtomFork,
  colleagueGitHubLoginsAtomFork,
} from "~/state/colleagues.fork";
import {
  resolveSidebarRowLayout,
  type SidebarRowLayout,
  type SidebarRowLine,
} from "../sidebar/sidebarRowLayout";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  clusterOfFork,
  type ClusterPersonFork,
  MAX_SHOWN,
  mentionArrivedFork,
  mentionArrivesFork,
  mentionRevisionFork,
} from "./cardCluster.logic.fork";
import { useThreadPresenceFork } from "./CollaboratorPresence.fork";
import { hostNamesAtomFork } from "./colleagueShare.fork";
import { useMentionsFork } from "./MentionAttention.fork";
import { PersonAvatarFork } from "./PersonAvatar.fork";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";

/**
 * A card's cluster: whether it holds a mention (the card then reads as active), and the cluster
 * that takes the provider icon's place once anyone else or a mention is there.
 */
export function useCardClusterFork(environmentId: EnvironmentId, threadId: ThreadId) {
  const gt = useGT();
  const mentions = (useMentionsFork().get(environmentId) ?? []).filter(
    (mention) => mention.threadId === threadId,
  );
  const participants = useThreadPresenceFork(environmentId, threadId);
  const hostName =
    useAtomValue(hostNamesAtomFork).get(environmentId) ??
    gt({ context: "noun, person hosting a shared thread" })`Host`;
  // Each server allocates its own subjects, so only this app's own server's colleagues match.
  const ownLogins = useAtomValue(colleagueGitHubLoginsAtomFork);
  const primary = usePrimaryEnvironmentId();
  const logins = environmentId === primary ? ownLogins : NO_LOGINS;
  const hostLogin = useAtomValue(colleagueGitHubLoginByEnvironmentAtomFork).get(environmentId);
  // The cluster stands in for the provider icon, so hiding Provider hides it on every row layout.
  const providerShown = useClientSettings(
    (settings) =>
      !resolveSidebarRowLayout(settings.sidebarRowLayout).hidden.some(
        (token) => token.id === "agents",
      ),
  );
  const cluster = { environmentId, ...clusterOfFork({ participants, mentions, hostName }) };
  const shown = providerShown && (cluster.people.length > 0 || cluster.agentMention !== null);
  const id = `sidebar-cluster-${environmentId}-${threadId}`;
  return {
    active: mentions.length > 0,
    shown,
    /** The row's accessible name stays the title; this says who is there when it has focus. */
    describedBy: shown ? { "aria-describedby": id } : {},
    /**
     * Line folding treats a bare provider icon as empty; a shown cluster keeps its line instead.
     * A folder row merges every line but the title's into its bottom one.
     */
    keepLines: (layout: SidebarRowLayout, titleLine: SidebarRowLine, folder: boolean) => {
      const line = (["top", "middle", "bottom"] as const).find((candidate) =>
        layout[candidate].some((token) => token.id === "agents"),
      );
      if (!shown || line === undefined || line === titleLine) return {};
      if (folder) return { keepLines: ["bottom" as const] };
      return line === "top" ? {} : { keepLines: [...layout.keepLines, line] };
    },
    render: (agents: ReactNode) => (
      <CardClusterFork id={id} {...cluster} logins={logins} hostLogin={hostLogin} agents={agents} />
    ),
  };
}

const NO_LOGINS: ReadonlyMap<string, string> = new Map();

function PersonLineFork({ person }: { readonly person: ClusterPersonFork }) {
  const gt = useGT();
  const name = person.name;
  return (
    <span className="block">
      {person.mention !== null ? (
        <T>
          <Var>{name}</Var> mentioned you
        </T>
      ) : person.state === "typing" ? (
        gt`${{ name }} is typing…`
      ) : person.state === "viewing" ? (
        gt`${{ name }} is viewing`
      ) : (
        gt`${{ name }} is away`
      )}
    </span>
  );
}

function CardClusterFork(props: {
  readonly id: string;
  readonly environmentId: EnvironmentId;
  readonly people: readonly ClusterPersonFork[];
  readonly agentMention: CollaboratorMentionFork | null;
  readonly logins: ReadonlyMap<string, string>;
  readonly hostLogin: string | undefined;
  readonly agents: ReactNode;
}) {
  const shown = props.people.slice(0, MAX_SHOWN);
  const more = props.people.length - shown.length;
  const stacked = props.people.length >= MAX_SHOWN;
  const label = (
    <>
      {props.people.map((person) => (
        <PersonLineFork key={person.key} person={person} />
      ))}
      {props.agentMention === null ? null : (
        <span className="block">
          <T>
            <Var>{props.agentMention.senderName}</Var> mentioned you
          </T>
        </span>
      )}
    </>
  );
  return (
    <SharedTooltipTrigger
      render={
        <span data-testid="card-cluster" className="inline-flex shrink-0 items-center gap-2.5" />
      }
      side="top"
      label={label}
    >
      <span id={props.id} className="sr-only">
        {label}
      </span>
      {shown.length === 0 ? null : (
        <span
          aria-hidden
          className={cn("inline-flex items-center", stacked ? "-space-x-1" : "gap-2")}
        >
          {shown.map((person, index) => (
            <ClusterAvatarFork
              environmentId={props.environmentId}
              key={person.key}
              person={person}
              login={
                person.subject === "host"
                  ? props.hostLogin
                  : person.subject === null
                    ? undefined
                    : props.logins.get(person.subject)
              }
              z={shown.length - index}
            />
          ))}
          {more > 0 ? (
            <span
              className={cn(
                "z-0 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-muted px-0.75 font-semibold text-4xs text-muted-foreground",
                RING_CLASS,
                AWAY_RING_CLASS,
              )}
            >
              +{more}
            </span>
          ) : null}
        </span>
      )}
      {/* The @ sits top-right: bottom-right holds the provider's instance badge. */}
      <span
        aria-hidden
        className={cn(
          "inline-flex items-start justify-end",
          props.agentMention !== null && "[&_.opacity-60]:opacity-100",
        )}
      >
        <span className="peer inline-flex">{props.agents}</span>
        {props.agentMention?.sender?.kind !== "agent" ? null : (
          <>
            {/* A removed provider leaves no icon; the agent's recorded driver stands in. */}
            <ProviderInstanceIcon
              driverKind={props.agentMention.sender.driver}
              displayName={props.agentMention.senderName}
              size="compact"
              className="hidden peer-empty:inline-flex"
            />
            <MentionBadgeFork
              environmentId={props.environmentId}
              mention={props.agentMention}
              className="-mt-1.25 -mr-1.25"
            />
          </>
        )}
      </span>
    </SharedTooltipTrigger>
  );
}

// The sidebar-colored gap keeps overlapping faces apart.
const RING_CLASS = "ring-1 ring-offset-1 ring-offset-sidebar";
const AWAY_RING_CLASS = "ring-muted-foreground/50";
// Badges are absolute with no positioned box between them and the card, so a line's overflow clip
// never cuts them: their static position, in a flex box aligned to a corner, places them.
const BADGE_CLASS = "pointer-events-none absolute z-40 ring-1 ring-sidebar";

function ClusterAvatarFork(props: {
  readonly environmentId: EnvironmentId;
  readonly person: ClusterPersonFork;
  readonly login: string | undefined;
  readonly z: number;
}) {
  const { person } = props;
  const typing = person.state === "typing";
  return (
    <span
      data-state={person.state}
      className={cn("inline-flex items-end justify-end", typing && "me-1.25")}
      style={{ zIndex: props.z }}
    >
      <span
        className={cn(
          "flex size-4 rounded-full bg-sidebar transition-[scale,box-shadow] duration-200 motion-reduce:transition-none",
          RING_CLASS,
          person.state === "away" ? AWAY_RING_CLASS : "ring-success",
          typing && "scale-118",
        )}
      >
        <PersonAvatarFork
          name={person.name}
          githubLogin={props.login}
          className={cn(
            "transition-[opacity,filter] duration-200",
            person.state === "away" && "opacity-50 grayscale",
          )}
        />
      </span>
      {typing ? (
        <span
          className={cn(
            BADGE_CLASS,
            "-mt-1.25 -mr-1.75 flex h-2 w-3 items-center justify-center gap-px self-start rounded-full rounded-bl-xs border border-success bg-background motion-safe:not-inert:animate-mention-pop",
          )}
        >
          <i className="size-0.5 rounded-full bg-foreground" />
          <i className="size-0.5 rounded-full bg-foreground" />
          <i className="size-0.5 rounded-full bg-foreground" />
        </span>
      ) : null}
      {person.mention === null ? null : (
        <MentionBadgeFork
          environmentId={props.environmentId}
          mention={person.mention}
          className="-mr-1.25 -mb-1.25"
        />
      )}
    </span>
  );
}

interface MentionBadgePropsFork {
  readonly environmentId: EnvironmentId;
  readonly mention: CollaboratorMentionFork;
  readonly className: string;
}

function MentionBadgeFork(props: MentionBadgePropsFork) {
  const revision = mentionRevisionFork(props.environmentId, props.mention);
  // A newer mention remounts the badge, so its arrival plays.
  return <MentionBadgeBodyFork key={revision} revision={revision} {...props} />;
}

function MentionBadgeBodyFork({
  environmentId,
  mention,
  className,
  revision,
}: MentionBadgePropsFork & { readonly revision: string }) {
  // Fixed for this mount, so a re-render mid-motion never cuts it short.
  const [arriving] = useState(() => mentionArrivesFork(environmentId, mention));
  return (
    <>
      <span
        data-testid="card-cluster-mention"
        className={cn(
          BADGE_CLASS,
          "flex size-2.5 items-center justify-center rounded-full bg-primary text-primary-foreground",
          className,
          // The sidebar fades out an inert copy of a moving card; only the real card moves.
          arriving && "motion-safe:not-inert:animate-mention-pop",
        )}
        onAnimationStart={() => mentionArrivedFork(revision)}
      >
        <AtSignIcon className="size-2" strokeWidth={3} />
      </span>
      {arriving ? (
        // A sibling, not a child: the pop's scale would make the badge its containing block.
        <span
          className={cn(
            "pointer-events-none absolute z-40 size-2.5 rounded-full border-2 border-primary opacity-0 motion-safe:not-inert:animate-mention-ring",
            className,
          )}
        />
      ) : null}
    </>
  );
}
