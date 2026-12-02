// Fork-only (colleague-collab): a colleague's shared thread names its host, a person, where the
// card names its machine; the machine moves to the hover card. My own threads keep their machine.
import type { EnvironmentMachineKind } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { cn } from "~/lib/utils";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { sidebarRowItemFlexClassName, type SidebarRowToken } from "../sidebar/sidebarRowLayout";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { PersonAvatarFork } from "./PersonAvatar.fork";
import type { SharedCardFork } from "./SharedThreadCard.fork";

type HostFork = {
  readonly name: string;
  readonly githubLogin: string | undefined;
  readonly machine: string | null;
};

/** The person hosting a thread shared with me; null for mine, or when no name is known. */
export function hostOfFork(share: SharedCardFork | undefined): HostFork | null {
  if (share === undefined || "sharedWith" in share) return null;
  const name = share.from ?? share.host;
  return name === null ? null : { name, githubLogin: share.githubLogin, machine: share.machine };
}

/** Hover card props: a hosted thread drops its machine row; `ThreadHoverCardHostFork` has it. */
export const hoverFork = (share: SharedCardFork | undefined) =>
  hostOfFork(share) === null ? {} : { environmentLabel: null };

/** The card's machine slot holds the host instead: face and name, or the face when compact. */
export function hostCardFork(host: HostFork, token: SidebarRowToken, titleStretches: boolean) {
  const avatar = <PersonAvatarFork name={host.name} githubLogin={host.githubLogin} size={14} />;
  if (token.form === "compact") {
    return (
      <SharedTooltipTrigger
        render={
          <span role="img" aria-label={host.name} className="inline-flex shrink-0 items-center" />
        }
        side="top"
        label={host.name}
      >
        {avatar}
      </SharedTooltipTrigger>
    );
  }
  return (
    <span
      className={cn(
        "flex items-center gap-1.5 text-foreground/75 text-xs",
        sidebarRowItemFlexClassName(token, titleStretches),
      )}
    >
      {avatar}
      <span className="min-w-0 truncate">{host.name}</span>
    </span>
  );
}

/** The hover card's host rows: who hosts it, then their machine. */
export function ThreadHoverCardHostFork(props: {
  readonly share: SharedCardFork | undefined;
  readonly machineKind: EnvironmentMachineKind;
}) {
  const gt = useGT();
  const host = hostOfFork(props.share);
  if (host === null) return null;
  return (
    <>
      <div className="flex min-w-0 items-center gap-2">
        <PersonAvatarFork name={host.name} githubLogin={host.githubLogin} size={14} />
        <div className="min-w-0 truncate text-foreground/75">
          {gt("{name} hosts", { name: host.name })}
        </div>
      </div>
      {host.machine === null ? null : (
        <div className="flex min-w-0 items-center gap-2">
          <EnvironmentMachineIcon
            kind={props.machineKind}
            className="size-3 shrink-0 stroke-muted-foreground"
          />
          <div className="min-w-0 truncate text-foreground/75">
            {gt("on {name}'s {machine}", { name: host.name, machine: host.machine })}
          </div>
        </div>
      )}
    </>
  );
}
