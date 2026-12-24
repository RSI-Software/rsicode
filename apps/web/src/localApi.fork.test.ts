import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type { ConfirmDialogOptions, ContextMenuItem, DesktopBridge } from "@t3tools/contracts/ipc";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
const showContextMenuFallbackMock = vi.fn<
  <T extends string>(
    items: readonly ContextMenuItem<T>[],
    position?: {
      x: number;
      y: number;
    },
  ) => Promise<T | null>
>();
const dismissContextMenuMock = vi.fn<() => void>();
const requestConfirmDialogMock =
  vi.fn<(message: string, options?: ConfirmDialogOptions) => Promise<boolean> | undefined>();
vi.mock("./contextMenuFallback", () => ({
  showContextMenuFallback: showContextMenuFallbackMock,
  dismissContextMenu: dismissContextMenuMock,
}));
vi.mock("./confirmDialog", () => ({
  requestConfirmDialog: requestConfirmDialogMock,
}));
function createLocalStorageStub(): Storage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
    clear: () => values.clear(),
    key: (index) => [...values.keys()][index] ?? null,
    get length() {
      return values.size;
    },
  };
}
function testWindow(): Window & typeof globalThis {
  return globalThis.window ?? (globalThis as unknown as Window & typeof globalThis);
}
beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  if (globalThis.window === undefined) {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: globalThis,
    });
  }
  Reflect.deleteProperty(testWindow(), "desktopBridge");
  Object.defineProperty(testWindow(), "localStorage", {
    configurable: true,
    value: createLocalStorageStub(),
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});
describe("LocalApi", () => {
  it("uses the themed context-menu renderer with a desktop bridge", async () => {
    showContextMenuFallbackMock.mockResolvedValue("delete");
    const showContextMenu = vi.fn().mockResolvedValue("native-delete");
    testWindow().desktopBridge = { showContextMenu } as unknown as DesktopBridge;
    const { createLocalApi } = await import("./localApi");
    const items = [{ id: "delete", label: "Delete" }] as const;
    await expect(createLocalApi().contextMenu.show(items, { x: 4, y: 5 })).resolves.toBe("delete");
    expect(showContextMenuFallbackMock).toHaveBeenCalledWith(
      items,
      { x: 4, y: 5 },
      undefined,
      expect.any(Function),
      undefined,
    );
    expect(showContextMenu).not.toHaveBeenCalled();
  });
  it("dismisses an open themed context menu with a desktop bridge", async () => {
    testWindow().desktopBridge = {} as DesktopBridge;
    const { createLocalApi } = await import("./localApi");
    await createLocalApi().contextMenu.close();
    expect(dismissContextMenuMock).toHaveBeenCalledOnce();
  });
  it("delegates dialogs and persistence to the desktop bridge", async () => {
    const pickFolder = vi.fn().mockResolvedValue("/tmp/project");
    const getClientSettings = vi.fn().mockResolvedValue(DEFAULT_CLIENT_SETTINGS);
    const setClientSettings = vi.fn().mockResolvedValue(undefined);
    testWindow().desktopBridge = {
      pickFolder,
      getClientSettings,
      setClientSettings,
    } as unknown as DesktopBridge;
    const { createLocalApi } = await import("./localApi");
    const api = createLocalApi();
    requestConfirmDialogMock.mockReturnValue(undefined);
    await expect(api.dialogs.confirm("Install update?")).resolves.toBe(false);
    await expect(api.dialogs.pickFolder({ initialPath: "/tmp" })).resolves.toBe("/tmp/project");
    await expect(api.persistence.getClientSettings()).resolves.toEqual(DEFAULT_CLIENT_SETTINGS);
    await api.persistence.setClientSettings(DEFAULT_CLIENT_SETTINGS);
    expect(pickFolder).toHaveBeenCalledWith({ initialPath: "/tmp" });
    expect(getClientSettings).toHaveBeenCalledTimes(1);
    expect(setClientSettings).toHaveBeenCalledWith(DEFAULT_CLIENT_SETTINGS);
  });
});
