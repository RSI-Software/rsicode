// oxlint-disable effecttsgo/node-builtin-import -- the rename runs on real files before the runtime starts.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { adoptForkAppImageName, forkAppImagePath } from "./DesktopAppImageName.fork.ts";

const NIGHTLY = "0.1.16-rsi-nightly.20261208.22";
let root = "";
afterEach(() => NodeFS.rmSync(root, { recursive: true, force: true }));

describe("adoptForkAppImageName", () => {
  it("names the file for its channel and leaves other names alone", () => {
    expect(forkAppImagePath("/opt/T3-Code-x86_64.AppImage", "0.1.15-rsi.1")).toBe(
      "/opt/rsicode-x86_64.AppImage",
    );
    expect(forkAppImagePath("/opt/T3-Code-0.0.38-hyprws.1-x86_64.AppImage", NIGHTLY)).toBeNull();
    expect(forkAppImagePath("/opt/T3-Code-x86_64.AppImage", "0.1.15")).toBeNull();
  });

  it("renames the AppImage, keeps its old path as a link, points APPIMAGE, launchers, and t3code links at it", () => {
    root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "appimage-name-"));
    const from = NodePath.join(root, "T3-Code-Nightly-x86_64.AppImage");
    const taken = NodePath.join(root, "rsicode-nightly-x86_64.AppImage");
    const to = NodePath.join(root, "rsicode-nightly-x86_64-2.AppImage");
    const apps = NodePath.join(root, "share", "applications");
    const handler = NodePath.join(root, "share", "com.t3tools.T3Code", "open-url");
    NodeFS.mkdirSync(NodePath.dirname(handler), { recursive: true });
    NodeFS.mkdirSync(apps);
    NodeFS.writeFileSync(from, "app");
    NodeFS.writeFileSync(taken, "newer download");
    NodeFS.writeFileSync(handler, `#!/bin/sh\napp='${from}'\n`);
    const write = (name: string, body: string) =>
      NodeFS.writeFileSync(NodePath.join(apps, name), `[Desktop Entry]\n${body}\n`);
    write("com.t3tools.T3Code.desktop", `Exec=${handler} %U\nNoDisplay=true`);
    write("t3code-url-handler.desktop", `Exec="${from}" %U\nNoDisplay=true`);
    write(
      "t3code.desktop",
      `Name=T3 Code\nExec=env -u ELECTRON_RUN_AS_NODE ${from} --no-sandbox %U`,
    );
    write("stock.desktop", "Exec=/elsewhere/T3-Code-x86_64.AppImage %U\nNoDisplay=true");
    write("viewer.desktop", `Exec=/usr/bin/viewer ${from} %U\nNoDisplay=true`);
    write(
      "menu.desktop",
      `Name=T3 Code (Nightly)\nExec=${from} %U\nStartupWMClass=T3 Code\nIcon=${from}.png`,
    );
    NodeFS.symlinkSync(
      NodePath.join(root, "gone.desktop"),
      NodePath.join(apps, "dangling.desktop"),
    );
    write("backup.desktop", `Exec=${from}.bak %U\nNoDisplay=true`);
    const mimeapps = NodePath.join(root, "mimeapps.list");
    NodeFS.writeFileSync(
      mimeapps,
      "[Default Applications]\nx-scheme-handler/t3code=com.t3tools.T3Code.desktop\n" +
        "[Added Associations]\nx-scheme-handler/t3code=com.t3tools.T3Code.desktop;\n",
    );
    const env: NodeJS.ProcessEnv = {
      APPIMAGE: from,
      XDG_DATA_HOME: NodePath.join(root, "share"),
      XDG_CONFIG_HOME: root,
    };

    adoptForkAppImageName(NIGHTLY, env);

    expect(env.APPIMAGE).toBe(to);
    expect(NodeFS.readlinkSync(from)).toBe(NodePath.basename(to));
    expect(NodeFS.readFileSync(to, "utf8")).toBe("app");
    expect(NodeFS.readFileSync(taken, "utf8")).toBe("newer download");
    expect(NodeFS.readdirSync(apps).toSorted()).toEqual([
      "backup.desktop",
      "dangling.desktop",
      "menu.desktop",
      "stock.desktop",
      "t3code.desktop",
      "viewer.desktop",
    ]);
    expect(NodeFS.existsSync(handler)).toBe(false);
    expect(NodeFS.readFileSync(NodePath.join(apps, "t3code.desktop"), "utf8")).toContain(
      `Name=RSI Code Nightly\nExec=env -u ELECTRON_RUN_AS_NODE ${to} --no-sandbox %U`,
    );
    expect(NodeFS.readFileSync(NodePath.join(apps, "menu.desktop"), "utf8")).toContain(
      `Name=RSI Code Nightly\nExec=${to} %U\nStartupWMClass=nz.rsi.rsicode\nIcon=${from}.png`,
    );
    expect(NodeFS.readFileSync(mimeapps, "utf8")).toBe(
      "[Default Applications]\nx-scheme-handler/t3code=nz.rsi.rsicode.desktop\n" +
        "[Added Associations]\nx-scheme-handler/t3code=com.t3tools.T3Code.desktop;\n",
    );
  });
});
