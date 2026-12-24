// Fork-only (colleague-collab): the GitHub login Settings → Sharing & access offers to link.
import { GitHubLoginFork } from "@t3tools/contracts/collaborator.fork";
import type { SourceControlDiscoveryResult } from "@t3tools/contracts/sourceControl";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const isLogin = Schema.is(GitHubLoginFork);
const GITHUB_HOST = "github.com";

/**
 * The account the server's `gh` is signed in to on github.com, if any. Only github.com: a login on
 * another host names someone else there, so its github.com picture would be wrong.
 */
export function signedInGitHubLoginFork(
  discovery: SourceControlDiscoveryResult | null,
): string | null {
  const github = discovery?.sourceControlProviders.find((provider) => provider.kind === "github");
  if (github === undefined) return null;
  const { auth } = github;
  const listed = auth.accounts?.find(
    (account) => account.host === GITHUB_HOST && account.active && account.authenticated,
  )?.account;
  const host = Option.getOrNull(auth.host);
  const login =
    listed ??
    (auth.status === "authenticated" && (host === null || host === GITHUB_HOST)
      ? Option.getOrUndefined(auth.account)
      : undefined);
  return login !== undefined && isLogin(login) ? login : null;
}
