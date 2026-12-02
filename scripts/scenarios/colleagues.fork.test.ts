// @effect-diagnostics nodeBuiltinImport:off - runs a failing server fixture in an isolated directory.
// Fork-only (colleague-collab): extra servers' homes never land on another fixture's home.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";

const root = await vi.hoisted(async () => {
  const fs = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  return fs.mkdtemp(path.join(os.tmpdir(), "colleague-servers-"));
});

vi.mock("../e2e.config.ts", () => ({
  APP_DIR: root,
  T3_HOME: NodePath.join(root, "home"),
}));

import { startServersFork } from "./colleagues.fork.ts";

it("keeps the mobile fixture's home when a server is named Mobile", async () => {
  const mobileHome = NodePath.join(root, "home-mobile");
  await NodeFSP.mkdir(mobileHome, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(mobileHome, "kept"), "");
  await NodeFSP.mkdir(NodePath.join(root, "apps/server/src"), { recursive: true });
  await NodeFSP.writeFile(NodePath.join(root, "apps/server/src/bin.ts"), "process.exit(1);\n");
  try {
    await expect(startServersFork("http://127.0.0.1:5733", ["Mobile"])).rejects.toThrow(
      "exited with code 1",
    );
    await expect(NodeFSP.access(NodePath.join(mobileHome, "kept"))).resolves.toBeUndefined();
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});
