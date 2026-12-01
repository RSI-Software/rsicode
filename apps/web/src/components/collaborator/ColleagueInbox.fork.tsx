// Fork-only (colleague-collab): the sidebar's inbox switch, and the threads its view lists. Every
// view is the normal sidebar list; a colleague's threads opened from theirs only ask the host.
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { selectEnvironmentQueryData } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ArrowLeftRightIcon, InboxIcon, LayersIcon } from "lucide-react";

import { useProjects, useServerConfigs } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuerySelector } from "~/state/query";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { Separator } from "../ui/separator";
import {
  colleagueInboxAtom,
  inboxProjectKeysFork,
  type InboxThreadFork,
  type InboxViewFork,
  inboxListsThreadFork,
  sharedInboxAvailableFork,
} from "./colleagueInboxState.fork";
import type { CollaboratorRequestShellFork } from "./collaboratorRequests.logic.fork";
import { colleaguesAtom, colleaguesServedFork } from "~/state/colleagues.fork";
import { useMentionedFamiliesFork } from "./MentionAttention.fork";
import { sharedWithAtomFork } from "./colleagueShare.fork";
import {
  useThreadFamiliesFork,
  useThreadsWithCollaboratorRequestsFork,
} from "./useCollaboratorRequests.fork";

/** The saved colleagues and the view the sidebar shows; a removed colleague's, or an unavailable Shared, falls back to mine. */
export function useColleagueInboxFork() {
  const primary = usePrimaryEnvironmentId();
  const served = colleaguesServedFork(useServerConfigs(), primary);
  const colleagues =
    useEnvironmentQuerySelector(
      served && primary !== null ? colleaguesAtom(primary) : null,
      selectEnvironmentQueryData,
    ) ?? [];
  const sharedOutCount = useAtomValue(sharedWithAtomFork).size;
  const sharedAvailable = sharedInboxAvailableFork(
    colleagues.length,
    sharedOutCount,
    useProjects(),
  );
  const stored = useAtomValue(colleagueInboxAtom);
  const browsing = colleagues.find((colleague) => colleague.environmentId === stored) ?? null;
  const view: InboxViewFork =
    browsing?.environmentId ??
    ((stored === "shared" || stored === "all") && sharedAvailable ? stored : "mine");
  return { colleagues, browsing, view, sharedAvailable };
}

type ColleagueInboxFork = ReturnType<typeof useColleagueInboxFork>;

interface InboxSidebarThreadFork extends InboxThreadFork {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
}

const NOT_SHARED: ReadonlyMap<string, unknown> = new Map();

/**
 * The sidebar list's `threads` with their waiting requests, and which of them the inbox view lists.
 * The list keeps every thread, so the Working shelf sees rows the view hides. Shared reads each
 * thread I shared by id, so shells that leave older settled threads out still list it.
 */
export function useInboxSidebarThreadsFork<
  T extends InboxSidebarThreadFork & CollaboratorRequestShellFork,
>(
  view: InboxViewFork,
  threads: readonly T[],
): { readonly threads?: readonly T[]; readonly inboxListsFork?: (thread: T) => boolean } {
  useMentionedFamiliesFork(threads);
  const listed = useThreadsWithCollaboratorRequestsFork(threads);
  const sharedWith = useAtomValue(sharedWithAtomFork);
  useThreadFamiliesFork(view === "shared" ? sharedWith : NOT_SHARED, threads);
  const lists = inboxListsThreadFork(view, (thread: T) =>
    sharedWith.has(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))),
  );
  return {
    ...(listed !== threads && { threads: listed }),
    ...(lists !== undefined && { inboxListsFork: lists }),
  };
}

/** The sidebar's project scope as the inbox view narrows it, so drafts and Settled follow it. */
export const useInboxProjectKeysFork = (
  inbox: { readonly view: InboxViewFork },
  scopedProjectKeys: ReadonlySet<string> | null,
) => inboxProjectKeysFork(inbox.view, scopedProjectKeys, useProjects());

/**
 * The Settled shelf's scopes in Shared: none, so it pages no settled history the view would hide.
 * Shared threads arrive whole: mine read by id, a colleague's in untrimmed snapshots.
 */
export const useInboxSettledShelfFork = () =>
  useColleagueInboxFork().view === "shared" ? { scopes: [] } : {};

/** My drafts are never shared, so Shared lists none, even in a project holding a thread I shared. */
export const useInboxHidesDraftsFork = () => useColleagueInboxFork().view === "shared";

/** A colleague's initials, the mark for their inbox in the switch and its trigger. */
export function ColleagueMarkFork({ name }: { readonly name: string }) {
  const initials = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
  return (
    <span
      aria-hidden
      className="grid size-4 shrink-0 place-items-center rounded-full bg-foreground/12 font-semibold text-4xs text-foreground/80"
    >
      {initials}
    </span>
  );
}

function InboxViewIconFork({ view, name }: { readonly view: string; readonly name: string }) {
  if (view === "mine") return <InboxIcon aria-hidden />;
  if (view === "shared") return <ArrowLeftRightIcon aria-hidden />;
  if (view === "all") return <LayersIcon aria-hidden />;
  return <ColleagueMarkFork name={name} />;
}

export function ColleagueInboxSwitchFork({ inbox }: { readonly inbox: ColleagueInboxFork }) {
  const gt = useGT();
  const browse = useAtomSet(colleagueInboxAtom);
  if (!inbox.sharedAvailable) return null;
  const items: Record<string, string> = {
    mine: gt("My inbox"),
    shared: gt("Shared"),
    all: gt("All"),
    ...Object.fromEntries(
      inbox.colleagues.map((colleague) => [colleague.environmentId, colleague.name]),
    ),
  };
  const label = (value: string) => (
    <span className="flex min-w-0 items-center gap-2">
      <InboxViewIconFork view={value} name={items[value] ?? ""} />
      <span className="truncate">{items[value]}</span>
    </span>
  );
  const option = (value: string) => (
    <SelectItem key={value} value={value}>
      {label(value)}
    </SelectItem>
  );
  return (
    <div className="px-(--sidebar-content-inset) pt-(--sidebar-content-inset)">
      <Select
        value={inbox.view}
        items={items}
        onValueChange={(value: string | null) => browse((value ?? "mine") as InboxViewFork)}
      >
        <SelectTrigger
          size="sm"
          variant="ghost"
          aria-label={gt("Switch inbox")}
          className="w-full justify-start"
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
                <SelectGroupLabel>{gt("Colleagues")}</SelectGroupLabel>
                {inbox.colleagues.map((colleague) => option(colleague.environmentId))}
              </SelectGroup>
            </>
          ) : null}
        </SelectPopup>
      </Select>
    </div>
  );
}
