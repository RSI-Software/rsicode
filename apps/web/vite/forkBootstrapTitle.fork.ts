import { forkAppDisplayName } from "@t3tools/shared/forkAppName.fork";
import type { Plugin } from "vite-plus";

import { resolveWebAppStageLabel } from "../src/branding.logic";

/** Runs after `bootstrapTitlePlugin` and restamps index.html's title as RSI Code. */
export function forkBootstrapTitlePlugin(hostedAppChannel: string | undefined): Plugin {
  let development = false;
  return {
    name: "rsicode:bootstrap-title",
    configResolved(config) {
      development = !config.isProduction;
    },
    transformIndexHtml(html) {
      const title = forkAppDisplayName(resolveWebAppStageLabel({ hostedAppChannel, development }));
      return html.replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`);
    },
  };
}
