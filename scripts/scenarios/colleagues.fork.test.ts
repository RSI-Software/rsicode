// oxlint-disable effecttsgo/node-builtin-import -- Checks real server homes in an isolated directory.
// Fork-only (colleague-collab): extra servers' homes stay apart, and teardown restores every name.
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
    serversStart: true,
  };
});
const { root } = fixture;
const BOB = "http://bob.test";
afterAll(() => NodeFSP.rm(root, { recursive: true, force: true }));

vi.mock("../e2e.config.ts", () => ({
  APP_DIR: fixture.root,
  T3_HOME: NodePath.join(fixture.root, "home"),
}));

// Launches nothing: a server that starts prints its token, else it exits at once.
vi.mock("./start-app.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./start-app.ts")>()),
  start: ({ onLine }: { onLine: (line: string) => Effect.Effect<void, never, never> }) =>
    fixture.serversStart
      ? onLine("Token: t").pipe(Effect.as({ exitCode: Effect.never }))
      : Effect.succeed({ exitCode: Effect.succeed(1) }),
}));

// A fake client per server: Alice goes offline mid-setup, so restoring her name fails.
vi.mock("./t3.ts", async (importOriginal) => {
  const offline = (origin: string) => origin === fixture.alice && !fixture.aliceOnline;
  return {
    ...(await importOriginal<typeof import("./t3.ts")>()),
    rpcClient: (_home: string, origin: string) =>
      Effect.succeed({
        "server.getConfig": () =>
          Effect.succeed({
            providers: [{ instanceId: "devReplay", models: [{ slug: "showcase" }] }],
          }),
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
  const first = await startServersFork("http://127.0.0.1:5733", [{ name: "Alice" }]);
  const aliceHome = first.servers[0]!.home;
  try {
    await NodeFSP.writeFile(NodePath.join(aliceHome, "kept"), "");
    fixture.serversStart = false;
    await expect(startServersFork("http://127.0.0.1:5733", [{ name: "Mobile" }])).rejects.toThrow(
      "exited with code 1",
    );
    await expect(NodeFSP.access(NodePath.join(aliceHome, "kept"))).resolves.toBeUndefined();
    await expect(NodeFSP.access(NodePath.join(mobileHome, "kept"))).resolves.toBeUndefined();
  } finally {
    await first.stop();
  }
  await expect(NodeFSP.access(aliceHome)).rejects.toThrow("ENOENT");
});

it("gives the accepter its name back when the sharer is offline", async () => {
  const sharer = { home: "alice", origin: fixture.alice, name: "Alice" };
  const accepter = { home: "bob", origin: BOB, name: "Bob" };
  await expect(makeColleaguesFork(sharer, accepter)).rejects.toMatchObject({
    message: expect.stringMatching(new RegExp(`Alice went offline.*${fixture.alice} is offline`)),
    errors: [{ message: "Alice went offline" }, { message: `${fixture.alice} is offline` }],
  });
  expect(fixture.names.get(BOB)).toBe(`${BOB} before`);
});
