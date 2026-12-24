import type { LocalApi } from "@t3tools/contracts/ipc";
import { getMessages } from "gt-react";

import { dismissContextMenu, showContextMenuFallback } from "./contextMenuFallback";

export function themedDesktopContextMenuFork(): Partial<Pick<LocalApi, "contextMenu">> {
  if (!window.desktopBridge) return {};
  return {
    contextMenu: {
      show: async (items, position, source, options) =>
        showContextMenuFallback(items, position, source, await getMessages(), options?.minWidth),
      close: async () => dismissContextMenu(),
    },
  };
}
