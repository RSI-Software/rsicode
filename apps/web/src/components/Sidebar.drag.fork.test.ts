import { describe, expect, it } from "vite-plus/test";

import { createSidebarCollisionDetection, createSidebarSortingStrategy } from "./Sidebar.drag.ts";
import {
  buildSidebarListItems,
  resolveSidebarDropTarget,
  sidebarListItemId,
  sidebarMarkerId,
  type SidebarListItem,
  type SidebarSection,
} from "./Sidebar.logic.ts";
import { sidebarThreadGroupHeaderMarker } from "./SidebarThreadGroup.markers.ts";
import { sidebarProjectedLayoutFork } from "./SidebarThreadGroup.span.ts";

const thread = (key: string, section: SidebarSection): SidebarListItem => ({
  kind: "thread",
  key,
  section,
});

const rect = (top: number, height: number) => ({
  top,
  height,
  bottom: top + height,
  left: 0,
  right: 260,
  width: 260,
});

const HEADER_MARKER = sidebarThreadGroupHeaderMarker("group");
const HEADER_ID = sidebarMarkerId(HEADER_MARKER);

/** The divider row renders whether or not Pins holds anything, and its label
    spans the sidebar, so the section branch runs at every ordinary pointer x. */
function collisionArgs(pointerX: number) {
  const items: readonly SidebarListItem[] = [
    { kind: "marker", marker: "pinned-header" },
    thread("pinned", "pinned"),
    { kind: "marker", marker: "pinned-divider" },
    thread("member", "active"),
    thread("source", "active"),
    { kind: "marker", marker: HEADER_MARKER },
    { kind: "marker", marker: "settled-header" },
  ];
  // The header sits nearest the lifted card; the member row is far above it.
  const rects = new Map<string, ReturnType<typeof rect>>([
    [sidebarMarkerId("pinned-header"), rect(100, 0)],
    ["pinned", rect(110, 82)],
    [sidebarMarkerId("pinned-divider"), rect(200, 0)],
    ["member", rect(300, 82)],
    ["source", rect(400, 82)],
    [HEADER_ID, rect(445, 32)],
    [sidebarMarkerId("settled-header"), rect(600, 32)],
  ]);
  const boundaryNode = {
    querySelector: () => ({
      getBoundingClientRect: () => ({ top: 200, bottom: 216, left: 0, right: 260 }),
    }),
  } as unknown as HTMLElement;
  const settledNode = {
    getBoundingClientRect: () => ({ top: 600 }),
  } as unknown as HTMLElement;
  const collisionRect = rect(420, 82);
  const containers = [...rects.keys()].map((id) => ({
    id,
    key: id,
    disabled: false,
    data: { current: {} },
    node: {
      current:
        id === sidebarMarkerId("pinned-divider")
          ? boundaryNode
          : id === sidebarMarkerId("settled-header")
            ? settledNode
            : null,
    },
    rect: { current: rects.get(id)! },
  }));
  return {
    items,
    args: {
      active: {
        id: "source",
        data: { current: {} },
        rect: { current: { initial: collisionRect, translated: collisionRect } },
      },
      collisionRect,
      droppableRects: rects,
      droppableContainers: containers,
      pointerCoordinates: { x: pointerX, y: collisionRect.top + collisionRect.height / 2 },
    } as unknown as Parameters<ReturnType<typeof createSidebarCollisionDetection>>[0],
  };
}

describe("createSidebarCollisionDetection group headers", () => {
  it.each([130, 244])("keeps the nearest group header first at pointer x %i", (pointerX) => {
    const { items, args } = collisionArgs(pointerX);
    const detector = createSidebarCollisionDetection(() => true, {
      items,
      activationY: 441,
    });
    expect(detector(args)[0]?.id).toBe(HEADER_ID);
  });

  it("chooses the active row when the nearer slots are not measured", () => {
    const { items, args } = collisionArgs(130);
    const detector = createSidebarCollisionDetection(() => true, {
      items,
      activationY: 441,
    });
    const measured = (id: string | number) => id !== HEADER_ID && id !== "source";
    expect(
      detector({
        ...args,
        droppableContainers: args.droppableContainers.filter((container) => measured(container.id)),
        droppableRects: new Map([...args.droppableRects].filter(([id]) => measured(id))),
      })[0]?.id,
    ).toBe("member");
  });

  it("nests in place, unless the lifted card's own slot cannot nest", () => {
    const { items, args } = collisionArgs(130);
    const atSource = { ...args, collisionRect: rect(400, 82) };
    expect(createSidebarCollisionDetection(() => true, { items })(atSource)[0]?.id).toBe("source");
    expect(
      createSidebarCollisionDetection(() => true, { items, nestingFork: true })(atSource)[0]?.id,
    ).toBe("source");
    expect(
      createSidebarCollisionDetection((id) => id !== "source", { items, nestingFork: true })(
        atSource,
      )[0]?.id,
    ).toBe(HEADER_ID);
    expect(
      createSidebarCollisionDetection((id) => id === "member", { items, nestingFork: true })(
        atSource,
      )[0]?.id,
    ).toBe("member");
  });
});

it.each(["idle", "working"])("previews a %s group drop across Working", (source) => {
  const items = buildSidebarListItems({
    hasNoThreads: false,
    pinnedKeys: [],
    activeKeys: ["idle"],
    workingKeys: ["working"],
    hasSnoozedThreads: false,
    snoozedVisibleKeys: [],
    settledKeys: [],
  });
  const destination = source === "idle" ? "working" : sidebarMarkerId("working-header");
  const activeIndex = items.findIndex((item) => sidebarListItemId(item) === source);
  const overIndex = items.findIndex((item) => sidebarListItemId(item) === destination);
  const rects = items.map((item, index) => rect(index * 83, item.kind === "thread" ? 82 : 32));
  delete rects[0];
  const strategy = createSidebarSortingStrategy({
    items,
    settledOrder: [],
    settledExpanded: false,
  });
  const args = {
    activeIndex,
    overIndex,
    rects,
    activeNodeRect: rects[activeIndex]!,
    index: activeIndex,
  };
  if (source === "idle") expect(resolveSidebarDropTarget(items, source, destination)).toBeNull();
  expect(strategy(args)).toEqual({ x: 0, y: 0, scaleX: 1, scaleY: 1 });
  const layout = sidebarProjectedLayoutFork(items)!;
  if (source === "idle") expect(layout.offsets.get(source)).toBeGreaterThan(0);
  else expect(layout.offsets.get(source)).toBeLessThan(0);
  expect(layout.heights.get(source)).toBe(82);
});
