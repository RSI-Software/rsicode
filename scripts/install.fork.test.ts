// oxlint-disable effecttsgo/node-builtin-import -- Drives the real shell installer with stub curl and uname binaries.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

// The releases API does not list by version: .7 comes before .11, as it did live.
const RELEASES = JSON.stringify([
  { tag_name: "v0.1.15-rsi-nightly.20261207.7" },
  { tag_name: "v0.1.15-rsi-nightly.20261207.11" },
  { tag_name: "v0.1.15-rsi-nightly.20261207.8" },
  { tag_name: "v0.1.14-hyprws-nightly.20261205.1600" },
  { tag_name: "v0.1.14-rsi.1" },
  { tag_name: "v0.1.13-hyprws.1" },
]);

// Serves the fixtures for the latest-release page and the releases API and 404s everything
// else, so the installer stops right after announcing the version it resolved.
const STUB_CURL = `#!/bin/sh
url= out=
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift ;;
    http*) url="$1" ;;
  esac
  shift
done
printf '%s\\n' "$url" >> "$STUB_DIR/urls"
case "$url" in
  */releases/latest) printf '{"tag_name":"v0.1.14-rsi.1"}' > "$out"; printf 200 ;;
  https://api.github.com/*) cp "$STUB_DIR/releases.json" "$out"; printf 200 ;;
  *) : > "$out"; printf 404 ;;
esac
`;

const roots: Array<string> = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => NodeFSP.rm(root, { recursive: true, force: true })),
  );
});

const runInstaller = async (input: {
  uname: string;
  env?: Record<string, string>;
  desktopVersion?: string;
}) => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-install-fork-"));
  roots.push(root);
  const bin = NodePath.join(root, "stub-bin");
  await NodeFSP.mkdir(bin);
  await NodeFSP.writeFile(NodePath.join(root, "releases.json"), RELEASES);
  await NodeFSP.writeFile(NodePath.join(bin, "curl"), STUB_CURL, { mode: 0o755 });
  const [system, machine] = input.uname.split(" ");
  await NodeFSP.writeFile(
    NodePath.join(bin, "uname"),
    `#!/bin/sh\ncase "$1" in -s) echo ${system} ;; -m) echo ${machine} ;; esac\n`,
    { mode: 0o755 },
  );
  if (input.desktopVersion !== undefined) {
    const launcher = NodePath.join(root, "home/.rsicode/bin/rsicode");
    const command = NodePath.join(root, "home/.local/bin/rsicode");
    for (const path of [launcher, command]) {
      await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true });
    }
    await NodeFSP.writeFile(launcher, `#!/bin/sh\necho 'rsicode v${input.desktopVersion}'\n`, {
      mode: 0o755,
    });
    await NodeFSP.symlink(launcher, command);
  }
  const result = NodeChildProcess.spawnSync(
    "sh",
    [NodePath.resolve(import.meta.dirname, "install.sh")],
    {
      encoding: "utf8",
      env: {
        PATH: `${bin}:${process.env.PATH ?? ""}`,
        HOME: NodePath.join(root, "home"),
        STUB_DIR: root,
        ...input.env,
      },
    },
  );
  const urls = await NodeFSP.readFile(NodePath.join(root, "urls"), "utf8").catch(() => "");
  return { status: result.status, stderr: result.stderr, urls: urls.trim().split("\n") };
};

describe.skipIf(HostProcess.Platform.defaultValue() !== "linux")("fork installer", () => {
  it("resolves the stable from the fork's latest release", async () => {
    const { stderr, urls } = await runInstaller({ uname: "Linux x86_64" });
    expect(stderr).toContain("Installing RSI Code 0.1.14-rsi.1\n");
    expect(urls).toEqual([
      "https://github.com/RSI-Software/rsicode/releases/latest",
      "https://github.com/RSI-Software/rsicode/releases/download/v0.1.14-rsi.1/SHA256SUMS",
    ]);
  });

  it("resolves the newest fork nightly on the nightly channel", async () => {
    const { stderr } = await runInstaller({
      uname: "Linux x86_64",
      env: { T3CODE_CHANNEL: "nightly" },
    });
    expect(stderr).toContain("Installing RSI Code 0.1.15-rsi-nightly.20261207.11\n");
  });

  it("keeps the desktop app's rsicode command only while it is newer", async () => {
    const newer = await runInstaller({
      uname: "Linux x86_64",
      desktopVersion: "0.1.15-rsi-nightly.20261207.11",
    });
    expect(newer.status, newer.stderr).toBe(0);
    expect(newer.stderr).toContain(
      "Kept the rsicode command from your desktop app: it runs 0.1.15-rsi-nightly.20261207.11, newer than 0.1.14-rsi.1.",
    );
    const older = await runInstaller({
      uname: "Linux x86_64",
      desktopVersion: "0.1.14-rsi-nightly.20261201.1",
    });
    expect(older.stderr).toContain("Installing RSI Code 0.1.14-rsi.1\n");
  });

  it.each(["Darwin arm64", "Linux aarch64"])("refuses %s in one line", async (uname) => {
    const { status, stderr, urls } = await runInstaller({ uname });
    expect(status).toBe(1);
    expect(stderr.trim().split("\n").at(-1)).toBe(
      `rsicode install: RSI-Software/rsicode ships Linux x64 builds only, not ${uname}`,
    );
    expect(urls).toEqual([""]);
  });
});
