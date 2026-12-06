import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import type { SidebarThreadSummary } from "../../types";
import type { SidebarRowLayout } from "./sidebarRowLayout";

export const COMPACT_GROUP_ROW_LAYOUT_FORK: SidebarRowLayout = {
  top: [
    { id: "title", form: "truncate", key: "title" },
    { id: "time", form: null, key: "time" },
  ],
  middle: [],
  bottom: [],
  hidden: [],
  keepLines: [],
};

export function groupRowLayoutFork(
  row: {
    readonly layout: SidebarRowLayout;
    readonly groupCompact?: boolean | undefined;
    readonly variant: string;
  },
  thread: SidebarThreadSummary,
): SidebarRowLayout {
  if (row.variant !== "card" || !row.groupCompact) return row.layout;
  const status = resolveThreadListStatus(thread);
  return status === "working" || status === "waiting" ? COMPACT_GROUP_ROW_LAYOUT_FORK : row.layout;
}
