// Fork-only (colleague-collab): the sidebar's inbox switch, and the threads its view lists. Every
// view is the normal sidebar list; a colleague's threads opened from theirs only ask the host.
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ThreadSearchScope } from "@t3tools/client-runtime/state/thread-search";
import { resolveOlderSettledScopes } from "@t3tools/client-runtime/state/thread-list";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  ConnectionBlockedError,
  connectionErrorText,
  type EnvironmentConnectionPhase,
  type EnvironmentConnectionPresentation,
  isHostCredentialRefusal,
} from "@t3tools/client-runtime/connection";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import { useGT, useMessages } from "gt-react";
import { ArrowLeftRightIcon, InboxIcon, LayersIcon, TriangleAlertIcon } from "lucide-react";

import { useProjects } from "~/state/entities";
import { environmentPresentations } from "~/state/presentation";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { Button } from "../ui/button";
import { Separator } from "../ui/separator";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  allSettledScopesFork,
  browsedMachinesAtomFork,
  colleagueInboxAtom,
  inboxProjectKeysFork,
  type InboxThreadFork,
  type InboxViewFork,
  inboxEmptyFoldersFork,
  inboxListsDraftFork,
  inboxListsThreadFork,
  inboxPinsFork,
  inboxSearchScopeFork,
  sharedInboxAvailableFork,
  teamProjectKeysFork,
} from "./colleagueInboxState.fork";
import type { CollaboratorRequestShellFork } from "./collaboratorRequests.logic.fork";
import {
  colleagueAttachFailuresAtomFork,
  colleaguePeopleAtomFork,
  refusedEnvironmentsAtomFork,
  removedColleagueMachinesAtomFork,
} from "~/state/colleagues.fork";
import { collaboratorErrorTextFork } from "./collaboratorErrors.fork";
import { useMentionedFamiliesFork } from "./MentionAttention.fork";
import { sharedWithAtomFork } from "./colleagueShare.fork";
import {
  useThreadFamiliesFork,
  useThreadsWithCollaboratorRequestsFork,
} from "./useCollaboratorRequests.fork";
import { PersonAvatarFork } from "./PersonAvatar.fork";

/** Each colleague once and the view the sidebar shows; a removed colleague's, or an unavailable Shared, falls back to mine. */
export function useColleagueInboxFork() {
  const colleagues = useAtomValue(colleaguePeopleAtomFork);
  const browsed = useAtomValue(browsedMachinesAtomFork);
  const sharedOutCount = useAtomValue(sharedWithAtomFork).size;
  const projects = useProjects();
  const sharedAvailable = sharedInboxAvailableFork(colleagues.length, sharedOutCount, projects);
  const stored = useAtomValue(colleagueInboxAtom);
  const browsing = colleagues.find((person) => browsed.has(person.key)) ?? null;
  const view: InboxViewFork =
    browsing?.key ??
    ((stored === "shared" || stored === "all") && sharedAvailable ? stored : "mine");
  const teamProjectKeys = teamProjectKeysFork(projects);
  const listsDraft = inboxListsDraftFork(
    view,
    teamProjectKeys,
    inboxProjectKeysFork(browsing === null ? NO_MACHINES : browsed, null, projects),
  );
  return { colleagues, browsing, browsed, view, sharedAvailable, teamProjectKeys, listsDraft };
}

const DOWN_PHASES: ReadonlySet<EnvironmentConnectionPhase> = new Set([
  "offline",
  "reconnecting",
  "error",
  "unsupported",
]);

/** Why the notice shows, untranslated: a saved attach failure, else the connection's error. */
interface UnreachableFork {
  readonly saved: boolean;
  readonly failure: unknown;
  readonly connection: EnvironmentConnectionPresentation | null;
  readonly revoked: boolean;
  /** The cause by its tag and fields, so a retry that rebuilds the same error is unchanged. */
  readonly key: string;
}

const causeKeyFork = (cause: unknown) => {
  try {
    return `${String(cause)}${JSON.stringify(cause)}`;
  } catch {
    return String(cause);
  }
};

const isConnectionBlockedFork = Schema.is(ConnectionBlockedError);

/** A saved attach failure where their server refused this one, which a new invite fixes. */
const isRefusalFork = (failure: unknown) =>
  Predicate.isTagged(failure, "ColleagueRevokedErrorFork") ||
  (isConnectionBlockedFork(failure) && isHostCredentialRefusal(failure));

const rankFork = (reason: UnreachableFork) =>
  (reason.revoked ? 4 : 0) + (reason.saved ? 2 : 0) + (reason.connection === null ? 0 : 1);

/**
 * Why no browsed machine answers this app, preferring a refusal, then a saved attach failure over
 * the connection's error. Null while any answers or still connects; equal by `key`, so a retry
 * that changes nothing re-renders nothing.
 */
