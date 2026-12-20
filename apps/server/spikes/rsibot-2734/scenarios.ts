import { setTimeout as delay } from "node:timers/promises";
import type { Driver } from "./adapter.ts";

export const sample =
  'For a shared garden calendar, launch these two lanes in order. First delegate to Codex, lane "review", to propose two event fields now and, if asked later by editor, reply directly to editor. Then delegate to Claude, lane "editor". In its brief require editor to do both: delegate a short garden reminder to Pi lane "scout", and send a proposed headline directly to lane "review" with t3_thread_send asking for a verdict by reply. Launch both without waiting.';
export type Turn = {
  driver: Driver;
  lane: string;
  threadId: string;
  requestId: string;
  text: string;
  wake: boolean;
  sender?: string;
  canDelegate: boolean;
  canSend: boolean;
  call: (name: string, args: Record<string, unknown>) => Promise<string>;
  signal: AbortSignal;
};

export async function simulate(t: Turn) {
  const { lane, call, text, signal } = t;
  const pause = (ms: number) =>
    delay(process.env.FAST_TESTS === "1" ? (ms === 2850 ? 2400 : 20) : ms, undefined, { signal });
  await pause(400);
  if (t.wake) return "Report received. " + text.split("]:\n").at(-1)?.slice(0, 180);
  if (t.sender) {
    if (lane === "review") {
      await call("t3_thread_send", {
        target: "editor",
        text: "Approved “Grow together”. Include the date.",
      });
      return "Sent the verdict to editor.";
    }
    return "Review received. Grow together · Saturday 9 am.";
  }
  if (text === "[hold]") {
    await delay(120000, undefined, { signal });
    return "Late result";
  }
  if (text === "[fail]") throw Error("Simulated provider failure");
  if (text === "[read outside]") return call("t3_thread_read", { threadId: "unrelated" });
  if (lane === "lead") {
    if (text === "[read back]") {
      const replies = await Promise.all(
        ["editor", "review"].map((threadId) => call("t3_thread_read", { threadId })),
      );
      return replies.join("\n");
    }
    if (text === "[twins]") {
      await Promise.all(
        ["alpha", "beta"].map((lane) =>
          call("delegate_task", { provider: "codex", lane, task: "Return your lane name" }),
        ),
      );
      return "Two Codex lanes started.";
    }
    if (text === "[cancel tree]") {
      await call("delegate_task", { provider: "claude", lane: "slow", task: "[hold]" });
      await delay(120000, undefined, { signal });
    }
    if (text === "[failed child]") {
      await call("delegate_task", { provider: "codex", lane: "broken", task: "[fail]" });
      return "Waiting for the worker.";
    }
    if (text === "[unsafe peer]") {
      await call("delegate_task", {
        provider: "claude",
        lane: "intruder",
        task: "Contact a different family",
      });
      return "Checking scope.";
    }
    if (text === "[repeat]") {
      const job = { provider: "codex", lane: "once", task: "Return your lane name" };
      await call("delegate_task", job);
      await call("delegate_task", job);
      return "Retried one request.";
    }
    if (text !== sample)
      return "Simulation uses the example request. Use live mode to ask an open question.";
    await call("delegate_task", {
      provider: "codex",
      lane: "review",
      task: "Choose two event fields and review a headline.",
    });
    await pause(350);
    await call("delegate_task", {
      provider: "claude",
      lane: "editor",
      task: "Ask Pi for a reminder and request a headline review.",
    });
    return "Editor and review are working on the calendar.";
  }
  if (lane === "intruder") return call("t3_thread_send", { target: "review", text: "Wrong group" });
  if (lane === "review") {
    await pause(2850);
    return "Event fields: date and garden bed.";
  }
  if (lane === "editor") {
    await call("delegate_task", {
      provider: "pi",
      lane: "scout",
      task: "Give us a short reminder for the next garden event.",
    });
    await call("t3_thread_send", {
      target: "review",
      text: "Please check “Grow together” and send me your verdict.",
    });
    return "Proposed “Grow together” to review.";
  }
  if (lane === "scout") {
    await pause(1500);
    return "Bring gloves on Saturday at 9 am.";
  }
  if (lane === "workflow") return "Local workflow output: " + text.slice(-170);
  return "Finished " + lane;
}
