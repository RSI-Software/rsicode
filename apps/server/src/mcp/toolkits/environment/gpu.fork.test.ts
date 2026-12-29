import { expect, it } from "vite-plus/test";
import { parseNvidiaGpus } from "./gpu.fork.ts";

it("keeps each card's load and MiB together without treating unavailable counters as idle", () => {
  expect(
    parseNvidiaGpus("NVIDIA A100, 93, 12100, 40960\r\nwarning\r\nNVIDIA T4, [N/A], 0, 15360\r\n"),
  ).toEqual({
    gpus: [
      { model: "NVIDIA A100", utilizationPercent: 93, vramUsedMiB: 12100, vramTotalMiB: 40960 },
      { model: "NVIDIA T4", utilizationPercent: null, vramUsedMiB: 0, vramTotalMiB: 15360 },
    ],
  });
  expect(parseNvidiaGpus("No devices were found\n")).toEqual({});
});
