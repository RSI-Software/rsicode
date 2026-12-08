import { describe, expect, it } from "vite-plus/test";

import { buildRuntimeInstructions } from "@t3tools/provider-core/server/runtimeInstructions";

describe("buildRuntimeInstructions (fork)", () => {
  it("keeps the fork's link pruning and artifact lines inside the pull request block", () => {
    const instructions = buildRuntimeInstructions({ harness: "Codex" });
    const pruning = instructions.indexOf("Past 10 linked PRs and issues");
    const artifacts = instructions.indexOf("call link_artifact once after creating it");
    expect(instructions.split("link_issue")).toHaveLength(2);
    expect(pruning).toBeGreaterThan(instructions.indexOf("call link_issue"));
    expect(artifacts).toBeGreaterThan(pruning);
    expect(artifacts).toBeLessThan(instructions.indexOf("</pull_request_linking>"));
  });
});
