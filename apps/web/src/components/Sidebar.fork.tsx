// Fork-owned sidebar "open project window" desktop bridge action. Upstream `Sidebar.tsx`
// carries only marked hook lines pointing here: the bridge probe, the open-window callback,
// the rendered button, and the settings button's desktop-aware class name.
import { type MouseEvent as ReactMouseEvent } from "react";
import { ExternalLinkIcon } from "lucide-react";

import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  openInNewWindowRequest,
  requestDesktopWindow,
  supportsDesktopProjectWindows,
  type DesktopProjectWindowBridge,
} from "../desktopWindows.fork";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { Button } from "./ui/button";

/** The desktop bridge, when the current window supports opening project windows. */
export const desktopProjectWindowBridgeFork = (): DesktopProjectWindowBridge | null =>
  typeof window !== "undefined" && supportsDesktopProjectWindows(window.desktopBridge)
    ? window.desktopBridge
    : null;

/** The sidebar row's "open project window" click handler. */
export const openProjectWindowFork =
  (
    desktopBridge: DesktopProjectWindowBridge | null,
    dispatchProjectScopeMenu: (action: { type: "open-changed"; open: false }) => void,
  ): ((event: ReactMouseEvent<HTMLButtonElement>, projectGroup: SidebarProjectSnapshot) => void) =>
  (event: ReactMouseEvent<HTMLButtonElement>, projectGroup: SidebarProjectSnapshot) => {
    event.preventDefault();
    event.stopPropagation();
    dispatchProjectScopeMenu({ type: "open-changed", open: false });
    if (!desktopBridge) return;
    requestDesktopWindow(
      desktopBridge,
      openInNewWindowRequest(scopeProjectRef(projectGroup.environmentId, projectGroup.id)),
    );
  };

/** The row's "open in new window" button, rendered only when the desktop bridge supports it. */
export function SidebarOpenProjectWindowButtonFork(props: {
  readonly desktopBridge: DesktopProjectWindowBridge | null;
  readonly project: SidebarProjectSnapshot;
  readonly onOpen: (
    event: ReactMouseEvent<HTMLButtonElement>,
    project: SidebarProjectSnapshot,
  ) => void;
}) {
  if (!props.desktopBridge) return null;
  return (
    <Button
      size="icon-xs"
      variant="ghost-muted"
      tabIndex={-1}
      aria-hidden="true"
      title={`Open ${props.project.displayName} in new window`}
      className="ml-auto pointer-fine:hidden pointer-fine:in-data-highlighted:flex"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        props.onOpen(event, props.project);
      }}
    >
      <ExternalLinkIcon className="size-3.5" />
    </Button>
  );
}
