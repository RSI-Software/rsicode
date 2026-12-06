import { assert, it } from "@effect/vitest";
import type * as Electron from "electron";

import { trimAppContextMenuFork } from "./AppContextMenu.fork.ts";

const editing = (): Electron.MenuItemConstructorOptions[] => [
  { role: "cut" },
  { role: "copy" },
  { role: "paste" },
  { role: "selectAll" },
];
const params = (overrides: Partial<Electron.ContextMenuParams>) =>
  ({ isEditable: false, selectionText: "", ...overrides }) as Electron.ContextMenuParams;

it("leaves app menus to the renderer while preserving native text actions", () => {
  const plain = editing();
  assert.isFalse(trimAppContextMenuFork(plain, params({}), true));
  assert.deepEqual(plain, []);

  const editable = editing();
  assert.isTrue(trimAppContextMenuFork(editable, params({ isEditable: true }), true));
  assert.lengthOf(editable, 4);

  const selected = editing();
  assert.isTrue(trimAppContextMenuFork(selected, params({ selectionText: "text" }), true));
  assert.lengthOf(selected, 4);

  const guest = editing();
  assert.isTrue(trimAppContextMenuFork(guest, params({}), false));
  assert.lengthOf(guest, 4);
});
