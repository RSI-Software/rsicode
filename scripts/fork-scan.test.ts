import { assert, it } from "@effect/vitest";

import { SystemGit } from "./lib/fork-git-reader.ts";
import {
  buildScanResult,
  findForkOwnedTypecheckGaps,
  LEDGER_PATH,
  matchesScanPattern,
  MIRROR_COPIES,
  readMirrorDrift,
  parseArgs,
  parseRebaseScans,
  renderScanReport,
  scanFailures,
  scanFailureSummary,
  UsageError,
  type ScanInput,
} from "./fork-scan.ts";

// Shaped like docs/fork/internals/fork-delta.md: domain sections with a rebase scan,
// plus the prose sections that must not be read as domains.
const ledger = `# Fork delta

\`\`\`bash
vp run fork:scan
\`\`\`

## Retired

| Fork commit | Domain | Upstream replacement |
| --- | --- | --- |
| \`apps/web/src/retired.ts\` | github-issues | gone |

## github-issues

### Shape

The core is \`apps/web/src/notScanned.ts\`.

### Rebase scan

| Path | Why it matters |
| --- | --- |
| \`apps/desktop/src/window/DesktopWindow.ts\` | The window service the fork makes plural. |
| \`apps/desktop/src/ipc/**\` | The bridge surface. |
| \`apps/web/src/routes/project.*\` | Fork-only route subtree. |
| \`package.json\` scripts block | The aliases sit between upstream ones. |

## upstream-fixes

### Rebase scan

| Path | Why it matters |
| --- | --- |
| \`**\` (each commit's own diff) | Upstream probably fixed it differently. |

## Adding a domain

Answer three questions.
`;

const commit = (short: string, domain: string | undefined) => ({
  sha: short.padEnd(40, "0"),
  short,
  subject: `feat: ${short}`,
  ...(domain === undefined ? {} : { domain, tier: "core" }),
});

const scanInput = (overrides: Partial<ScanInput> = {}): ScanInput => ({
  base: "base",
  head: "HEAD",
  target: "upstream/main",
  commits: [commit("aaaaaaa", "github-issues")],
  filesBySha: new Map([["aaaaaaa".padEnd(40, "0"), ["apps/web/src/components/Sidebar.logic.ts"]]]),
  scans: parseRebaseScans(ledger),
  forkChanged: new Set(["apps/web/src/components/Sidebar.logic.ts"]),
  upstreamChanged: new Set(["apps/web/src/components/Sidebar.logic.ts"]),
  ...overrides,
});

it("reads one pattern per code span from every domain's rebase scan", () => {
  const scans = parseRebaseScans(ledger);
  assert.deepStrictEqual([...scans.keys()], ["github-issues", "upstream-fixes"]);
  assert.deepStrictEqual(scans.get("github-issues"), [
    "apps/desktop/src/window/DesktopWindow.ts",
    "apps/desktop/src/ipc/**",
    "apps/web/src/routes/project.*",
    "package.json",
  ]);
  assert.deepStrictEqual(scans.get("upstream-fixes"), ["**"]);
});

it("reads the rebase scans from the ledger (RSI-Software/rsicode#1339)", () => {
  const git = new SystemGit(import.meta.dirname);
  const markdown = git.run(["show", `HEAD:${LEDGER_PATH}`]);
  const scans = parseRebaseScans(markdown);
  assert.isTrue(
    (scans.get("fork-meta") ?? []).some((pattern) =>
      matchesScanPattern(pattern, "apps/desktop/src/window/DesktopWindow.ts"),
    ),
    "a desktop window path must match the fork-meta scan",
  );
});

it("matches a segment with * and a subtree with **", () => {
  assert.isTrue(
    matchesScanPattern("apps/web/src/routes/project.*", "apps/web/src/routes/project.tsx"),
  );
  assert.isFalse(
    matchesScanPattern("apps/web/src/routes/project.*", "apps/web/src/routes/project/index.tsx"),
  );
  assert.isTrue(matchesScanPattern("apps/desktop/src/ipc/**", "apps/desktop/src/ipc/methods/a.ts"));
  assert.isFalse(matchesScanPattern("apps/desktop/src/ipc/**", "apps/desktop/src/preview/a.ts"));
  assert.isTrue(matchesScanPattern("**", "anything/at/all.ts"));
  assert.isFalse(matchesScanPattern("package.json", "apps/web/package.json"));
});

