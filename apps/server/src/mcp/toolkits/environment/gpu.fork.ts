import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as ProcessRunner from "../../../processRunner.ts";

export const gpuDependenciesFork = [ChildProcessSpawner.ChildProcessSpawner] as const;

const Gpu = Schema.Struct({
  model: Schema.String,
  utilizationPercent: Schema.NullOr(Schema.Number),
  vramUsedMiB: Schema.NullOr(Schema.Number),
  vramTotalMiB: Schema.NullOr(Schema.Number),
});

export const gpusFork = Schema.optionalKey(Schema.Array(Gpu));

function metric(value: string, max = Number.MAX_SAFE_INTEGER) {
  return /^\d+$/.test(value) && Number(value) <= max ? Number(value) : null;
}

export function parseNvidiaGpus(stdout: string) {
  const gpus: Array<typeof Gpu.Type> = [];
  for (const line of stdout.split("\n")) {
    const [model, load, used, total, extra] = line.split(",").map((field) => field.trim());
    if (!model || !load || !used || !total || extra !== undefined) continue;
    const utilizationPercent = metric(load, 100);
    const vramUsedMiB = metric(used);
    const vramTotalMiB = metric(total);
    if (utilizationPercent === null && vramUsedMiB === null && vramTotalMiB === null) continue;
    gpus.push({ model, utilizationPercent, vramUsedMiB, vramTotalMiB });
  }
  return gpus.length ? { gpus } : {};
}

export const readGpusFork = Effect.fn("EnvironmentToolkit.readGpus")(function* () {
  const runner = yield* ProcessRunner.make();
  return yield* runner
    .run({
      command: "nvidia-smi",
      args: [
        "--query-gpu=name,utilization.gpu,memory.used,memory.total",
        "--format=csv,noheader,nounits",
      ],
      timeout: "1 second",
      maxOutputBytes: 4096,
    })
    .pipe(
      Effect.map(({ code, stdout }) => (code === 0 ? parseNvidiaGpus(stdout) : {})),
      Effect.orElseSucceed(() => ({})),
    );
});
