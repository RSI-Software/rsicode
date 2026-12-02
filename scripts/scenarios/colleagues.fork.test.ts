// @effect-diagnostics nodeBuiltinImport:off - runs stub server fixtures in an isolated directory.
// Fork-only (colleague-collab): extra servers' homes stay apart, and teardown restores every name.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import { afterAll, expect, it, vi } from "vite-plus/test";

import { ScenarioError } from "./shell.ts";

const fixture = await vi.hoisted(async () => {
  const fs = await import("node:fs/promises");
  const os = await import("node:os");
  const path = await import("node:path");
  return {
    root: await fs.mkdtemp(path.join(os.tmpdir(), "colleague-servers-")),
    alice: "http://alice.test",
    names: new Map<string, string>(),
    aliceOnline: true,
  };
});
const { root } = fixture;
const BOB = "http://bob.test";
afterAll(() => NodeFSP.rm(root, { recursive: true, force: true }));

vi.mock("../e2e.config.ts", () => ({
  APP_DIR: fixture.root,
  T3_HOME: NodePath.join(fixture.root, "home"),
}));

// A fake client per server: Alice goes offline mid-setup, so restoring her name fails.
vi.mock("./t3.ts", async (importOriginal) => {
  const offline = (origin: string) => origin === fixture.alice && !fixture.aliceOnline;
  return {
    ...(await importOriginal<typeof import("./t3.ts")>()),
    rpcClient: (_home: string, origin: string) =>
      Effect.succeed({
        "server.getSettings": () => Effect.succeed({ displayNameFork: `${origin} before` }),
        "server.updateSettings": ({ patch }: { patch: { displayNameFork: string } }) =>
          offline(origin)
            ? new ScenarioError({ message: `${origin} is offline` })
            : Effect.sync(() => fixture.names.set(origin, patch.displayNameFork)),
        "colleague.inviteLinkFork": () =>
          Effect.sync(() => {
            fixture.aliceOnline = false;
          }).pipe(Effect.andThen(new ScenarioError({ message: "Alice went offline" }))),
      }),
  };
});

import { makeColleaguesFork, startServersFork } from "./colleagues.fork.ts";

it("a new batch keeps a live batch's homes and the mobile fixture's", async () => {
  const mobileHome = NodePath.join(root, "home-mobile");
  await NodeFSP.mkdir(mobileHome, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(mobileHome, "kept"), "");
  const ready = NodePath.join(root, "ready");
  const second = NodePath.join(root, "second");
  NodeChildProcess.execFileSync("mkfifo", [ready]);
  // The first start stays up and names its home through `ready`; later starts fail at once.
  await NodeFSP.mkdir(NodePath.join(root, "apps/server/src"), { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(root, "apps/server/src/bin.ts"),
    [
      'import { existsSync, writeFileSync } from "node:fs";',
      `if (existsSync(${JSON.stringify(second)})) process.exit(1);`,
      'const home = process.argv[process.argv.indexOf("--base-dir") + 1];',
      'writeFileSync(`${home}/kept`, "");',
      `writeFileSync(${JSON.stringify(ready)}, JSON.stringify({ pid: process.pid, home }));`,
      "setInterval(() => {}, 1 << 30);",
    ].join("\n"),
  );
  const first = startServersFork("http://127.0.0.1:5733", ["Alice"]);
  const alice: { pid: number; home: string } = JSON.parse(await NodeFSP.readFile(ready, "utf8"));
  try {
    await NodeFSP.writeFile(second, "");
    await expect(startServersFork("http://127.0.0.1:5733", ["Mobile"])).rejects.toThrow(
      "exited with code 1",
    );
    await expect(NodeFSP.access(NodePath.join(alice.home, "kept"))).resolves.toBeUndefined();
    await expect(NodeFSP.access(NodePath.join(mobileHome, "kept"))).resolves.toBeUndefined();
  } finally {
    process.kill(alice.pid);
  }
  await expect(first).rejects.toThrow();
  await expect(NodeFSP.access(alice.home)).rejects.toThrow("ENOENT");
});

it("gives the accepter its name back when the sharer is offline", async () => {
  const sharer = { home: "alice", origin: fixture.alice, name: "Alice" };
  const accepter = { home: "bob", origin: BOB, name: "Bob" };
  await expect(makeColleaguesFork(sharer, accepter)).rejects.toBeDefined();
  expect(fixture.names.get(BOB)).toBe(`${BOB} before`);
});
