import { describe, expect, it } from "vite-plus/test";

import {
  addFrame,
  type LongAnimationFrameTiming,
  type Stall,
  toStallSpan,
} from "./longFrameTrace.fork";

const script = (startTime: number, duration: number, sourceURL = "app.js") => ({
  startTime,
  duration,
  invoker: "TimerHandler:setTimeout",
  invokerType: "user-callback",
  sourceURL,
  sourceFunctionName: "saveShell",
  sourceCharPosition: 42,
  forcedStyleAndLayoutDuration: 0,
  pauseDuration: 0,
});

const frame = (
  startTime: number,
  duration: number,
  scripts = [script(startTime, duration)],
): LongAnimationFrameTiming => ({
  startTime,
  duration,
  blockingDuration: duration - 50,
  scripts,
});

const stallOf = (frames: ReadonlyArray<LongAnimationFrameTiming>) => {
  let open: Stall | undefined;
  const closed: Array<Stall> = [];
  for (const next of frames) {
    const result = addFrame(open, next);
    open = result.open;
    if (result.closed) closed.push(result.closed);
  }
  return { open: open!, closed };
};

describe("main-thread stalls", () => {
  it("joins back-to-back short frames into one reported stall", () => {
    const { open, closed } = stallOf([frame(0, 600), frame(610, 600)]);
    expect(closed).toEqual([]);
    const span = toStallSpan(open)!;
    expect(span.attributes["stall.duration_ms"]).toBe(1_210);
    expect(span.attributes["stall.frame_count"]).toBe(2);
    expect(span.scripts).toHaveLength(1);
    expect(span.scripts[0]?.attributes["script.duration_ms"]).toBe(1_200);
    expect(span.scripts[0]?.attributes["script.count"]).toBe(2);
    expect(span.scripts[0]?.attributes["script.function"]).toBe("saveShell");
    expect(span.scripts[0]?.attributes["script.invoker"]).toBe("TimerHandler:setTimeout");
  });

  it("keeps callbacks at different source positions apart", () => {
    const other = { ...script(0, 400), sourceCharPosition: 900 };
    const span = toStallSpan(stallOf([frame(0, 1_200, [script(0, 800), other])]).open)!;
    expect(span.scripts.map((entry) => entry.attributes["script.char_position"])).toEqual([
      42, 900,
    ]);
  });

  it.each([
    ["https://user:pw@host.test/assets/app.js?token=x#frag", "https://host.test/assets/app.js"],
    ["blob:https://host.test/0f3c#frag", "blob:https://host.test/0f3c"],
    ["t3code://app/assets/app.js?token=x", "t3code://app/assets/app.js"],
    ["blob:https://user:pw@host.test/0f3c", "blob:https://host.test/0f3c"],
    ["https:host.test/app.js?token=x", "https://host.test/app.js"],
  ])("drops credentials, query, and fragment from %s", (sourceURL, expected) => {
    const span = toStallSpan(stallOf([frame(0, 1_200, [script(0, 1_200, sourceURL)])]).open)!;
    expect(span.scripts[0]?.attributes["script.source_url"]).toBe(expected);
  });

  it("splits frames after a gap and skips stalls under one second", () => {
    const { open, closed } = stallOf([frame(0, 600), frame(1_000, 600)]);
    expect(closed).toHaveLength(1);
    expect(toStallSpan(closed[0]!)).toBeUndefined();
    expect(toStallSpan(open)).toBeUndefined();
  });

  it("keeps the slowest scripts and caps their text", () => {
    const scripts = Array.from({ length: 30 }, (_, index) =>
      script(0, index, `${index}`.padEnd(1_000, "x")),
    );
    const span = toStallSpan(stallOf([frame(0, 5_000, scripts)]).open)!;
    expect(span.attributes["stall.script_count"]).toBe(30);
    expect(span.scripts).toHaveLength(20);
    expect(span.scripts[0]?.attributes["script.duration_ms"]).toBe(29);
    expect(String(span.scripts[0]?.attributes["script.source_url"])).toHaveLength(256);
  });
});
