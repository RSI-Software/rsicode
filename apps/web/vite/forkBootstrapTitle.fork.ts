import {
  FORK_APP_NAME,
  forkAppDisplayName,
  forkIdentityApplies,
} from "@t3tools/shared/forkIdentity";
import type { Plugin } from "vite-plus";

export function forkBootstrapTitlePlugin(version: string): Plugin {
  return {
    name: "rsicode:bootstrap-title",
    apply: "build",
    transformIndexHtml(html) {
      if (!forkIdentityApplies(version)) return html;
      const title = forkAppDisplayName(version.includes("-rsi-nightly.") ? "Nightly" : "Beta");
      return html
        .replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`)
        .replace(
          'aria-label="T3 Code splash screen"',
          `aria-label="${FORK_APP_NAME} splash screen"`,
        )
        .replace('alt="T3 Code"', `alt="${FORK_APP_NAME}"`);
    },
  };
}
