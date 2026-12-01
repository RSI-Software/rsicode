// Fork-only (colleague-collab): the sidebar's inbox switch, and the threads its view lists. Every
// view is the normal sidebar list; a colleague's threads opened from theirs only ask the host.
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { selectEnvironmentQueryData } from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react";
import { InboxIcon, UsersIcon } from "lucide-react";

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
  if (view === "team") return <UsersIcon aria-hidden />;
  return <ColleagueMarkFork name={name} />;
}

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
          {option("team")}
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
