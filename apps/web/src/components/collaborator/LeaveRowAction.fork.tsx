// Fork-only (colleague-collab): Leave in Settle's place on a sidebar row of a thread someone else
// hosts, which never shows Settle.
import { useAtomValue } from "@effect/atom-react";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { useGT } from "gt-react";
import { LogOutIcon } from "lucide-react";
import type { MouseEvent, PointerEvent } from "react";

import { colleagueNamesAtomFork } from "~/state/colleagues.fork";
import { useProject, useServerConfigs } from "~/state/entities";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { queuedLeavesAtom } from "./colleagueOutboxState.fork";
import { joinedFork, leavableFork, type LeaveThread, setJoinedFork } from "./leaveThread.fork";

function LeaveRowActionFork({
  thread,
  variant,
}: {
  readonly thread: LeaveThread;
  readonly variant: "card" | "slim";
}) {
  const gt = useGT();
  const saved = useAtomValue(colleagueNamesAtomFork).has(thread.environmentId);
  const team =
    useProject(scopeProjectRef(thread.environmentId, thread.projectId))?.teamFork === true;
  const capabilities = useServerConfigs().get(thread.environmentId)?.environment.capabilities;
  const leaving = useAtomValue(queuedLeavesAtom).has(
    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
  );
  if (leaving || !leavableFork(thread, saved, team, capabilities)) return null;
  const leave = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    void setJoinedFork({ environmentId: thread.environmentId, threadId: thread.id }, false);
  };
  // Keeps the press from starting a drag or a row sweep.
  const hold = (event: PointerEvent) => event.stopPropagation();
  const card = variant === "card";
  return (
    // Settle's hover slot and button.
    <span
      className={
        card
          ? "pointer-events-none absolute inset-y-0 right-0 flex items-stretch opacity-0 has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:static has-[:focus-visible]:opacity-100 group-any-hover/sidebar-row:pointer-events-auto group-any-hover/sidebar-row:static group-any-hover/sidebar-row:opacity-100"
          : "pointer-events-none absolute inset-y-0 right-0 -mr-2 flex items-stretch self-stretch opacity-0 transition-opacity has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:opacity-100 group-any-hover/sidebar-row:pointer-events-auto group-any-hover/sidebar-row:opacity-100"
      }
    >
      <SharedTooltipTrigger
        side="right"
        render={
          <button
            type="button"
            aria-label={gt`Leave thread`}
            onClick={leave}
            onPointerDown={hold}
            className={
              card
                ? "-mr-1 inline-flex cursor-pointer items-center gap-1 rounded-md bg-transparent px-1.5 text-xs text-muted-foreground hover:text-foreground"
                : "inline-flex cursor-pointer items-center gap-1 rounded-md bg-transparent px-2 text-xs text-muted-foreground hover:text-foreground"
            }
          />
        }
        label={gt`Leave thread`}
      >
        <LogOutIcon className={card ? "size-3.5" : "size-3"} />
        {card ? gt`Leave` : null}
      </SharedTooltipTrigger>
    </span>
  );
}

/** Leave in Settle's place on a row, mounted only for a thread someone else hosts. */
export const leaveRowActionFork = (thread: LeaveThread, variant: "card" | "slim") =>
  joinedFork(thread) ? <LeaveRowActionFork thread={thread} variant={variant} /> : null;
