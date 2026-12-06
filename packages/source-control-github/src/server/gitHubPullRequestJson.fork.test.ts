import { rollupCheckStatuses } from "@t3tools/source-control-core/server/pullRequestChecks";
import { describe, expect, it } from "vite-plus/test";

import { forkSupersedes } from "../../../../scripts/lib/fork-supersedes.ts";
import { toPullRequestChecksRead } from "./gitHubPullRequestJson.ts";

describe("pull request detail decoding (fork)", () => {
  forkSupersedes({
    upstream:
      "packages/source-control-github/src/server/gitHubPullRequestJson.test.ts > keeps a workflow waiting for approval out of the passing state",
    reason:
      "gated workflow runs never reach the rollup; an action_required check run is an app check finished with findings",
    commit: "4f48301488f",
  });
  it("reads an app check finished with findings as failed, not awaiting approval", () => {
    const check = (name: string, conclusion: "SUCCESS" | "ACTION_REQUIRED") => ({
      __typename: "CheckRun" as const,
      id: `CR_${name}`,
      name,
      status: "COMPLETED" as const,
      conclusion,
      startedAt: null,
      completedAt: null,
      detailsUrl: null,
      checkSuite: { workflowRun: null },
    });
    const contexts = {
      nodes: [check("build", "SUCCESS"), check("rsi:aftercare", "ACTION_REQUIRED")],
      pageInfo: { hasNextPage: false, endCursor: null },
    };
    const result = toPullRequestChecksRead({
      repository: {
        pullRequest: {
          state: "OPEN",
          baseRef: null,
          baseRefName: "main",
          headRefName: "feature",
          headRefOid: "abc123",
          headRepositoryOwner: null,
          isCrossRepository: false,
          commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS", contexts } } }] },
        },
      },
    });
    const checks = result?.checks ?? [];

    expect(checks.find((check) => check.name === "rsi:aftercare")?.status).toBe("failure");
    expect(rollupCheckStatuses(checks.map((check) => check.status))).toBe("failing");
  });
});
