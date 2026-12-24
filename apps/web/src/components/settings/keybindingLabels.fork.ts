import type { KeybindingCommand } from "@t3tools/contracts/keybindings";
import { msg } from "gt-react";

export const forkKeybindingLabels: Partial<Record<KeybindingCommand, string>> = {
  "terminal.focus": msg("Terminal: Focus"),
  "chat.focusComposer": msg("Chat: Focus Composer"),
};
