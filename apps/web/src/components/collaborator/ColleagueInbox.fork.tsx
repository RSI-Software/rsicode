// Fork-only (colleague-collab): the sidebar's inbox switch, and the threads its view lists. Every
// view is the normal sidebar list; a colleague's threads opened from theirs only ask the host.
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { selectEnvironmentQueryData } from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react";
import { EyeIcon, InboxIcon, UsersIcon } from "lucide-react";

import { useProjects, useServerConfigs } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useEnvironmentQuerySelector } from "~/state/query";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import {
  colleagueInboxAtom,
  inboxProjectKeysFork,
  type InboxViewFork,
  inboxThreadsFork,
  teamInboxAvailableFork,
} from "./colleagueInboxState.fork";
import type { CollaboratorRequestShellFork } from "./collaboratorRequests.logic.fork";
import { colleaguesAtom, colleaguesServedFork } from "~/state/colleagues.fork";
import { useThreadsWithCollaboratorRequestsFork } from "./useCollaboratorRequests.fork";

/** The saved colleagues and the view the sidebar shows; a removed colleague's, or an unavailable Team, falls back to mine. */
export function useColleagueInboxFork() {
  const primary = usePrimaryEnvironmentId();
  const served = colleaguesServedFork(useServerConfigs(), primary);
  const colleagues =
    useEnvironmentQuerySelector(
      served && primary !== null ? colleaguesAtom(primary) : null,
      selectEnvironmentQueryData,
    ) ?? [];
  const teamAvailable = teamInboxAvailableFork(colleagues.length, useProjects());
  const stored = useAtomValue(colleagueInboxAtom);
  const browsing = colleagues.find((colleague) => colleague.environmentId === stored) ?? null;
  const view: InboxViewFork =
    browsing?.environmentId ?? (stored === "team" && teamAvailable ? "team" : "mine");
  return { colleagues, browsing, view, teamAvailable };
}

type ColleagueInboxFork = ReturnType<typeof useColleagueInboxFork>;

/** The sidebar list's `threads` as the inbox view lists them, with their waiting requests. */
export function useInboxSidebarThreadsFork<
  T extends { readonly collaboratorViaTeamFork?: boolean } & CollaboratorRequestShellFork,
>(view: InboxViewFork, threads: readonly T[]): { readonly threads?: readonly T[] } {
  const listed = useThreadsWithCollaboratorRequestsFork(inboxThreadsFork(view, threads));
  return listed === threads ? {} : { threads: listed };
}

/** The sidebar's project scope as the inbox view narrows it, so drafts and Settled follow it. */
export const useInboxProjectKeysFork = (
  inbox: { readonly view: InboxViewFork },
  scopedProjectKeys: ReadonlySet<string> | null,
) => inboxProjectKeysFork(inbox.view, scopedProjectKeys, useProjects());

export function ColleagueInboxSwitchFork({ inbox }: { readonly inbox: ColleagueInboxFork }) {
  const gt = useGT();
  const browse = useAtomSet(colleagueInboxAtom);
  if (!inbox.teamAvailable) return null;
  const items: Record<string, string> = {
    mine: gt("My inbox"),
    team: gt("Team"),
    ...Object.fromEntries(
      inbox.colleagues.map((colleague) => [colleague.environmentId, colleague.name]),
    ),
  };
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
          {inbox.view === "mine" ? (
            <InboxIcon aria-hidden />
          ) : inbox.view === "team" ? (
            <UsersIcon aria-hidden />
          ) : (
            <EyeIcon aria-hidden />
          )}
          <span className="min-w-0 flex-1 truncate">
            <SelectValue />
          </span>
        </SelectTrigger>
        <SelectPopup>
          {Object.entries(items).map(([value, label]) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}
