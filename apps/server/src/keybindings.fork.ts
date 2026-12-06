import * as Predicate from "effect/Predicate";

/**
 * Fork-only: command ids the fork once shipped and has since removed: the
 * window commands (RSI-1704) and the workspaces project chooser. A saved
 * keybindings file still naming one would otherwise fail to decode, and one
 * invalid entry blocks the startup sync of new defaults.
 */
const REMOVED_KEYBINDING_COMMANDS: ReadonlySet<unknown> = new Set([
  "window.new",
  "window.openProject",
  "window.openInNew",
  "project.openWindow",
  "projectFilter.choose",
]);

// Checks the leniently parsed entries, so comments never meet it.
export const isRemovedKeybindingCommandFork = (entry: unknown): boolean =>
  Predicate.hasProperty(entry, "command") && REMOVED_KEYBINDING_COMMANDS.has(entry.command);
