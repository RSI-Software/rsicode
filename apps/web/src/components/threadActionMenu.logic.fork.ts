import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { hasQueuedTurnStart } from "@t3tools/client-runtime/state/thread-settled";

import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../i18n/messages";
import { colleagueShareMenuIdFork } from "./collaborator/colleagueShare.logic.fork.ts";
import type {
  SidebarThreadMenuState,
  ThreadActionMenuId,
  ThreadActionMenuState,
} from "./threadActionMenu.logic.ts";

/**
 * Fork: the way back from a manual order key to automatic ordering.
 * Returns the Reset order entry only while the thread carries a manual
 * activeOrderKey; selecting it dispatches the existing active-reorder
 * write with a null key.
 */
export function resetOrderMenuItems(
  state: Pick<ThreadActionMenuState, "hasManualOrder">,
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  return state.hasManualOrder
    ? [{ id: "reset-order" as const, label: "Reset order", icon: "arrow-down-up" }]
    : [];
}

/** Fork (colleague-collab): the "Share with" submenu and its colleague entries. */
export type ColleagueShareMenuIdFork = "share-with" | `share-colleague:${string}`;

/**
 * Fork: share the thread with a collaborator's app (colleague-collab). With saved colleagues it is
 * a "Share with" submenu: a click shares with one, or stops for one already shared (checked), with
 * no link; someone new still gets a link from the dialog.
 */
export function collaboratorShareMenuItems(
  state: Pick<ThreadActionMenuState, "canShareWithCollaboratorFork" | "colleaguesFork">,
  resolve: MessageResolver = mSource,
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  if (state.canShareWithCollaboratorFork !== true) return [];
  const colleagues = state.colleaguesFork ?? [];
  if (colleagues.length === 0) {
    return [
      {
        id: "share-collaborator",
        label: resolve(msg("Share with collaborator…")),
        icon: "user-plus",
      },
    ];
  }
  return [
    {
      id: "share-with",
      label: resolve(msg({ context: "submenu of people to share the thread with" })`Share with`),
      icon: "user-plus",
      children: [
        ...colleagues.map((colleague) => ({
          id: colleagueShareMenuIdFork(colleague.subject),
          label: colleague.name,
          checked: colleague.shared,
        })),
        {
          id: "share-collaborator",
          label: resolve(msg({ context: "share the thread with a new person" })`Someone new…`),
          separatorBefore: true,
        },
      ],
    },
  ];
}

export interface ForkableThreadProviderState {
  readonly provider: ProviderDriverKind;
  /** A running or queued turn or a pending request blocks the fork client-side too. */
  readonly busy: boolean;
  readonly inFlight: boolean;
}

/** The quiescence slice of the shell the fork busy check reads. */
export type ForkThreadShell = Pick<
  EnvironmentThreadShell,
  "latestRun" | "runtime" | "hasPendingApprovals" | "hasPendingUserInput" | "latestUserMessageAt"
>;

/**
 * V2 `thread.fork` copies from the latest stable run, natively or as a portable context
 * handoff, so any configured provider qualifies once the thread has run. Disabled while
 * busy (the orchestrator stays authoritative) or while a fork for it is in flight.
 */
export function forkThreadMenuStateFork(
  driver: ProviderDriverKind | null | undefined,
  inFlight: boolean,
  thread: ForkThreadShell,
  now: string,
): ForkableThreadProviderState | null {
  if (driver === null || driver === undefined || thread.latestRun === null) return null;
  const busy =
    threadRuntimeIsActive(thread.runtime) ||
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    hasQueuedTurnStart(
      {
        latestUserMessageAt: thread.latestUserMessageAt,
        latestRun: thread.latestRun,
        runtime: thread.runtime,
      },
      { now },
    );
  return { provider: driver, busy, inFlight };
}

/**
 * The `thread` + `now` tail arguments for `forkThreadMenuStateFork` call
 * sites, as a spreadable tuple so each upstream builder file takes the fork
 * state through one marked line.
 */
export const forkThreadStateTailFork = (
  thread: ForkThreadShell,
  now: string,
): [thread: ForkThreadShell, now: string] => [thread, now];

/** The Fork entry, hidden until the thread has a run to fork from. */
export function forkThreadMenuItems(
  state: Pick<ThreadActionMenuState, "fork">,
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  if (state.fork === undefined || state.fork === null) return [];
  return [
    {
      id: "fork" as const,
      label: "Fork thread",
      icon: "git-fork",
      disabled: state.fork.inFlight || state.fork.busy,
    },
  ];
}

/** Fork (colleague-collab): copy a colleague's shared thread into a project on this machine. */
export function colleagueForkMenuItemsFork(
  state: Pick<ThreadActionMenuState, "colleagueForkFork">,
  resolve: MessageResolver = mSource,
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  return state.colleagueForkFork === true
    ? [{ id: "fork-to-my-machine", label: resolve(msg("Fork to my machine…")), icon: "git-fork" }]
    : [];
}

export function sidebarThreadMenuItemsFork(
  state: SidebarThreadMenuState,
  resolve: MessageResolver,
) {
  const textOnly = ({ icon: _icon, ...item }: ContextMenuItem<ThreadActionMenuId>) => item;
  return {
    status: leaveMenuItemsFork(state, resolve).map(textOnly),
    organize: resetOrderMenuItems(state).map(textOnly),
    handOff: [
      ...forkThreadMenuItems(state),
      ...colleagueForkMenuItemsFork(state, resolve),
      ...collaboratorShareMenuItems(state, resolve),
    ].map(textOnly),
  };
}

/** Fork (colleague-collab): leave a thread someone else hosts, where its Settle would sit. */
export function leaveMenuItemsFork(
  state: Pick<ThreadActionMenuState, "leaveFork">,
  resolve: MessageResolver = mSource,
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  return state.leaveFork === true
    ? [{ id: "leave-thread", label: resolve(msg("Leave thread")), icon: "log-out" }]
    : [];
}
