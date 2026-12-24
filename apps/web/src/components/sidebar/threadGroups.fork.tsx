// Fork-only (thread-ordering) extras on upstream's thread groups: AI-made group names, and
// grouping by dragging a thread onto the row above it and pushing right.
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { RemoteEnvironmentAuthTimeoutError } from "@t3tools/client-runtime/rpc";
import { createThreadGroupTitleCommand } from "@t3tools/client-runtime/state/thread-group-title-fork";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { type Active, type DragEndEvent, useDndMonitor } from "@dnd-kit/core";
import { T, useGT, useMessages } from "gt-react";
import * as Schema from "effect/Schema";
import { RefreshCwIcon } from "lucide-react";
import { useRef } from "react";

import { connectionAtomRuntime } from "../../connection/runtime";
import { randomUUID } from "../../lib/utils";
import { readEnvironmentThreadGroupsEnabled, readThreadShells } from "../../state/entities";
import { readEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { useSetThreadGroups } from "../ThreadGroupDialog";
import { MenuItem } from "../ui/menu";
import { toastManager } from "../ui/toast";

const generateGroupTitle = createThreadGroupTitleCommand(connectionAtomRuntime);
const isTimeout = Schema.is(RemoteEnvironmentAuthTimeoutError);

/** One line within upstream's 80-character group-name limit. */
// Upstream's server rule (threadGroups.ts `groupName`), which the web cannot import: whole
// characters, so a cut never splits an emoji.
const groupNameOf = (title: string) => {
  let name = "";
  for (const character of title.replace(/[\p{Cc}\s]+/gu, " ").trim()) {
    if (name.length + character.length > 80) break;
    name += character;
  }
  return name.trim();
};

const keyOf = (thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

/**
 * Names a group from its members' titles, on their machine's model: only when every member is on
 * one machine, so no title leaves it. A member renamed or moved meanwhile keeps its newer group.
 */
function useNameThreadGroupFork() {
  const gt = useGT();
  const m = useMessages();
  // A timeout names the model's limit, as the retired fork group titles did.
  const titleFailure = (error: unknown) =>
    isTimeout(error)
      ? gt`The text generation model did not answer within ${{ seconds: Math.round(error.timeoutMs / 1000) }} seconds.`
      : (thrownErrorMessage(error, m) ?? undefined);
  const generate = useAtomCommand(generateGroupTitle, { reportFailure: false });
  const setGroups = useSetThreadGroups();
  return async (
    group: ThreadGroup,
    members: readonly EnvironmentThreadShell[],
    regenerate: boolean,
  ) => {
    const [lead, ...rest] = members;
    if (lead === undefined || rest.length === 0 || !onOneMachine(members)) return;
    const result = await generate({
      environmentId: lead.environmentId,
      input: {
        projectId: lead.projectId,
        parentTitle: lead.title,
        memberTitles: rest.map((thread) => thread.title).slice(0, 49),
        ...(regenerate ? { previousTitle: group.name } : {}),
      },
    });
    if (result._tag !== "Success") {
      if (regenerate) {
        toastManager.add({
          type: "error",
          title: gt`Could not regenerate the name`,
          description: titleFailure(squashAtomCommandFailure(result)),
        });
      }
      return;
    }
    const name = groupNameOf(result.value.title);
    if (name === "") return;
    const asked = new Map(members.map((member) => [keyOf(member), member.group?.name]));
    const unchanged = readThreadShells().filter(
      (thread) =>
        thread.group?.id === group.id &&
        thread.group.name !== name &&
        asked.get(keyOf(thread)) === thread.group.name,
    );
    await setGroups(unchanged.map((thread) => ({ thread, group: { id: group.id, name } })));
  };
}

const onOneMachine = (threads: readonly EnvironmentThreadShell[]) =>
  threads.every((thread) => thread.environmentId === threads[0]?.environmentId);

/** Two or more loaded members on one machine, where this client may write. */
function canRenameEveryMember(group: ThreadGroup) {
  const members = readThreadShells().filter((thread) => thread.group?.id === group.id);
  return (
    members.length >= 2 &&
    onOneMachine(members) &&
    members.every((thread) =>
      readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
    )
  );
}

export function RegenerateThreadGroupNameItemFork(props: {
  readonly group: ThreadGroup;
  readonly disabled: boolean;
}) {
  const name = useNameThreadGroupFork();
  return (
    <MenuItem
      disabled={props.disabled || !canRenameEveryMember(props.group)}
      onClick={() =>
        void name(
          props.group,
          readThreadShells().filter((thread) => thread.group?.id === props.group.id),
          true,
        )
      }
    >
      <RefreshCwIcon />
      <T>Regenerate name</T>
    </MenuItem>
  );
}

const PUSH_RIGHT_PX = 24;
const DROP_TARGET_CLASSES = ["outline-2", "-outline-offset-2", "outline-primary"];
let dropFork: { readonly perform: () => void } | null = null;

/** The row just above the dragged row, which a push to the right groups it with. */
function rowAbove(activeKey: string, top: number) {
  let best: { readonly key: string; readonly el: HTMLElement; readonly bottom: number } | null =
    null;
  for (const el of document.querySelectorAll<HTMLElement>("[data-sidebar-row]")) {
    const key = el.dataset.sidebarRow;
    if (key === undefined || key === activeKey) continue;
    const { bottom, top: rowTop } = el.getBoundingClientRect();
    if (bottom > top + 12 || rowTop >= top) continue;
    if (best === null || bottom > best.bottom) best = { key, el, bottom };
  }
  return best !== null && top - best.bottom < 24 ? best : null;
}

/**
 * Watches a thread drag in the sidebar list. Pushed right under a thread, the drop groups the two:
 * it joins that thread's group, or both start one named after it and then renamed by AI.
 */
/** `active` is false where the list drops nothing, such as project folders. */
export function ThreadGroupDropMonitorFork({
  active: enabled = true,
}: {
  readonly active?: boolean;
}) {
  const gt = useGT();
  const setGroups = useSetThreadGroups();
  const setGroup = useOrchestrationCommand(threadEnvironment.setGroup, { reportFailure: false });
  const name = useNameThreadGroupFork();
  const startX = useRef<number | null>(null);
  const x = useRef(0);
  const dragging = useRef<Active | null>(null);
  const marked = useRef<HTMLElement | null>(null);
  const unmark = () => {
    marked.current?.classList.remove(...DROP_TARGET_CLASSES);
    marked.current = null;
    dropFork = null;
  };
  const evaluate = (active: Active) => {
    const activeKey = String(active.id);
    const rect = active.rect.current.translated;
    const shells = readThreadShells();
    const dragged = shells.find((thread) => keyOf(thread) === activeKey);
    const above =
      startX.current !== null && x.current - startX.current >= PUSH_RIGHT_PX && rect
        ? rowAbove(activeKey, rect.top)
        : null;
    const target = above && shells.find((thread) => keyOf(thread) === above.key);
    const groupable =
      dragged !== undefined &&
      target != null &&
      (target.group == null || target.group.id !== dragged.group?.id) &&
      [dragged, target].every(
        (thread) =>
          readEnvironmentThreadGroupsEnabled(thread.environmentId) &&
          readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
      );
    if (!groupable || above === null) {
      if (marked.current !== null) unmark();
      return;
    }
    if (marked.current !== above.el) {
      unmark();
      above.el.classList.add(...DROP_TARGET_CLASSES);
      marked.current = above.el;
    }
    dropFork = {
      perform: () =>
        void (async () => {
          if (target.group) {
            await setGroups([{ thread: dragged, group: target.group }]);
            return;
          }
          const group = { id: randomUUID(), name: groupNameOf(target.title) || "Group" };
          const move = async (thread: EnvironmentThreadShell, to: ThreadGroup | null) =>
            (
              await setGroup({
                environmentId: thread.environmentId,
                input: { threadId: thread.id, group: to, expectedGroup: thread.group ?? null },
              })
            )._tag === "Success";
          const joined = { ...target, group };
          // A pair only: a failed second write takes the first back out.
          const grouped =
            (await move(target, group)) &&
            ((await move(dragged, group)) || ((await move(joined, null)) && false));
          if (!grouped) {
            toastManager.add({ type: "error", title: gt`Could not group these threads` });
            return;
          }
          await name(group, [joined, { ...dragged, group }], false);
        })(),
    };
  };
  // Rows move only vertically, so a push right fires no dnd-kit move: the pointer drives it.
  const track = (event: PointerEvent) => {
    x.current = event.clientX;
    if (dragging.current !== null) evaluate(dragging.current);
  };
  const stop = () => {
    window.removeEventListener("pointermove", track);
    window.removeEventListener("pointerup", track, true);
    startX.current = null;
    dragging.current = null;
    // The list's own drop handler reads the claim first, in the same event.
    queueMicrotask(unmark);
  };
  useDndMonitor({
    onDragStart: ({ active, activatorEvent }) => {
      if (!enabled || !(activatorEvent instanceof PointerEvent)) return;
      startX.current = x.current = activatorEvent.clientX;
      dragging.current = active;
      window.addEventListener("pointermove", track);
      // Capture runs before the list's drop handler, so the release point decides.
      window.addEventListener("pointerup", track, true);
    },
    onDragMove: ({ active }) => {
      if (startX.current !== null) evaluate(active);
    },
    onDragEnd: stop,
    onDragCancel: stop,
  });
  return null;
}

/** Called first in the list's drop handler: true when this drop grouped threads instead. */
export function takeThreadGroupDropFork(_event: DragEndEvent): boolean {
  const drop = dropFork;
  if (drop === null) return false;
  dropFork = null;
  drop.perform();
  return true;
}
