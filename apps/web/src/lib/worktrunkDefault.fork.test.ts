import { describe, expect, it } from "vite-plus/test";

import { storedModeFork, withWorktrunkDefault } from "./worktrunkDefault.fork";

describe("withWorktrunkDefault", () => {
  it("defaults a wt.toml repo to worktrunk unless t3.json names a mode", () => {
    const unset = { defaultThreadEnvMode: null };
    const defaulted = withWorktrunkDefault(null, true);
    expect(defaulted).toEqual({ defaultThreadEnvMode: "worktree" });
    expect(storedModeFork(defaulted, unset)).toBe("worktrunk");
    expect(storedModeFork(defaulted, { defaultThreadEnvMode: "local" })).toBe("worktrunk");
    const named = withWorktrunkDefault({ defaultThreadEnvMode: "worktree" }, true);
    expect(storedModeFork(named, unset)).toBe("worktree");
    expect(storedModeFork(withWorktrunkDefault(null, false), unset)).toBeNull();
  });
});