const unreachableInboxAtomFork = Atom.make((get): UnreachableFork | null => {
  const failures = get(colleagueAttachFailuresAtomFork);
  const removed = get(removedColleagueMachinesAtomFork);
  const refused = get(refusedEnvironmentsAtomFork);
  let next: UnreachableFork | null = null;
  for (const id of get(browsedMachinesAtomFork)) {
    if (removed.has(id)) continue;
    const presentation = get(environmentPresentations.presentationAtom(id));
    const saved = failures.has(id);
    const up =
      presentation === null
        ? !saved
        : presentation.entry.enabled && !DOWN_PHASES.has(presentation.connection.phase);
    if (up) return null;
    const failure = failures.get(id);
    const connection = saved || !presentation?.connection.error ? null : presentation.connection;
    const reason: UnreachableFork = {
      saved,
      failure,
      connection,
      revoked: refused.has(id) || (saved && isRefusalFork(failure)),
      key: causeKeyFork(saved ? failure : [connection?.error, connection?.i18nError]),
    };
    if (next === null || rankFork(reason) > rankFork(next)) next = reason;
  }
  const previous = Option.getOrNull(get.self<UnreachableFork | null>());
  return previous !== null &&
    next !== null &&
    previous.saved === next.saved &&
    previous.key === next.key &&
    previous.revoked === next.revoked
    ? previous
    : next;
}).pipe(Atom.withLabel("colleague-inbox-unreachable-fork"));

type ColleagueInboxFork = ReturnType<typeof useColleagueInboxFork>;

interface InboxSidebarThreadFork extends InboxThreadFork {
  readonly id: ThreadId;
  readonly pinnedAt: string | null;
  readonly pinOrderKey: string | null;
}

const NOT_SHARED: ReadonlyMap<string, unknown> = new Map();
const NO_MACHINES: ReadonlySet<EnvironmentId> = new Set();

/**
 * The sidebar list's `threads` with their waiting requests and my pins only in My inbox, which of
 * them the inbox view lists, and the keys of those whose pin it hides, which no drag may move.
 * The list keeps every thread, so the Working shelf sees rows the view hides. Shared reads each
 * thread I shared by id, so shells that leave older settled threads out still list it.
 */
function useInboxSidebarThreadsFork<
  T extends InboxSidebarThreadFork & CollaboratorRequestShellFork,
>(
  { view, teamProjectKeys }: Pick<ColleagueInboxFork, "view" | "teamProjectKeys">,
  threads: readonly T[],
): {
  readonly threads?: readonly T[];
  readonly inboxListsFork?: (thread: T) => boolean;
  readonly pinHiddenFork?: ReadonlySet<string>;
} {
  useMentionedFamiliesFork(threads);
  const requested = useThreadsWithCollaboratorRequestsFork(threads);
  const listed = inboxPinsFork(view, requested);
  const sharedWith = useAtomValue(sharedWithAtomFork);
  useThreadFamiliesFork(view === "shared" || view === "all" ? sharedWith : NOT_SHARED, threads);
  const lists = useInboxListsFork({ view, teamProjectKeys });
  // A drag there would write an Active order the host refuses for a pinned thread.
  const pinHiddenFork =
    listed === requested
      ? undefined
      : new Set(
          requested
            .filter((thread) => thread.pinnedAt != null)
            .map((thread) => scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))),
        );
  return {
    ...(listed !== threads && { threads: listed }),
    ...(lists !== undefined && { inboxListsFork: lists }),
    ...(pinHiddenFork !== undefined && { pinHiddenFork }),
  };
}

const useInboxListsFork = <T extends InboxSidebarThreadFork>({
  view,
  teamProjectKeys,
}: Pick<ColleagueInboxFork, "view" | "teamProjectKeys">) => {
  const sharedWith = useAtomValue(sharedWithAtomFork);
  return inboxListsThreadFork(
    view,
    (thread: T) => sharedWith.has(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))),
    teamProjectKeys,
  );
};

/** The sidebar search's project scope in All, narrowed to what All lists; spread over upstream's. */
export function useInboxSearchScopeFork<T extends InboxSidebarThreadFork>(
  inbox: Pick<ColleagueInboxFork, "view" | "teamProjectKeys">,
  threads: readonly T[],
  projectScoped: boolean,
): ThreadSearchScope {
  const lists = useInboxListsFork<T>(inbox);
  const projects = useProjects();
  const listed = inbox.view === "all" && lists ? threads.filter(lists) : [];
  return inboxSearchScopeFork(projectScoped, inbox.view, projects, listed);
}

/**
 * The sidebar list input the inbox view overrides: its project scope (so Settled follows it),
 * threads, and empty folders. Spread over upstream's.
 */
