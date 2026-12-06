import type { RightPanelSurface } from "./rightPanelStore";

export function retainFileExplorerFork(
  beforeOpen: readonly RightPanelSurface[],
  filtered: RightPanelSurface[],
): void {
  const index = beforeOpen.findIndex((surface) => surface.kind === "files");
  const explorer = beforeOpen[index];
  if (explorer) filtered.splice(index, 0, explorer);
}
