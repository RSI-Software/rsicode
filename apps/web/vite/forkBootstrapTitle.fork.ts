// oxlint-disable effecttsgo/node-builtin-import -- A Vite build hook, outside any Effect runtime.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  FORK_APP_NAME,
  forkAppDisplayName,
  forkIdentityApplies,
} from "@t3tools/shared/forkIdentity";
import type { Plugin } from "vite-plus";

// The logo alone does not say which app is starting, so the splash names it below the logo.
const SPLASH_NAME = `<p id="boot-shell-name">${FORK_APP_NAME}</p>`;
const SPLASH_NAME_STYLE = `<style>
  #boot-shell-name { position: absolute; top: 100%; margin: 4px 0 0; font: 600 15px system-ui; white-space: nowrap; }
  #boot-shell-progress { top: calc(100% + 32px); }
</style>`;

export function forkBootstrapTitlePlugin(version: string): Plugin {
  const applies = forkIdentityApplies(version);
  const title = forkAppDisplayName(version.includes("-rsi-nightly.") ? "Nightly" : "Beta");
  return {
    name: "rsicode:bootstrap-title",
    apply: "build",
    transformIndexHtml(html) {
      if (!applies) return html;
      return html
        .replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`)
        .replace(
          'aria-label="T3 Code splash screen"',
          `aria-label="${FORK_APP_NAME} splash screen"`,
        )
        .replace('alt="T3 Code" />', `alt="" />${SPLASH_NAME}`)
        .replace("</head>", `${SPLASH_NAME_STYLE}</head>`);
    },
    // The manifest is a public file Vite copies as-is, so rename the installed web app after write.
    async writeBundle(options) {
      if (!applies || options.dir === undefined) return;
      const file = NodePath.join(options.dir, "manifest.webmanifest");
      const manifest = JSON.parse(await NodeFSP.readFile(file, "utf8"));
      await NodeFSP.writeFile(
        file,
        `${JSON.stringify({ ...manifest, name: title, short_name: FORK_APP_NAME }, null, 2)}\n`,
      );
    },
  };
}
