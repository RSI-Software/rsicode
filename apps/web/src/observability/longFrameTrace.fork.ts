import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";

import * as ClientTracer from "./clientTracer";

// A stall this long reads as a freeze; Chromium reports every frame over 50 ms.
const STALL_THRESHOLD_MS = 1_000;
// A freeze can be many shorter frames back to back, so frames this close form one stall.
const JOIN_GAP_MS = 100;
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
  readonly scripts: ReadonlyArray<ScriptTiming>;
}

interface ScriptTotal {
  readonly first: ScriptTiming;
  durationMs: number;
  forcedLayoutMs: number;
  pauseMs: number;
  count: number;
}

export interface Stall {
  readonly startMs: number;
  endMs: number;
  frames: number;
  blockingMs: number;
  readonly scripts: Map<string, ScriptTotal>;
}

interface StallSpan {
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

/** Removes credentials, query, and fragment from URL text, a blob's inner URL included. */
const stripUrl = (text: string): string => {
  const url = URL.parse(text);
  // A malformed URL can still carry credentials, so it is dropped.
  if (url === null) return /^[a-z][a-z\d+.-]*:/i.test(text) ? "" : text;
  if (url.protocol === "blob:") return `blob:${stripUrl(url.pathname)}`;
  // Invokers such as "TimerHandler:setTimeout" parse too; with nothing to remove they stay as written.
  if (url.username === "" && url.password === "" && url.search === "" && url.hash === "") {
    return text;
  }
  url.username = "";
  url.password = "";
  url.search = "";
  url.hash = "";
  return url.href;
};
const safeText = (text: string) => cap(stripUrl(text));

/** Adds a frame to the open stall, or closes it and opens a new one after a gap. */
export function addFrame(
  open: Stall | undefined,
  frame: LongAnimationFrameTiming,
): { readonly open: Stall; readonly closed: Stall | undefined } {
  const joins = open !== undefined && frame.startTime - open.endMs <= JOIN_GAP_MS;
  const stall: Stall = joins
    ? open
    : { startMs: frame.startTime, endMs: 0, frames: 0, blockingMs: 0, scripts: new Map() };
  stall.endMs = Math.max(stall.endMs, frame.startTime + frame.duration);
  stall.frames += 1;
  stall.blockingMs += frame.blockingDuration;
  for (const script of frame.scripts) {
    const key = `${script.sourceURL}\0${script.sourceCharPosition}\0${script.sourceFunctionName}\0${script.invoker}`;
    const total = stall.scripts.get(key);
    if (total === undefined) {
      stall.scripts.set(key, {
        first: script,
        durationMs: script.duration,
        forcedLayoutMs: script.forcedStyleAndLayoutDuration,
        pauseMs: script.pauseDuration,
        count: 1,
      });
    } else {
      total.durationMs += script.duration;
      total.forcedLayoutMs += script.forcedStyleAndLayoutDuration;
      total.pauseMs += script.pauseDuration;
      total.count += 1;
    }
  }
  return { open: stall, closed: joins ? undefined : open };
}

export function toStallSpan(stall: Stall): StallSpan | undefined {
  if (stall.endMs - stall.startMs < STALL_THRESHOLD_MS) return undefined;
  const scripts = [...stall.scripts.values()]
    .toSorted((a, b) => b.durationMs - a.durationMs)
    .slice(0, MAX_SCRIPTS);
  return {
    startMs: stall.startMs,
    endMs: stall.endMs,
    attributes: {
      "stall.duration_ms": Math.round(stall.endMs - stall.startMs),
      "stall.frame_count": stall.frames,
      "stall.blocking_ms": Math.round(stall.blockingMs),
      "stall.script_count": stall.scripts.size,
    },
    scripts: scripts.map((total) => ({
      startMs: total.first.startTime,
      attributes: {
        "script.duration_ms": Math.round(total.durationMs),
        "script.count": total.count,
        "script.invoker": safeText(total.first.invoker),
        "script.invoker_type": total.first.invokerType,
        "script.source_url": safeText(total.first.sourceURL),
        "script.function": cap(total.first.sourceFunctionName),
        "script.char_position": total.first.sourceCharPosition,
        "script.forced_layout_ms": Math.round(total.forcedLayoutMs),
        "script.pause_ms": Math.round(total.pauseMs),
      },
    })),
  };
}

const toEpochNanos = (ms: number) =>
  BigInt(Math.round((performance.timeOrigin + ms) * 1_000)) * 1_000n;

// Stalls before sign-in configures client tracing wait here; the next stall or flush sends them.
const MAX_WAITING_STALLS = 5;
const waiting: Array<StallSpan> = [];

/** With no stall, only sends the stalls that waited for client tracing. */
function exportStall(stall: Stall | undefined): void {
  const span = stall === undefined ? undefined : toStallSpan(stall);
  if (span !== undefined) waiting.push(span);
  if (waiting.length > MAX_WAITING_STALLS) waiting.shift();
  if (!ClientTracer.hasDelegate()) return;
  for (const next of waiting.splice(0)) sendStall(next);
}

function sendStall(span: StallSpan): void {
  const tracer = Effect.runSync(Effect.tracer.pipe(Effect.provide(ClientTracer.layer)));
  const traced = tracer.span({
    name: "ui.mainThreadStall",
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

// Chromium calls back only after a frame over 50 ms; an idle page runs nothing here. A stall
// ends after two on-time idle periods past the gap, on a later frame past it, or on page hide.
if (
  typeof PerformanceObserver !== "undefined" &&
  PerformanceObserver.supportedEntryTypes.includes("long-animation-frame")
) {
  let open: Stall | undefined;
  let idleCallback: number | undefined;
  const add = (entries: PerformanceEntryList) => {
    for (const entry of entries) {
      const next = addFrame(open, entry as unknown as LongAnimationFrameTiming);
      open = next.open;
      if (next.closed !== undefined) exportStall(next.closed);
    }
  };
  const flush = () => {
    add(observer.takeRecords());
    if (idleCallback !== undefined) cancelIdleCallback(idleCallback);
    idleCallback = undefined;
    exportStall(open);
    open = undefined;
  };
  // Unlike a timer, an idle period never falls inside a frame that is still running. A frame
  // that just ended can still report after one idle period, so only a second on-time one closes.
  const closeWhenIdle = (confirming = false) => {
    const requestedAt = performance.now();
    idleCallback = requestIdleCallback(() => {
      idleCallback = undefined;
      const now = performance.now();
      const quiet =
        now - requestedAt <= JOIN_GAP_MS && (open === undefined || now - open.endMs >= JOIN_GAP_MS);
      if (confirming && quiet) flush();
      else closeWhenIdle(quiet);
    });
  };
  const observer = new PerformanceObserver((list) => {
    add(list.getEntries());
    if (idleCallback === undefined) closeWhenIdle();
  });
  const flushWhenHidden = () => {
    if (document.visibilityState === "hidden") flush();
  };
  observer.observe({ type: "long-animation-frame", buffered: true });
  document.addEventListener("visibilitychange", flushWhenHidden);
  addEventListener("pagehide", flush);
  import.meta.hot?.dispose(() => {
    observer.disconnect();
    document.removeEventListener("visibilitychange", flushWhenHidden);
    removeEventListener("pagehide", flush);
    flush();
  });
}
