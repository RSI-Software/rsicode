import type { SourceControlDiscoveryResult, SourceControlProviderAuth } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import { signedInGitHubLoginFork } from "./githubAccount.logic.fork";

const discovery = (auth: Partial<SourceControlProviderAuth>) =>
  ({
    versionControlSystems: [],
    sourceControlProviders: [
      {
        kind: "github",
        auth: {
          status: "authenticated",
          account: Option.none(),
          host: Option.none(),
          detail: Option.none(),
          ...auth,
        },
      },
    ],
  }) as unknown as SourceControlDiscoveryResult;

describe("signedInGitHubLoginFork", () => {
  it("offers the active github.com account, never another host's", () => {
    const account = (host: string, login: string, active: boolean) => ({
      host,
      account: login,
      active,
      authenticated: true,
    });
    expect(
      signedInGitHubLoginFork(
        discovery({
          accounts: [
            account("ghe.example.com", "work-me", true),
            account("github.com", "old-me", false),
            account("github.com", "me", true),
          ],
        }),
      ),
    ).toBe("me");
    expect(
      signedInGitHubLoginFork(
        discovery({ account: Option.some("work-me"), host: Option.some("ghe.example.com") }),
      ),
    ).toBeNull();
  });

  it("offers nothing while signed out", () => {
    expect(
      signedInGitHubLoginFork(discovery({ status: "unauthenticated", account: Option.some("me") })),
    ).toBeNull();
    expect(signedInGitHubLoginFork(null)).toBeNull();
  });
});
