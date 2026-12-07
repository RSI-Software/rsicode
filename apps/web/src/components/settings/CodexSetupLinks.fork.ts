import { codexAuthHandoffUrl } from "@t3tools/shared/codexAuthHandoff";
import { retargetForkAppLink } from "@t3tools/shared/forkAppLinks.fork";

export function forkCodexAuthHandoffUrl(...args: Parameters<typeof codexAuthHandoffUrl>) {
  const url = new URL(codexAuthHandoffUrl(...args));
  retargetForkAppLink(url, import.meta.env.APP_VERSION);
  return url.href;
}
