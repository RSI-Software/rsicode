import { describe, expect, it } from "vite-plus/test";

import { type LongAnimationFrameTiming, toLongFrameSpan } from "./longFrameTrace.fork";

const script = (duration: number, sourceURL = "app.js") => ({
  startTime: 10,
  duration,
  invoker: "TimerHandler:setTimeout",
  invokerType: "user-callback",
  sourceURL,
  sourceFunctionName: "saveShell",
  sourceCharPosition: 42,
  forcedStyleAndLayoutDuration: 0,
  pauseDuration: 0,
});

const frame = (duration: number, scripts = [script(duration)]): LongAnimationFrameTiming => ({
  startTime: 10,
  duration,
  blockingDuration: duration - 50,
  renderStart: 0,
  styleAndLayoutStart: 0,
  scripts,
});

describe("toLongFrameSpan", () => {
  it("skips frames under one second", () => {
    expect(toLongFrameSpan(frame(999))).toBeUndefined();
    expect(toLongFrameSpan(frame(1_000))?.attributes["frame.duration_ms"]).toBe(1_000);
  });

  it("keeps the slowest scripts and caps their text", () => {
    const scripts = Array.from({ length: 30 }, (_, index) => script(index, "x".repeat(1_000)));
    const span = toLongFrameSpan(frame(5_000, scripts))!;
    expect(span.attributes["frame.script_count"]).toBe(30);
    expect(span.scripts).toHaveLength(20);
    expect(span.scripts[0]?.attributes["script.duration_ms"]).toBe(29);
    expect(span.scripts[0]?.attributes["script.function"]).toBe("saveShell");
    expect(String(span.scripts[0]?.attributes["script.source_url"])).toHaveLength(256);
  });
});