it("fails a file both the fork and upstream changed that the scan omits", () => {
  const result = buildScanResult(scanInput());
  assert.deepStrictEqual(result.domains, [
    {
      domain: "github-issues",
      commitCount: 1,
      sharedCount: 1,
      gaps: ["apps/web/src/components/Sidebar.logic.ts"],
    },
  ]);
  assert.deepStrictEqual(scanFailures(result), [
    "github-issues: rebase scan omits apps/web/src/components/Sidebar.logic.ts",
  ]);
  assert.include(renderScanReport(result), "MISSING  github-issues");
});

it("ignores a file only the fork changed and a file only upstream changed", () => {
  const forkOnly = buildScanResult(scanInput({ upstreamChanged: new Set() }));
  assert.deepStrictEqual(scanFailures(forkOnly), []);
  assert.strictEqual(forkOnly.overlaps.length, 0);

  // Reverted mid-stack: a commit touched it, the net fork diff does not carry it.
  const reverted = buildScanResult(scanInput({ forkChanged: new Set() }));
  assert.deepStrictEqual(scanFailures(reverted), []);
});

it("accepts a file a scan pattern covers", () => {
  const covered = buildScanResult(
    scanInput({
      filesBySha: new Map([
        ["aaaaaaa".padEnd(40, "0"), ["apps/desktop/src/ipc/methods/preview.ts"]],
      ]),
      forkChanged: new Set(["apps/desktop/src/ipc/methods/preview.ts"]),
      upstreamChanged: new Set(["apps/desktop/src/ipc/methods/preview.ts"]),
    }),
  );
  assert.deepStrictEqual(scanFailures(covered), []);
  assert.deepStrictEqual(covered.overlaps, [
    { path: "apps/desktop/src/ipc/methods/preview.ts", domain: "github-issues", covered: true },
  ]);
});

it("fails a domain that has commits but no rebase scan, and skips untagged commits", () => {
  const result = buildScanResult(
    scanInput({
      commits: [commit("aaaaaaa", "voice-input"), commit("bbbbbbb", undefined)],
      filesBySha: new Map([["aaaaaaa".padEnd(40, "0"), ["apps/server/src/terminal/Manager.ts"]]]),
      forkChanged: new Set(["apps/server/src/terminal/Manager.ts"]),
      upstreamChanged: new Set(["apps/server/src/terminal/Manager.ts"]),
    }),
  );
  assert.deepStrictEqual(scanFailures(result), [
    "voice-input: no domain section with a rebase scan in docs/fork/internals/fork-delta.md",
  ]);
  assert.deepStrictEqual(result.untaggedCommits, ["bbbbbbb"]);
});

it("attributes one shared file to every domain whose commits touch it", () => {
  const result = buildScanResult(
    scanInput({
      commits: [commit("aaaaaaa", "github-issues"), commit("bbbbbbb", "upstream-fixes")],
      filesBySha: new Map([
        ["aaaaaaa".padEnd(40, "0"), ["apps/server/src/provider/Layers/GrokAdapter.ts"]],
        ["bbbbbbb".padEnd(40, "0"), ["apps/server/src/provider/Layers/GrokAdapter.ts"]],
      ]),
      forkChanged: new Set(["apps/server/src/provider/Layers/GrokAdapter.ts"]),
      upstreamChanged: new Set(["apps/server/src/provider/Layers/GrokAdapter.ts"]),
    }),
  );
  assert.deepStrictEqual(
    result.overlaps.map((overlap) => `${overlap.domain}:${overlap.covered}`),
    ["github-issues:false", "upstream-fixes:true"],
  );
});

