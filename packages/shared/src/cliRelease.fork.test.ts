import { describe, expect, it } from "vite-plus/test";

import {
  cliArchiveFileName,
  cliReleaseChannelOf,
  cliReleaseDownloadBaseUrl,
  cliReleaseIndexPageUrl,
  newestCliReleaseVersion,
} from "./cliRelease.ts";

describe("cliRelease (fork)", () => {
  it("names fork release archives by platform and format", () => {
    expect(cliArchiveFileName("0.1.14-rsi.2", "linux-x64")).toBe(
      "rsicode-0.1.14-rsi.2-linux-x64.tar.gz",
    );
    expect(cliArchiveFileName("0.1.14-rsi.2", "win32-arm64")).toBe(
      "t3-0.1.14-rsi.2-win32-arm64.zip",
    );
  });

  it("resolves download URLs under the fork's tagged release, honoring a mirror", () => {
    expect(cliReleaseDownloadBaseUrl("0.0.43-hyprws.3")).toBe(
      "https://github.com/RSI-Software/t3code-rsi/releases/download/v0.0.43-hyprws.3",
    );
    expect(cliReleaseDownloadBaseUrl("1.2.3", "https://mirror.example/t3/")).toBe(
      "https://mirror.example/t3/v1.2.3",
    );
  });

  it("pages through the fork's release index at the largest page GitHub allows", () => {
    expect(cliReleaseIndexPageUrl(1)).toBe(
      "https://api.github.com/repos/RSI-Software/t3code-rsi/releases?per_page=100&page=1",
    );
    expect(cliReleaseIndexPageUrl(3)).toContain("page=3");
  });

  it("reads rsi and hyprws nightlies as nightly and their stables as stable", () => {
    expect(cliReleaseChannelOf("0.1.14-rsi-nightly.20261205.1600")).toBe("nightly");
    expect(cliReleaseChannelOf("0.0.43-hyprws-nightly.20260923.693")).toBe("nightly");
    expect(cliReleaseChannelOf("0.1.14-rsi.1")).toBe("stable");
    expect(cliReleaseChannelOf("0.0.43-hyprws.3")).toBe("stable");
    // Only the exact nightly tag shape is a nightly.
    expect(cliReleaseChannelOf("0.0.43-hyprws-nightly.1")).toBe("stable");
  });

  it("keeps a stable install on rsi stables with both nightly labels present", () => {
    const releases = [
      { tag_name: "v0.1.15-rsi-nightly.20261208.1" },
      { tag_name: "v0.1.14-hyprws-nightly.20261205.1600" },
      { tag_name: "v0.1.14-rsi.1" },
      { tag_name: "v0.1.13-hyprws.2" },
    ];
    expect(newestCliReleaseVersion(releases, "nightly")).toBe("0.1.15-rsi-nightly.20261208.1");
    expect(newestCliReleaseVersion(releases, "stable")).toBe("0.1.14-rsi.1");
  });
});
