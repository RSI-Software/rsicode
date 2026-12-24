import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { DndContext, PointerSensor, useDraggable, useSensor, useSensors } from "@dnd-kit/core";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { readEnvironmentThreadGroupsEnabled, readThreadShells } from "../../state/entities";
import { readEnvironmentScope } from "../../state/session";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { makeThreadFixture } from "../../test-fixtures";
import { ThreadGroupDropMonitorFork, takeThreadGroupDropFork } from "./threadGroups.fork";

vi.mock("../../state/entities", { spy: true });
vi.mock("../../state/session", { spy: true });
vi.mock("../../state/use-orchestration-command", { spy: true });

const environmentId = EnvironmentId.make("local");
const shells = [0, 1].map((index) =>
  makeThreadFixture({
    environmentId,
    id: ThreadId.make(`thread-${index}`),
    projectId: ProjectId.make("active"),
    title: `Thread ${index}`,
  }),
);
const [above, dragged] = shells.map((shell) =>
  scopedThreadKey(scopeThreadRef(environmentId, shell.id)),
);

function Row(props: { readonly id: string }) {
  const { setNodeRef, listeners, attributes } = useDraggable({ id: props.id });
  return (
    <div ref={setNodeRef} {...listeners} {...attributes} data-sidebar-row={props.id}>
      <div style={{ height: 40 }}>{props.id}</div>
    </div>
  );
}

function List(props: { readonly active: boolean }) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  return (
    // The list's drop handler hands every drop to the fork first, as Sidebar does.
    <DndContext sensors={sensors} onDragEnd={(event) => takeThreadGroupDropFork(event)}>
      <ThreadGroupDropMonitorFork active={props.active} />
      <Row id={above!} />
      <Row id={dragged!} />
    </DndContext>
  );
}

const pointer = (type: string, clientX: number, clientY: number, buttons = 1) =>
  new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX,
    clientY,
    pointerId: 1,
    pointerType: "mouse",
    isPrimary: true,
    button: 0,
    buttons,
  });

describe("ThreadGroupDropMonitorFork", () => {
  // Project folders drop nothing, so a push right there must leave saved groups unchanged.
  it.each([
    { active: true, writes: true },
    { active: false, writes: false },
  ])("active=$active writes group membership: $writes", async ({ active, writes }) => {
    vi.mocked(readThreadShells).mockReturnValue(shells);
    vi.mocked(readEnvironmentThreadGroupsEnabled).mockReturnValue(true);
    vi.mocked(readEnvironmentScope).mockReturnValue(true);
    const setGroup = vi.fn().mockResolvedValue({ _tag: "Success" });
    vi.mocked(useOrchestrationCommand).mockReturnValue(setGroup);
    await using screen = await render(<List active={active} />);
    const row = screen.getByText(dragged!).element();
    const { x, y } = row.getBoundingClientRect();
    await act(() => {
      row.dispatchEvent(pointer("pointerdown", x + 10, y + 10));
    });
    for (let step = 1; step <= 15; step += 1) {
      await act(() => {
        document.dispatchEvent(pointer("pointermove", x + 10 + step * 3, y + 10));
      });
    }
    await act(() => {
      document.dispatchEvent(pointer("pointerup", x + 55, y + 10, 0));
    });

    if (writes) await vi.waitFor(() => expect(setGroup).toHaveBeenCalled());
    else expect(setGroup).not.toHaveBeenCalled();
  });
});
