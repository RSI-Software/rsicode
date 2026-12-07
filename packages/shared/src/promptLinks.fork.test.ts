import { describe, expect, it } from "vite-plus/test";

import { appLinkSchemeForVersion, retargetForkAppLink } from "./forkAppLinks.fork.ts";
import {
  parseNewThreadLink,
  promptLinkAppPath,
  promptLinkDeepLink,
  type PromptLinkSourceControl,
} from "./promptLinks.ts";

const githubRepo = (path: string) => ({
  host: "github.com",
  path,
  url: `https://github.com/${path}`,
});
const labelledRepo = githubRepo("RSI-Software/rsi");
const explicitRepo = githubRepo("donjor/bakery");
const bitbucketRepo = {
  host: "bitbucket.org",
  path: "team/repo",
  url: "https://bitbucket.org/team/repo",
};
const repositories = new Map(
  [labelledRepo, explicitRepo, bitbucketRepo].map((repo) => [repo.url, repo]),
);
const sourceControl: PromptLinkSourceControl = {
  repository: (url) => repositories.get(url) ?? null,
  pullRequest: () => null,
};

const repositoryOf = (search: Record<string, string>) => {
  const link = parseNewThreadLink(new URLSearchParams(search).toString(), sourceControl);
  return link.ok && link.value.kind === "new" ? link.value.repository : "invalid";
};

describe("parseNewThreadLink with a Linear repo label", () => {
  const prompt = [
    "Work on Linear issue PLAT-1:",
    '<issue identifier="PLAT-1">',
    "<label>Area › dx</label>",
    "<label>repo › RSI-Software/rsi</label>",
    "</issue>",
  ].join("\n");

  it("opens the labelled repository when the link names none", () => {
    expect(repositoryOf({ prompt })).toEqual(labelledRepo);
    expect(repositoryOf({ prompt: `<label>Repo › ${labelledRepo.url}</label>` })).toEqual(
      labelledRepo,
    );
  });

  it("keeps the link's own repository and ignores other labels", () => {
    expect(repositoryOf({ prompt, repo: "donjor/bakery" })).toEqual(explicitRepo);
    expect(repositoryOf({ prompt, repo: bitbucketRepo.url })).toEqual(bitbucketRepo);
    expect(repositoryOf({ prompt: `<label>Repo › ${bitbucketRepo.url}</label>` })).toBeNull();
    expect(repositoryOf({ prompt: "<label>Repo › unknown/repo</label>" })).toBeNull();
    expect(repositoryOf({ prompt: "<label>Repo › bakery</label>" })).toBeNull();
    expect(repositoryOf({ prompt: "<label>Area › dx</label>" })).toBeNull();
  });
});

describe("RSI Code prompt links", () => {
  it.each([
    ["0.1.15", "t3code"],
    ["0.1.15-rsi.1", "rsicode"],
    ["0.1.15-rsi-nightly.20261208.1", "rsicode"],
    ["0.1.15-hyprws-nightly.20261208.1", "t3code"],
  ])("builds links for %s", (version, scheme) => {
    const path = "/env-1/mcp%3A1";
    const link = promptLinkDeepLink(path, appLinkSchemeForVersion(version));
    expect(link).toBe(`${scheme}://threads/env-1/mcp%3A1`);
    expect(promptLinkAppPath(link)).toBe(path);

    const returnUrl = new URL("t3code://app/settings/providers");
    retargetForkAppLink(returnUrl, version);
    expect(returnUrl.href).toBe(`${scheme}://app/settings/providers`);
  });
});
