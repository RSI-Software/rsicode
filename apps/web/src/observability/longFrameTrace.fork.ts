import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";

import * as ClientTracer from "./clientTracer";

// A frame this long reads as a freeze; Chromium reports every frame over 50 ms.
const LONG_FRAME_THRESHOLD_MS = 1_000;
const MAX_SCRIPTS = 20;
const MAX_TEXT_LENGTH = 256;

// lib.dom has no long-animation-frame types yet.
interface ScriptTiming {
  readonly startTime: number;
  readonly duration: number;
  readonly invoker: string;
  readonly invokerType: string;
  readonly sourceURL: string;
  readonly sourceFunctionName: string;
  readonly sourceCharPosition: number;
  readonly forcedStyleAndLayoutDuration: number;
  readonly pauseDuration: number;
}

export interface LongAnimationFrameTiming {
  readonly startTime: number;
  readonly duration: number;
  readonly blockingDuration: number;
  readonly renderStart: number;
  readonly styleAndLayoutStart: number;
  readonly scripts: ReadonlyArray<ScriptTiming>;
}

export interface LongFrameSpan {
  readonly startMs: number;
  readonly endMs: number;
  readonly attributes: Record<string, unknown>;
  readonly scripts: ReadonlyArray<{
    readonly startMs: number;
    readonly attributes: Record<string, unknown>;
  }>;
}

const cap = (text: string) =>
  text.length > MAX_TEXT_LENGTH ? text.slice(0, MAX_TEXT_LENGTH) : text;
const round = (ms: number) => Math.round(ms);

export function toLongFrameSpan(frame: LongAnimationFrameTiming): LongFrameSpan | undefined {
  if (frame.duration < LONG_FRAME_THRESHOLD_MS) return undefined;
  const scripts = frame.scripts.toSorted((a, b) => b.duration - a.duration).slice(0, MAX_SCRIPTS);
  return {
    startMs: frame.startTime,
    endMs: frame.startTime + frame.duration,
    attributes: {
      "frame.duration_ms": round(frame.duration),
      "frame.blocking_duration_ms": round(frame.blockingDuration),
      "frame.render_ms":
        frame.renderStart > 0 ? round(frame.startTime + frame.duration - frame.renderStart) : 0,
      "frame.script_count": frame.scripts.length,
      "frame.scripts_ms": round(frame.scripts.reduce((sum, script) => sum + script.duration, 0)),
    },
    scripts: scripts.map((script) => ({
      startMs: script.startTime,
      attributes: {
        "script.duration_ms": round(script.duration),
        "script.invoker": cap(script.invoker),
        "script.invoker_type": script.invokerType,
        "script.source_url": cap(script.sourceURL),
        "script.function": cap(script.sourceFunctionName),
        "script.char_position": script.sourceCharPosition,
        "script.forced_layout_ms": round(script.forcedStyleAndLayoutDuration),
        "script.pause_ms": round(script.pauseDuration),
      },
    })),
  };
}

const toEpochNanos = (ms: number) =>
  BigInt(Math.round((performance.timeOrigin + ms) * 1_000)) * 1_000n;

function exportLongFrame(frame: LongAnimationFrameTiming): void {
  const span = toLongFrameSpan(frame);
  if (span === undefined) return;
  const tracer = Effect.runSync(Effect.tracer.pipe(Effect.provide(ClientTracer.layer)));
  const traced = tracer.span({
    name: "ui.longAnimationFrame",
    parent: Option.none(),
    annotations: Context.empty(),
    links: [],
    startTime: toEpochNanos(span.startMs),
    kind: "internal",
    root: true,
    sampled: true,
  });
  for (const [key, value] of Object.entries(span.attributes)) traced.attribute(key, value);
  for (const script of span.scripts)
    traced.event("script", toEpochNanos(script.startMs), script.attributes);
  traced.end(toEpochNanos(span.endMs), Exit.void);
}

// Chromium calls back only after a frame over 50 ms; an idle page runs nothing here.
if (
  typeof PerformanceObserver !== "undefined" &&
  PerformanceObserver.supportedEntryTypes.includes("long-animation-frame")
) {
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries())
      exportLongFrame(entry as unknown as LongAnimationFrameTiming);
  });
  observer.observe({ type: "long-animation-frame", buffered: true });
  import.meta.hot?.dispose(() => observer.disconnect());
}
