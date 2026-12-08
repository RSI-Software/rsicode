import { describe, expect, it } from "vite-plus/test";

import { resolveFleetTargetVersion } from "./updateEverything.logic";

describe("resolveFleetTargetVersion on a fork app", () => {
  it("keeps the fork release: the npm registry only carries upstream ones", () => {
    expect(resolveFleetTargetVersion("0.1.15-rsi.1", "0.1.15")).toBe("0.1.15-rsi.1");
  });
});