it("surfaces a rehearsed-head typecheck failure in a fork-owned file as a gap", () => {
  const calls: Array<string> = [];
  const gaps = findForkOwnedTypecheckGaps(
    "/repo",
    new Set([
      "apps/web/src/components/issues/IssueDetailPanel.test.tsx",
      "apps/server/src/fork-only.ts",
      "packages/contracts/src/fork-only.ts",
    ]),
    (_root, command) => {
      calls.push(command.packageName);
      if (command.workspace === "apps/web") {
        return {
          status: 2,
          stdout:
            "src/components/issues/IssueDetailPanel.test.tsx(20,7): error TS2741: Property 'files' is missing.\n" +
            "src/upstream-owned.ts(1,1): error TS2322: Type mismatch.\n",
          stderr: "",
        };
      }
      if (command.workspace === "packages/contracts") {
        return {
          status: 2,
          stdout: "src/fork-only.ts(3,9): error TS2551: Property does not exist.\n",
          stderr: "",
        };
      }
      return { status: 0, stdout: "", stderr: "" };
    },
  );

  assert.deepStrictEqual(calls, [
    "@t3tools/web",
    "t3",
    "@t3tools/desktop",
    "@t3tools/mobile",
    "@t3tools/contracts",
    "@t3tools/client-runtime",
    "@t3tools/shared",
  ]);
  assert.deepStrictEqual(gaps, [
    {
      workspace: "apps/web",
      path: "apps/web/src/components/issues/IssueDetailPanel.test.tsx",
    },
    { workspace: "packages/contracts", path: "packages/contracts/src/fork-only.ts" },
  ]);
  const result = { ...buildScanResult(scanInput()), typecheckGaps: gaps };
  assert.include(
    scanFailures(result),
    "typecheck: fork-owned file fails on rehearsed head: apps/web/src/components/issues/IssueDetailPanel.test.tsx",
  );
  assert.include(renderScanReport(result), "Fork-owned typecheck gaps:");
});

it("summarises each gap class with its own repair", () => {
  const clean = buildScanResult(scanInput({ upstreamChanged: new Set() }));
  assert.deepStrictEqual(scanFailureSummary(clean), []);

  const ledgerOnly = buildScanResult(scanInput());
  assert.deepStrictEqual(scanFailureSummary(ledgerOnly), [
    `failed: 1 rebase-scan gap(s): target upstream/main is a live ref (upstream moved past base base); deferred rebase-time debt for the next rebase, not a defect on this head; record each path in its domain's Rebase scan table in docs/fork/internals/fork-delta.md at rebase time`,
    `blocking gate pins the merge base instead: vp run fork:scan --head HEAD --target "$(git merge-base upstream/main HEAD)" --no-typecheck`,
  ]);

  const pinned = buildScanResult(scanInput({ target: "v0.0.35" }));
  assert.deepStrictEqual(scanFailureSummary(pinned), [
    "failed: 1 rebase-scan gap(s); add each path to its domain's Rebase scan table in docs/fork/internals/fork-delta.md",
  ]);

  const seam = [{ workspace: "apps/web", path: "apps/web/src/fork-only.ts" }];
  assert.deepStrictEqual(scanFailureSummary({ ...clean, typecheckGaps: seam }), [
    "failed: 1 typecheck gap(s); fix each in the fork commit that owns the file and rerun; never amend a replayed fork commit",
  ]);

  assert.lengthOf(scanFailureSummary({ ...ledgerOnly, typecheckGaps: seam }), 3);
});

it("defaults the target to upstream/main and the base to the merge base", () => {
  assert.deepStrictEqual(parseArgs([]), {
    base: null,
    head: "HEAD",
    target: "upstream/main",
    typecheck: true,
    since: null,
    replayOf: null,
    mirrorPins: false,
  });
  assert.deepStrictEqual(
    parseArgs([
      "--head",
      "origin/rsi",
      "--target",
      "v0.0.35",
      "--since",
      "origin/rsi",
      "--replay-of",
      "origin/rsi",
      "--no-typecheck",
      "--mirror-pins",
    ]),
    {
      base: null,
      head: "origin/rsi",
      target: "v0.0.35",
      typecheck: false,
      since: "origin/rsi",
      replayOf: "origin/rsi",
      mirrorPins: true,
    },
  );
  assert.throws(() => parseArgs(["--nope"]), UsageError);
  assert.throws(() => parseArgs(["--target", "a", "--target", "b"]), UsageError);
  assert.throws(() => parseArgs(["--target"]), UsageError);
  assert.throws(() => parseArgs(["--no-typecheck", "--no-typecheck"]), UsageError);
  assert.throws(() => parseArgs(["--since"]), UsageError);
});

