import { describe, expect, it } from "vite-plus/test";
import type { SortingStrategy } from "@dnd-kit/sortable";

import { createSidebarSortingStrategy } from "./Sidebar.drag";
import { buildSidebarListItems, sidebarListItemId, sidebarMarkerId } from "./Sidebar.logic";
import { sidebarThreadGroupHeaderMarker } from "./SidebarThreadGroup.markers";
import {
  sidebarProjectedLayoutFork,
  sidebarThreadGroupLayoutFork,
} from "./SidebarThreadGroup.span";

const GROUP_KEY = "group-1";
const HEADER_MARKER = sidebarThreadGroupHeaderMarker(GROUP_KEY);
const HEADER = sidebarMarkerId(HEADER_MARKER);
const group = {
  id: "group-1",
  title: "Related",
  threadIds: ["m1", "m2"],
  parentThreadId: "m1",
  collapsed: false,
};

/** The top of the active section is a group; `o1` is an ungrouped row below it. */
function listWithTopGroup() {
  return buildSidebarListItems({
    hasNoThreads: false,
    pinnedKeys: ["p1"],
    activeKeys: ["m1", "m2", "o1"],
    hasSnoozedThreads: false,
    snoozedVisibleKeys: [],
    settledKeys: [],
    activeGroups: [
      {
        groupKey: GROUP_KEY,
        group,
        threads: [],
        visibleKeys: ["m1", "m2"],
        parentKey: null,
      },
    ],
  });
}

describe("thread group spans", () => {
  it("does not render a shelf group for independently pinned children without their parent", () => {
    const layout = sidebarThreadGroupLayoutFork(
      ["m2", "m3"],
      [{ ...group, threadIds: ["m1", "m2", "m3"] }],
      (key) => key,
      true,
    );
    expect(layout.spans).toEqual([]);
    expect(layout.visibleThreads).toEqual(["m2", "m3"]);
  });

  it("keeps a collapsed pinned group's header and parent together", () => {
    const collapsed = { ...group, collapsed: true };
    const items = buildSidebarListItems({
      hasNoThreads: false,
      pinnedKeys: ["m1"],
      activeKeys: ["o1"],
      hasSnoozedThreads: false,
      snoozedVisibleKeys: [],
      settledKeys: [],
      activeGroups: [
        { groupKey: group.id, group: collapsed, threads: [], visibleKeys: ["m1"], parentKey: "m1" },
      ],
    });
    expect(items.slice(0, 4).map(sidebarListItemId)).toEqual([
      sidebarMarkerId("pinned-header"),
      HEADER,
      "m1",
      sidebarMarkerId("pinned-divider"),
    ]);
  });

  it("puts the group's header marker before its visible rows", () => {
    expect(listWithTopGroup().map(sidebarListItemId)).toEqual([
      sidebarMarkerId("pinned-header"),
      "p1",
      sidebarMarkerId("pinned-divider"),
      sidebarMarkerId("active-placeholder"),
      HEADER,
      "m1",
      "m2",
      "o1",
      sidebarMarkerId("settled-header"),
      sidebarMarkerId("settled-placeholder"),
    ]);
  });
});

describe("thread group span projection", () => {
  function project(items: ReturnType<typeof listWithTopGroup>, active: string, over: string) {
    let top = 0;
    const rects = items.map((item) => {
      const boundary =
        item.kind === "marker" &&
        (item.marker === "pinned-header" || item.marker === "pinned-divider");
      const height =
        item.kind === "thread"
          ? 40
          : boundary
            ? 24
            : item.kind === "marker" && item.marker.endsWith("placeholder")
              ? 0
              : 32;
      const rect = { top, height, bottom: top + height, left: 0, right: 260, width: 260 };
      top += height + (boundary || height === 0 ? 0 : 1);
      return rect;
    });
    const strategy = createSidebarSortingStrategy({
      items,
      settledOrder: [],
      settledExpanded: false,
    });
    const args = {
      activeIndex: items.findIndex((item) => sidebarListItemId(item) === active),
      overIndex: items.findIndex((item) => sidebarListItemId(item) === over),
      rects,
      index: 0,
    } as Parameters<SortingStrategy>[0];
    return { strategy, args, ids: items.map(sidebarListItemId) };
  }

  it("shifts the header down with its rows when a row lands above it", () => {
    const { strategy, args, ids } = project(listWithTopGroup(), "o1", HEADER);
    const header = strategy({ ...args, index: ids.indexOf(HEADER) });
    expect(header?.scaleY).toBe(1);
    expect(header?.y).toBeGreaterThan(0);
    expect(strategy({ ...args, index: ids.indexOf("m1") })?.y).toBe(header?.y);
  });

  it("leaves a Working group under its own header while an Active row moves", () => {
    const items = buildSidebarListItems({
      hasNoThreads: false,
      pinnedKeys: [],
      activeKeys: ["o1", "o2"],
      workingKeys: ["m1", "m2"],
      hasSnoozedThreads: false,
      snoozedVisibleKeys: [],
      settledKeys: [],
      activeGroups: [
        { groupKey: GROUP_KEY, group, threads: [], visibleKeys: ["m1", "m2"], parentKey: "m1" },
      ],
    });
    const { strategy, args, ids } = project(items, "o2", "o1");
    const at = (id: string) => strategy({ ...args, index: ids.indexOf(id) });
    const shelf = at(sidebarMarkerId("working-header"));
    expect(shelf?.scaleY).toBe(1);
    expect(at(HEADER)).toMatchObject({ y: shelf?.y, scaleY: 1 });
    expect(at("m1")?.y).toBe(shelf?.y);
  });

  it("preserves a pinned group's header during an Active reorder", () => {
    const items = buildSidebarListItems({
      hasNoThreads: false,
      pinnedKeys: ["m1", "m2"],
      activeKeys: ["o1", "o2"],
      hasSnoozedThreads: false,
      snoozedVisibleKeys: [],
      settledKeys: [],
      activeGroups: [
        { groupKey: group.id, group, threads: [], visibleKeys: ["m1", "m2"], parentKey: "m1" },
      ],
    });
    const { strategy, args, ids } = project(items, "o2", "o1");
    const at = (id: string) => strategy({ ...args, index: ids.indexOf(id) });
    expect(at(HEADER)).toMatchObject({ y: 0, scaleY: 1 });
    expect(at("m1")).toMatchObject({ y: 0, scaleY: 1 });
  });

  it("records the slot it opens for the lifted row", () => {
    const items = listWithTopGroup();
    const { strategy, args, ids } = project(items, "o1", HEADER);
    strategy({ ...args, index: ids.indexOf("o1") });
    const layout = sidebarProjectedLayoutFork(items);
    const top = (id: string) => args.rects[ids.indexOf(id)]!.top + layout!.offsets.get(id)!;
    // o1 opens right below the Active divider, and the group follows it.
    const divider = sidebarMarkerId("pinned-divider");
    expect(top("o1")).toBe(top(divider) + args.rects[ids.indexOf(divider)]!.height);
    expect(layout?.heights.get("o1")).toBe(40);
    expect(top(HEADER)).toBe(top("o1") + 40 + 1);
  });
});
