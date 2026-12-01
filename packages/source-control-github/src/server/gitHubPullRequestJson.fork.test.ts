import { describe, expect, it } from "vite-plus/test";

import { forkSupersedes } from "../../../../scripts/lib/fork-supersedes.ts";
import { pullRequestChecksFromContexts } from "./gitHubPullRequestJson.ts";

describe("pull request detail decoding (fork)", () => {
  forkSupersedes({
    upstream:
      "packages/source-control-github/src/server/gitHubPullRequestJson.test.ts > keeps a workflow waiting for approval out of the passing state",
    reason:
      "gated workflow runs never reach the rollup; an action_required check run is an app check finished with findings",
    commit: "4f48301488f",
  });
  it("reads an app check finished with findings as failed, not awaiting approval", () => {
    const { checks, checksState } = pullRequestChecksFromContexts([
      { name: "build", status: "COMPLETED", conclusion: "SUCCESS" },
      { name: "rsi:aftercare", status: "COMPLETED", conclusion: "ACTION_REQUIRED" },
    ]);

    expect(checks.map((check) => [check.name, check.status])).toEqual([
      ["rsi:aftercare", "failure"],
      ["build", "success"],
    ]);
    expect(checksState).toBe("failing");
  });
});