it("fails a workflow copy whose upstream file moved past its pin, that has no pin, that is missing, or whose context is gone", () => {
  const [ci, release, budget] = MIRROR_COPIES;
  const source = ".macroscope/check-run-agents";
  const copyDir = ".rsi-agent/workflows";
  const recordDir = ".rsi/workflows";
  const pinned = (path: string, sha: string) => `name: copy\n# fork-mirror: ${path}@${sha}\n`;
  const current = "c".repeat(40);
  const stale = "5".repeat(40);
  const target = "7".repeat(40);
  const copies = new Map<string, string>([
    [ci, pinned(".github/workflows/ci.yml", current)],
    [
      release,
      `${pinned(".github/workflows/release.yml", current)}# fork-mirror: .github/workflows/release-desktop.yml@${stale}\n# fork-mirror: .github/workflows/ci.yml@main\n`,
    ],
    [budget, "name: copy\n# Mirror upstream agent-context-budget.yml on every rebase.\n"],
    [`${copyDir}/ui.md`, `${pinned(`${source}/ui.md`, current)}context: [docs/ui.md]\n`],
    [
      `${copyDir}/fork-only.md`,
      "---\nname: fork only\ncontext: [docs/gone.md, docs/kept.md]\n---\n",
    ],
    [
      `${recordDir}/record.yaml`,
      `${pinned(`${source}/record.md`, stale)}context: [docs/gone.md, docs/kept.md]\ninstructions: |\n  Read the docs.\n`,
    ],
  ]);
  const tree = (paths: ReadonlyArray<string>) =>
    paths.map((path) => `100644 blob ${"0".repeat(40)}\t${path}`).join("\n");
  const git = {
    run: (args: ReadonlyArray<string>) => {
      if (args[0] === "rev-parse") return `${target}\n`;
      if (args[0] === "ls-tree" && args[1] === "--name-only") return "docs/ui.md\ndocs/kept.md\n";
      if (args[0] === "ls-tree" && args[1] === "HEAD")
        return tree(
          [`${copyDir}/ui.md`, `${copyDir}/fork-only.md`, `${recordDir}/record.yaml`].filter(
            (path) => args.slice(3).some((dir) => path.startsWith(dir)),
          ),
        );
      if (args[0] === "ls-tree")
        return `${tree([`${source}/ui.md`, `${source}/tests.md`, `${source}/record.md`])}\n040000 tree ${"0".repeat(40)}\t${source}/github-actions`;
      if (args[0] === "show") return copies.get(String(args[1]).replace("HEAD:", "")) ?? "";
      if (args[0] === "log" && args[4] === `${source}/record.md`) return "d4e5f6a review less\n";
      if (args[0] === "log" && args[2] === `${stale}..${target}`)
        return "e6ca170 fix(release): publish prereleases after assets\n0a1b2c3 ci: bump action\n";
      if (args[0] === "log") return "";
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    },
  };
  const mirrors = readMirrorDrift(git, "HEAD", "v0.1.7");
  assert.deepStrictEqual(
    scanFailures(buildScanResult(scanInput({ upstreamChanged: new Set(), mirrors }))),
    [
      `mirror: ${release}: upstream .github/workflows/release-desktop.yml changed in 2 commit(s) since pin ${stale.slice(0, 12)}; adapt the copy or record no change, then pin ${target}\n  e6ca170 fix(release): publish prereleases after assets\n  0a1b2c3 ci: bump action`,
      `mirror: ${release}: malformed pin; write \`# fork-mirror: <upstream path>@<full sha>\``,
      `mirror: ${budget}: no \`# fork-mirror: <upstream path>@<full sha>\` header pin`,
      `mirror: ${recordDir}/record.yaml: upstream ${source}/record.md changed in 1 commit(s) since pin ${stale.slice(0, 12)}; adapt the copy or record no change, then pin ${target}\n  d4e5f6a review less`,
      `mirror: ${source}/tests.md: no pinned fork copy; convert it into ${copyDir} or ${recordDir} pinned \`# fork-mirror: ${source}/tests.md@${target}\``,
      `mirror: ${copyDir}/fork-only.md: context docs/gone.md is not in the tree; point it at the moved file or drop it`,
      `mirror: ${recordDir}/record.yaml: context docs/gone.md is not in the tree; point it at the moved file or drop it`,
    ],
  );
});
