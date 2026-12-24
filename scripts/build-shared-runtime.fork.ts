import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { build } from "esbuild";
import ts from "typescript-legacy";

const { fs, path } = await Effect.runPromise(
  Effect.gen(function* () {
    return { fs: yield* FileSystem.FileSystem, path: yield* Path.Path };
  }).pipe(Effect.provide(NodeServices.layer)),
);
const { resolve, join } = path;
const root = resolve(import.meta.dirname, "..");
const out = resolve(root, process.argv[2] ?? "apps/server/dist/shared-runtime");
const entries = {
  server: "apps/server/src/orchestration-v2/sharedRuntime.fork.ts",
  client: "packages/client-runtime/src/state/sharedRuntime.fork.ts",
};
await Effect.runPromise(fs.makeDirectory(out, { recursive: true }));
for (const [name, source] of Object.entries(entries)) {
  const fileName = resolve(root, source);
  const result = ts.transpileDeclaration(await Effect.runPromise(fs.readFileString(fileName)), {
    fileName,
    reportDiagnostics: true,
    compilerOptions: { isolatedDeclarations: true, target: ts.ScriptTarget.ESNext },
  });
  if (result.diagnostics?.length)
    throw new Error(
      ts.formatDiagnostics(result.diagnostics, {
        getCurrentDirectory: () => root,
        getCanonicalFileName: (f) => f,
        getNewLine: () => "\n",
      }),
    );
  if (/\bimport\b/.test(result.outputText))
    throw new Error("Shared declarations must be standalone");
  await Effect.runPromise(fs.writeFileString(join(out, name + ".d.ts"), result.outputText));
  const server = name === "server";
  const bundle = await build({
    entryPoints: [fileName],
    bundle: true,
    format: "esm",
    platform: server ? "node" : "browser",
    target: server ? "node26" : "es2023",
    outfile: join(out, name + ".js"),
    metafile: true,
    // Preserve the NodeServices child-process layer initializer across Effect re-exports.
    ignoreAnnotations: server,
    ...(server
      ? {
          banner: {
            js: "import {createRequire as _require} from 'node:module';const require=_require(import.meta.url);",
          },
        }
      : {}),
  });
  for (const input of Object.keys(bundle.metafile.inputs)) {
    if (/\/(?:testkit|spikes|replays)\//.test(input))
      throw new Error("Unexpected runtime input: " + input);
  }
}
const serverPackage = JSON.parse(
  await Effect.runPromise(fs.readFileString(resolve(root, "apps/server/package.json"))),
);
await Effect.runPromise(
  fs.writeFileString(
    join(out, "package.json"),
    JSON.stringify(
      {
        name: "@rsi/shared-runtime",
        version: "0.1.0",
        private: true,
        type: "module",
        engines: { node: ">=26" },
        exports: {
          "./server": { types: "./server.d.ts", import: "./server.js" },
          "./client": { types: "./client.d.ts", import: "./client.js" },
        },
        dependencies: { "@ff-labs/fff-node": serverPackage.dependencies["@ff-labs/fff-node"] },
      },
      null,
      2,
    ) + "\n",
  ),
);
