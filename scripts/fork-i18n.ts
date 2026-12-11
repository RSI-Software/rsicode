#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- A one-shot catalog tool; synchronous Node APIs keep it small.
// The fork's web copy keeps its GT keys in `apps/web/src/i18n/fork-translations`, so upstream's
// catalogs stay byte-for-byte upstream and a sync never conflicts in them. This runs `gt generate`
// over upstream plus fork catalogs in a scratch directory; the fork catalogs must equal its output
// minus every upstream key. Upstream keys fork source no longer renders are left in place.
// `vp run fork:i18n` checks; `--write` regenerates the fork catalogs.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

type Catalog = Record<string, unknown>;

const readCatalog = (file: string): Catalog =>
  NodeFS.existsSync(file) ? JSON.parse(NodeFS.readFileSync(file, "utf8")) : {};

const webPaths = (root: string) => {
  const app = NodePath.join(root, "apps/web");
  const config = JSON.parse(NodeFS.readFileSync(NodePath.join(app, "gt.config.json"), "utf8"));
  return {
    app,
    config,
    locales: [config.defaultLocale as string, ...(config.locales as ReadonlyArray<string>)],
    upstream: (locale: string) => NodePath.join(app, "src/i18n/translations", `${locale}.json`),
    fork: (locale: string) => NodePath.join(app, "src/i18n/fork-translations", `${locale}.json`),
  };
};

/** Each locale's fork catalog as `gt generate` would leave it. */
const expectedForkCatalogs = (root: string): Map<string, Catalog> => {
  const web = webPaths(root);
  const scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fork-i18n-"));
  try {
    for (const locale of web.locales) {
      const merged = { ...readCatalog(web.upstream(locale)), ...readCatalog(web.fork(locale)) };
      NodeFS.writeFileSync(NodePath.join(scratch, `${locale}.json`), JSON.stringify(merged));
    }
    const config = NodePath.join(scratch, "gt.config.json");
    const output = NodePath.join(scratch, "[locale].json");
    NodeFS.writeFileSync(config, JSON.stringify({ ...web.config, files: { gt: { output } } }));
    const gt = NodeChildProcess.spawnSync(
      process.execPath,
      ["node_modules/gt/bin/main.js", "generate", "--config", config],
      { cwd: web.app, encoding: "utf8" },
    );
    if (gt.status !== 0) throw new Error(`gt generate failed\n${gt.stdout}${gt.stderr}`);
    return new Map(
      web.locales.map((locale) => {
        const upstream = readCatalog(web.upstream(locale));
        const generated = readCatalog(NodePath.join(scratch, `${locale}.json`));
        return [
          locale,
          Object.fromEntries(Object.entries(generated).filter(([k]) => !(k in upstream))),
        ];
      }),
    );
  } finally {
    NodeFS.rmSync(scratch, { recursive: true, force: true });
  }
};

/** Exits non-zero, naming the stale web fork catalogs, unless every one matches the source. */
export const checkForkWebCatalogs = (root: string): void => {
  const web = webPaths(root);
  const stale = [...expectedForkCatalogs(root)]
    .filter(
      ([locale, expected]) => !NodeUtil.isDeepStrictEqual(readCatalog(web.fork(locale)), expected),
    )
    .map(([locale]) => NodePath.relative(root, web.fork(locale)));
  if (stale.length === 0) return;
  console.error(
    `apps/web: fork catalogs are out of date: ${stale.join(", ")}\n` +
      "Run `vp run fork:i18n --write`, then translate any new keys in every fork catalog.",
  );
  process.exit(1);
};

const writeForkWebCatalogs = (root: string): void => {
  const web = webPaths(root);
  const files = [...expectedForkCatalogs(root)].map(([locale, catalog]) => {
    NodeFS.mkdirSync(NodePath.dirname(web.fork(locale)), { recursive: true });
    NodeFS.writeFileSync(web.fork(locale), `${JSON.stringify(catalog, null, 2)}\n`);
    return web.fork(locale);
  });
  NodeChildProcess.spawnSync("vp", ["fmt", ...files], { cwd: root, stdio: "inherit" });
};

if (import.meta.main) {
  const root = NodePath.resolve(import.meta.dirname, "..");
  if (process.argv.includes("--write")) writeForkWebCatalogs(root);
  else checkForkWebCatalogs(root);
}