export function useInboxSidebarListFork(
  inbox: ColleagueInboxFork,
  input: {
    readonly threads: readonly EnvironmentThreadShell[];
    readonly scopedProjectKeys: ReadonlySet<string> | null;
    readonly projectScoped: boolean;
  },
) {
  const scopedProjectKeys = inboxProjectKeysFork(
    inbox.browsing === null ? NO_MACHINES : inbox.browsed,
    input.scopedProjectKeys,
    useProjects(),
  );
  // Optional, so the spread overrides upstream's own `scopedProjectKeys` without a duplicate key.
  const scope: { readonly scopedProjectKeys?: ReadonlySet<string> | null } = { scopedProjectKeys };
  return {
    ...scope,
    ...useInboxSidebarThreadsFork(inbox, input.threads),
    ...inboxEmptyFoldersFork(
      inbox.view,
      scopedProjectKeys,
      input.projectScoped,
      inbox.teamProjectKeys,
    ),
  };
}

/**
 * The Settled shelf's scopes: none in Shared, Team projects in All, so it pages and counts no
 * settled history the view would hide. Shared threads arrive whole: mine read by id, a colleague's
 * in untrimmed snapshots.
 */
export const useInboxSettledShelfFork = (
  scope: Parameters<typeof resolveOlderSettledScopes>[0],
) => {
  const { view } = useColleagueInboxFork();
  const projects = useProjects();
  if (view === "shared") return { scopes: [] };
  return view === "all"
    ? { scopes: allSettledScopesFork(resolveOlderSettledScopes(scope), projects) }
    : {};
};

/** My drafts are never shared: Shared lists none, All only those in a team project. */
export const useInboxListsDraftFork = () => useColleagueInboxFork().listsDraft;

function InboxViewIconFork(props: {
  readonly view: string;
  readonly name: string;
  readonly githubLogin: string | undefined;
}) {
  if (props.view === "mine") return <InboxIcon aria-hidden />;
  if (props.view === "shared") return <ArrowLeftRightIcon aria-hidden />;
  if (props.view === "all") return <LayersIcon aria-hidden />;
  return <PersonAvatarFork name={props.name} githubLogin={props.githubLogin} />;
}

/** A warning beside the inbox switch when this app reaches none of the colleague's machines. */
function ColleagueInboxUnreachableFork({ name }: { readonly name: string }) {
  const gt = useGT();
  const m = useMessages();
  const unreachable = useAtomValue(unreachableInboxAtomFork);
  if (unreachable === null) return null;
  const { saved, failure, connection } = unreachable;
  const reason =
    (saved
      ? collaboratorErrorTextFork(failure, m)
      : connection && connectionErrorText(connection, m)) ?? gt`Can't reach ${{ name }}.`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={<Button size="icon-sm" variant="ghost-warning" aria-label={reason} />}
      >
        <TriangleAlertIcon />
      </TooltipTrigger>
      <TooltipPopup className="max-w-64">
        {reason}
        {unreachable.revoked ? <div>{gt`Ask them for a new invite.`}</div> : null}
      </TooltipPopup>
    </Tooltip>
  );
}

export function ColleagueInboxSwitchFork({ inbox }: { readonly inbox: ColleagueInboxFork }) {
  const gt = useGT();
  const browse = useAtomSet(colleagueInboxAtom);
  if (!inbox.sharedAvailable) return null;
  const items: Record<string, string> = {
    mine: gt`My inbox`,
    shared: gt`Shared`,
    all: gt`All`,
    ...Object.fromEntries(inbox.colleagues.map((person) => [person.key, person.name])),
  };
  const label = (value: string) => (
    <span className="flex min-w-0 items-center gap-2">
      <InboxViewIconFork
        view={value}
        name={items[value] ?? ""}
        githubLogin={inbox.colleagues.find((person) => person.key === value)?.githubLogin}
      />
      <span className="truncate">{items[value]}</span>
    </span>
  );
  const option = (value: string) => (
    <SelectItem key={value} value={value}>
      {label(value)}
    </SelectItem>
  );
  return (
    <div className="flex items-center gap-1 px-(--sidebar-content-inset) pt-(--sidebar-content-inset)">
      <Select
        value={inbox.view}
        items={items}
        onValueChange={(value: string | null) => browse((value ?? "mine") as InboxViewFork)}
      >
        <SelectTrigger
          size="sm"
          variant="ghost"
          aria-label={gt`Switch inbox`}
          className="min-w-0 flex-1 justify-start"
        >
          <SelectValue>{(value: string) => label(value)}</SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {option("mine")}
          {option("shared")}
          {option("all")}
          {inbox.colleagues.length > 0 ? (
            <>
              <Separator className="my-1" />
              <SelectGroup>
                <SelectGroupLabel>{gt`Colleagues`}</SelectGroupLabel>
                {inbox.colleagues.map((person) => option(person.key))}
              </SelectGroup>
            </>
          ) : null}
        </SelectPopup>
      </Select>
      {inbox.browsing === null ? null : (
        <ColleagueInboxUnreachableFork name={inbox.browsing.name} />
      )}
    </div>
  );
}
