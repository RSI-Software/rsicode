import { readFileSync, appendFileSync } from "node:fs";
import type { Turn } from "./scenarios.ts";
type Frame = {
  key: string;
  calls: { name: string; args: Record<string, unknown> }[];
  answer: string;
};
export function recorder(file?: string, replay?: string) {
  const frames: Frame[] = replay
    ? readFileSync(replay, "utf8")
        .trim()
        .split("\n")
        .map((s) => JSON.parse(s))
    : [];
  return async (t: Turn, execute: () => Promise<string>) => {
    if (!file && !replay) return execute();
    if (t.wake) return execute();
    const key = JSON.stringify([
      t.driver,
      t.lane,
      t.sender ?? (t.wake ? "completion" : "request"),
      t.text,
    ]);
    if (replay) {
      const index = frames.findIndex((row) => row.key === key);
      if (index < 0) throw Error("Unexpected provider turn " + key);
      const frame = frames.splice(index, 1)[0]!;
      for (const step of frame.calls) await t.call(step.name, step.args);
      return frame.answer;
    }
    const calls: Frame["calls"] = [];
    const call = t.call;
    t.call = async (name, args) => {
      const value = await call(name, args);
      calls.push({ name, args });
      return value;
    };
    const answer = await execute();
    appendFileSync(file!, JSON.stringify({ key, calls, answer }) + "\n", { mode: 0o600 });
    return answer;
  };
}
