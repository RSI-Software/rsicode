// @effect-diagnostics nodeBuiltinImport:off - Fixture repositories use synchronous Node helpers.

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";

import {
  type FoldCommit,
  type FoldStack,
  foldMessage,
  forkPullRequests,
  memberFindings,
  foldTrailers,
  linkFindings,
  parsePlan,
  type ProveStep,
  readStack,
  resolvePlan,
  run,
  systemFoldGit,
} from "./fork-fold.ts";
import { squashedMembers } from "./fork-git-reader.ts";
import { runCommand } from "./lib/fork-command.ts";
import { parseForkTrailers } from "./lib/fork-trailers.ts";

const memberShas = (body: string) => squashedMembers(body).map(({ sha }) => sha);

const forkFoldScript = NodePath.join(import.meta.dirname, "fork-fold.ts");

const commit = (short: string, overrides: Partial<FoldCommit> = {}): FoldCommit => ({
  sha: short.padEnd(40, "0"),
  short,
  authorDate: "2026-01-01T00:00:00+00:00",
  subject: `feat: ${short}`,
  message: `feat: ${short}\n`,
  domain: "fork-meta",
  tier: "qol",
  files: [],
  ...overrides,
});

const stackOf = (...commits: ReadonlyArray<FoldCommit>): FoldStack => ({
  base: "upstream/main",
  head: "HEAD",
  commits,
});

it("parses members, a subject override, and skips blank and comment lines", () => {
  const plan = parsePlan("# fold the fixes\naaaa1111\tbbbb2222\tfix: one intent\n\ncccc3333\n");
  assert.deepStrictEqual(plan, [
    { line: 2, members: ["aaaa1111", "bbbb2222"], subject: "fix: one intent" },
    { line: 4, members: ["cccc3333"] },
  ]);
  assert.throws(() => parsePlan("aaaa1111\tHEAD~1\tsubject\n"), /plan line 1/);
});

it("parses fork PR link fields on a plan line beside its members and subject", () => {
  const link = "RSI-Software/t3code-hyprws#395";
  assert.deepStrictEqual(parsePlan(`aaaa1111\t${link}\tbbbb2222\t${link}\tfix: reworded\n`), [
    { line: 1, members: ["aaaa1111", "bbbb2222"], links: [link], subject: "fix: reworded" },
  ]);
  const stack = stackOf(commit("aaaa1111"));
  assert.deepStrictEqual(resolvePlan(parsePlan(`aaaa1111\t${link}\n`), stack)[0]?.links, [link]);
  assert.throws(() => parsePlan("aaaa1111\t#395\tsubject\n"), /plan line 1/);
});

it("refuses a plan that drops, repeats, or invents a commit", () => {
  const stack = stackOf(commit("aaaa1111"), commit("bbbb2222"), commit("cccc3333"));
  assert.throws(
    () => resolvePlan(parsePlan("aaaa1111\tbbbb2222\naaaa1111\ndddd4444\n"), stack),
    /aaaa1111 is listed twice[\s\S]*dddd4444 is not an ahead commit[\s\S]*cccc3333 feat: cccc3333: missing/,
  );
  const blocks = resolvePlan(parsePlan("aaaa\tcccc\nbbbb\n"), stack);
  assert.deepStrictEqual(
    blocks.map((block) => block.members.map((member) => member.short)),
    [["aaaa1111", "cccc3333"], ["bbbb2222"]],
  );
});

it("refuses a plan line whose members differ in Fork-Domain", () => {
  const stack = stackOf(
    commit("aaaa1111", { domain: "fold-a" }),
    commit("bbbb2222", { domain: "fold-b" }),
  );
  assert.throws(
    () => resolvePlan(parsePlan("aaaa\tbbbb\n"), stack),
    /line 1: fold mixes Fork-Domain: fold-a, fold-b/,
  );
});

it("a plan Fork-Domain field folds a mixed line and moves a lone commit", () => {
  const fix = commit("aaaa1111", {
    domain: "zmux-estate",
    tier: "bugfix",
    upstreamable: "no",
    message:
      "fix: a\n\nWhy.\n\nFork-Domain: zmux-estate\nFork-Tier: bugfix\nFork-Upstreamable: no\n",
  });
  const retire = commit("bbbb2222", { domain: "fork-meta", tier: "core" });
  const lone = commit("cccc3333", {
    domain: "upstream-fixes",
    tier: "bugfix",
    upstreamable: "no",
    message: "fix: c\n\nFork-Domain: upstream-fixes\nFork-Tier: bugfix\nFork-Upstreamable: no\n",
  });
  const blocks = resolvePlan(
    parsePlan("aaaa\tbbbb\tFork-Domain: fork-meta\ncccc\tFork-Domain: zmux-estate\tfix: c\n"),
    stackOf(fix, retire, lone),
  );
  const trailers = (block: (typeof blocks)[number] | undefined) =>
    parseForkTrailers(foldMessage(block!));
  assert.strictEqual(trailers(blocks[0]).domain, "fork-meta");
  assert.strictEqual(trailers(blocks[1]).domain, "zmux-estate");
  assert.deepStrictEqual(memberShas(foldMessage(blocks[1]!)), ["cccc3333"]);
  assert.throws(() => parsePlan("aaaa\tFork-Domain: fork meta\n"), /plan line 1/);
});

it("folds a sync's trailerless fixup into its owner's domain and trailers", () => {
  const owner = commit("aaaa1111", { domain: "fold-a", tier: "bugfix", upstreamable: "yes" });
  const {
    domain: _domain,
    tier: _tier,
    ...fixup
  } = commit("bbbb2222", {
    subject: "fixup! feat: aaaa1111",
  });
  const [block] = resolvePlan(parsePlan("aaaa\tbbbb\n"), stackOf(owner, fixup));
  assert.strictEqual(
    foldTrailers(block!.members),
    "Fork-Domain: fold-a\nFork-Tier: bugfix\nFork-Upstreamable: yes",
  );
});

it("merges trailers: first domain, strongest tier, upstreamable only when all are", () => {
  assert.strictEqual(
    foldTrailers([
      commit("a", { tier: "bugfix", upstreamable: "yes" }),
      commit("b", { tier: "core" }),
    ]),
    "Fork-Domain: fork-meta\nFork-Tier: core\nFork-Upstreamable: no",
  );
});

it("keeps one member verbatim and gives a fold the lead's prose, its members, and trailers", () => {
  const leadMessage = [
    "feat: aaaa1111",
    "",
    "Why the change exists.",
    "",
    "Squashes:",
    "",
    "- 0123456789 feat: an older fold member",
    "",
    "Fork-Domain: fork-meta",
    "Fork-Tier: bugfix",
    "Fork-Upstreamable: no",
    "Fork-Hook-Retired: fork-meta/gone",
    "Co-authored-by: donjor <donjor@example.com>",
    "",
  ].join("\n");
  const lead = commit("aaaa1111", { tier: "bugfix", upstreamable: "no", message: leadMessage });
  const tail = commit("bbbb2222", {
    message: [
      "feat: bbbb2222",
      "",
      "Fork-Domain: fork-meta",
      "Fork-Tier: qol",
      "fork-hook-retired: fork-meta/gone",
      "Co-authored-by: donjor <donjor@example.com>",
      "",
      // GitHub's squash layout: co-authors in their own closing paragraph.
      "Co-authored-by: peer <peer@example.com>",
      "",
    ].join("\n"),
  });
  assert.strictEqual(foldMessage({ members: [lead] }), leadMessage.trimEnd());
  assert.strictEqual(
    foldMessage({ members: [lead], subject: "fix: reworded" }).split("\n")[0],
    "fix: reworded",
  );

  const folded = foldMessage({ members: [lead, tail] });
  assert.strictEqual(
    folded,
    [
      "feat: aaaa1111",
      "",
      "Why the change exists.",
      "",
      "Squashes:",
      "",
      "- aaaa1111 feat: aaaa1111",
      "- bbbb2222 feat: bbbb2222",
      "",
      "Fork-Domain: fork-meta",
      "Fork-Tier: qol",
      "Fork-Upstreamable: no",
      // lostHooks counts each retirement; plain repeats fold to one.
      "Fork-Hook-Retired: fork-meta/gone",
      "Co-authored-by: donjor <donjor@example.com>",
      "fork-hook-retired: fork-meta/gone",
      "Co-authored-by: peer <peer@example.com>",
    ].join("\n"),
  );
  // fork:scan reads exactly this fold's members as replay counterparts.
  assert.deepStrictEqual(memberShas(folded), ["aaaa1111", "bbbb2222"]);
  assert.deepStrictEqual(parseForkTrailers(folded), {
    domain: "fork-meta",
    tier: "qol",
    upstreamable: "no",
  });
});

it("appends every member fork PR link, and squashedMembers still reads the sha prefix", () => {
  const first = commit("aaaa1111", {
    subject: "feat(web): first (#1355)",
    message: "feat(web): first (#1355)\n\nWhy it changed.\n",
  });
  const second = commit("bbbb2222", {
    subject: "fix(web): second",
    message: "fix(web): second\n\nhttps://github.com/RSI-Software/t3code-hyprws/pull/1361\n",
  });
  const folded = foldMessage({ members: [first, second] });
  assert.include(folded, "- aaaa1111 feat(web): first (#1355) (RSI-Software/t3code-hyprws#1355)");
  assert.include(folded, "- bbbb2222 fix(web): second (RSI-Software/t3code-hyprws#1361)");
  assert.deepStrictEqual(memberShas(folded), ["aaaa1111", "bbbb2222"]);
});

it("lists a sync's plain fixup as an ordinary member, beside a squash-landed one", () => {
  const owner = commit("aaaa1111", {
    subject: "feat: alpha feature (#31)",
    message: "feat: alpha feature (#31)\n",
  });
  const plain = commit("bbbb2222", {
    subject: "fixup! feat: alpha feature (#31)",
    message: "fixup! feat: alpha feature (#31)\n\nFork-Domain: fold-a\nFork-Tier: core",
  });
  const landed = commit("cccc3333", {
    subject: "fixup! feat: alpha feature (#31) (#1567)",
    message: "fixup! feat: alpha feature (#31) (#1567)\n\nFork-Domain: fold-a\nFork-Tier: core",
  });
  const folded = foldMessage({ members: [owner, plain, landed] });
  assert.include(folded, "- bbbb2222 fixup! feat: alpha feature (#31)");
  assert.deepStrictEqual(memberShas(folded), ["aaaa1111", "bbbb2222", "cccc3333"]);
  assert.deepStrictEqual(forkPullRequests(folded), [
    "RSI-Software/t3code-hyprws#31",
    "RSI-Software/t3code-hyprws#1567",
  ]);
});

it("lists a squash-landed fixup as a member, keeping its pull request link", () => {
  const owner = commit("aaaa1111", {
    subject: "feat: alpha feature (#31)",
    message: "feat: alpha feature (#31)\n",
  });
  const landed = commit("cccc2222", {
    subject: "fixup! feat: alpha feature (#31) (#1567)",
    message: "fixup! feat: alpha feature (#31) (#1567)\n\nFork-Domain: fold-a\nFork-Tier: core",
  });
  const folded = foldMessage({ members: [owner, landed] });
  assert.include(folded, "- cccc2222 fixup! feat: alpha feature (#31) (#1567)");
  assert.deepStrictEqual(memberShas(folded), ["aaaa1111", "cccc2222"]);
  assert.deepStrictEqual(forkPullRequests(folded), [
    "RSI-Software/t3code-hyprws#31",
    "RSI-Software/t3code-hyprws#1567",
  ]);
});

it("carries an earlier fold's links into the next fold", () => {
  const earlier = commit("cccc3333", {
    subject: "feat(web): folded (#1355)",
    message: [
      "feat(web): folded (#1355)",
      "",
      "Why the fold exists.",
      "",
      "Squashes:",
      "",
      "- aaaa1111 feat(web): first (RSI-Software/t3code-hyprws#1355)",
      "- bbb2222 fix(web): second (RSI-Software/t3code-hyprws#1355) (RSI-Software/t3code-hyprws#1361)",
      "",
      "Fork-Domain: fork-meta",
      "Fork-Tier: qol",
    ].join("\n"),
  });
  const tail = commit("dddd4444", {
    subject: "fix(web): third (#1370)",
    message: "fix(web): third (#1370)\n",
  });
  const folded = foldMessage({ members: [earlier, tail] });
  assert.include(
    folded,
    "- cccc3333 feat(web): folded (#1355) (RSI-Software/t3code-hyprws#1355) (RSI-Software/t3code-hyprws#1361)",
  );
  assert.include(folded, "- dddd4444 fix(web): third (#1370) (RSI-Software/t3code-hyprws#1370)");
  // The old members are gone; only this fold's members are replay counterparts.
  assert.deepStrictEqual(memberShas(folded), ["cccc3333", "dddd4444"]);
});

it("keeps the bare (#N) links an older fold's member lines carry", () => {
  // The shape folds wrote before full refs: a member line ending in a bare squash marker.
  const older = commit("cccc3333", {
    subject: "feat(desktop): launch Electron into Hyprland workspaces (#224)",
    message: [
      "feat(desktop): launch Electron into Hyprland workspaces (#224)",
      "",
      "Squashes:",
      "",
      "- 6dd0b2fd97 feat(desktop): launch Electron into Hyprland workspaces (#224)",
      "- d0aef4f9c7 fix(web): keep the sidebar brand inside a project window (#395)",
      "",
      "Fork-Domain: multi-window",
      "Fork-Tier: core",
    ].join("\n"),
  });
  const folded = foldMessage({ members: [older, commit("dddd4444")] });
  assert.include(
    folded,
    "- cccc3333 feat(desktop): launch Electron into Hyprland workspaces (#224) (RSI-Software/t3code-hyprws#224) (RSI-Software/t3code-hyprws#395)",
  );
  assert.notInclude(folded, "d0aef4f9c7");
});

it("attaches plan links to the lead line, re-rendering a single member as a fold", () => {
  const lead = commit("aaaa1111", {
    subject: "refactor(web): centralize thread route navigation",
    message:
      "refactor(web): centralize thread route navigation\n\nWhy.\n\nFork-Domain: fork-meta\nFork-Tier: qol\n",
  });
  const linked = foldMessage({
    members: [lead],
    links: ["RSI-Software/t3code-hyprws#29", "RSI-Software/t3code-hyprws#2"],
  });
  assert.strictEqual(
    linked,
    [
      "refactor(web): centralize thread route navigation",
      "",
      "Why.",
      "",
      "Squashes:",
      "",
      "- aaaa1111 refactor(web): centralize thread route navigation (RSI-Software/t3code-hyprws#29) (RSI-Software/t3code-hyprws#2)",
      "",
      "Fork-Domain: fork-meta",
      "Fork-Tier: qol",
    ].join("\n"),
  );
  assert.deepStrictEqual(memberShas(linked), ["aaaa1111"]);
  // A link a member line already names is not repeated.
  const tail = commit("bbbb2222", { subject: "fix: b (#29)", message: "fix: b (#29)\n" });
  const folded = foldMessage({ members: [lead, tail], links: ["RSI-Software/t3code-hyprws#29"] });
  assert.strictEqual(folded.split("RSI-Software/t3code-hyprws#29").length - 1, 1);
  assert.include(folded, "- bbbb2222 fix: b (#29) (RSI-Software/t3code-hyprws#29)");
});

it("no fold drops a link any member cites, and the link guard finds one that does", () => {
  const members = [
    commit("aaaa1111", { subject: "feat: a (#10)", message: "feat: a (#10)\n" }),
    commit("bbbb2222", {
      subject: "fix: b",
      message: "fix: b\n\nhttps://github.com/RSI-Software/t3code-hyprws/pull/11\n",
    }),
    commit("cccc3333", {
      subject: "feat: c",
      message:
        "feat: c\n\nSquashes:\n\n- 0123456 feat: old (#12)\n- 1234567 fix: old (RSI-Software/t3code-hyprws#13)\n",
    }),
    commit("dddd4444", {
      subject: "fixup! feat: a (#10)",
      message: "fixup! feat: a (#10)\n\nSquashes:\n\n- 2345678 fix: earlier (#14)\n",
    }),
  ];
  const cited = members.flatMap((member) => forkPullRequests(member.message));
  assert.strictEqual(new Set(cited).size, 5);
  const [a, b, c, fixup] = members as [FoldCommit, FoldCommit, FoldCommit, FoldCommit];
  // A fixup always folds with its owner.
  for (const block of [
    { members },
    { members: [a, fixup] },
    { members: [b, c] },
    { members: [c] },
  ]) {
    const kept = forkPullRequests(foldMessage(block));
    const dropped = block.members
      .flatMap((member) => forkPullRequests(member.message))
      .filter((ref) => !kept.includes(ref));
    assert.deepStrictEqual(dropped, []);
  }

  const folded = commit("ffff0001", { message: foldMessage({ members }) });
  assert.deepStrictEqual(linkFindings(stackOf(...members), stackOf(folded)), []);
  const bare = commit("ffff0002", { message: "feat: a\n\nSquashes:\n\n- aaaa1111 feat: a\n" });
  assert.deepStrictEqual(linkFindings(stackOf(a), stackOf(bare)), [
    "RSI-Software/t3code-hyprws#10: cited by aaaa1111 feat: a (#10), by no new commit",
  ]);
});

it("carries only fork PR links: no upstream ref, no bare body #N", () => {
  const message = [
    "feat(web): port of pingdotgg/t3code#6452 (#1355)",
    "",
    "Closes #1361; upstream review at https://github.com/pingdotgg/t3code/pull/6452.",
    "",
    "Fork-Domain: fork-meta",
    "Fork-Tier: qol",
  ].join("\n");
  assert.deepStrictEqual(forkPullRequests(message), ["RSI-Software/t3code-hyprws#1355"]);
  const folded = foldMessage({
    members: [
      commit("aaaa1111", { subject: "feat(web): port of pingdotgg/t3code#6452 (#1355)", message }),
      commit("bbbb2222"),
    ],
  });
  assert.include(
    folded,
    "- aaaa1111 feat(web): port of pingdotgg/t3code#6452 (#1355) (RSI-Software/t3code-hyprws#1355)",
  );
});

it("passes a fold whose commits name their members and touch only member paths", () => {
  const a = commit("aaaa1111", { files: ["a.ts"] });
  const b = commit("bbbb2222", { subject: "fix: b", files: ["b.ts"] });
  const c = commit("cccc3333", { files: ["c.ts"] });
  const folded = commit("ffff0001", {
    subject: a.subject,
    message: foldMessage({ members: [a, b] }),
    files: ["a.ts", "b.ts"],
  });
  const kept = commit("ffff0002", { subject: c.subject, files: ["c.ts"] });
  assert.deepStrictEqual(memberFindings(stackOf(a, b, c), stackOf(folded, kept)), []);
});

it("finds a memberless commit, stray paths, and orphaned or doubly-owned old commits", () => {
  const a = commit("aaaa1111", { files: ["a.ts"] });
  const b = commit("bbbb2222", { files: ["b.ts"] });
  const orphan = commit("cccc3333");
  const stray = commit("ffff0001", { subject: a.subject, files: ["a.ts", "residue.ts"] });
  const twice = commit("ffff0002", {
    subject: "feat: twice",
    message:
      "feat: twice\n\nSquashes:\n\n- aaaa1111 feat: a\n- bbbb2222 feat: b\n- 9999aaaa earlier fold\n",
    files: ["b.ts"],
  });
  const none = commit("ffff0003", { subject: "feat: none" });
  assert.deepStrictEqual(memberFindings(stackOf(a, b, orphan), stackOf(stray, twice, none)), [
    "ffff0001 feat: aaaa1111: touches paths no member touched: residue.ts",
    "ffff0002 feat: twice: cites 9999aaaa, which the old range never names",
    "ffff0003 feat: none: names no commit in the old range",
    "aaaa1111 feat: aaaa1111: belongs to several new commits: ffff0001, ffff0002",
    "cccc3333 feat: cccc3333: belongs to no new commit",
  ]);
});

it("lets a mover split across owners only when every owner cites it", () => {
  const mover = commit("eeee0000", { subject: "test: move blocks", files: ["a.ts", "b.ts"] });
  const cites = (short: string, subject: string, file: string) =>
    commit(short, {
      subject,
      message: `${subject}\n\nSquashes:\n\n- eeee0000 test: move blocks\n`,
      files: [file],
    });
  const remainder = cites("bbbb2222", "test: move blocks", "b.ts");
  assert.deepStrictEqual(
    memberFindings(stackOf(mover), stackOf(cites("aaaa1111", "feat: a", "a.ts"), remainder)),
    [],
  );
  const silent = commit("cccc3333", { subject: "test: move blocks", files: ["b.ts"] });
  assert.deepStrictEqual(
    memberFindings(stackOf(mover), stackOf(cites("aaaa1111", "feat: a", "a.ts"), silent)),
    ["eeee0000 test: move blocks: belongs to several new commits: aaaa1111, cccc3333"],
  );
});

it("accepts an earlier fold's member the old range lists, and refuses a sha it never names", () => {
  const earlier = commit("aaaa1111", {
    message: "feat: aaaa1111\n\nSquashes:\n\n- 0123456789 feat: an older member\n",
    files: ["a.ts"],
  });
  const kept = commit("ffff0001", { subject: earlier.subject, message: earlier.message });
  assert.deepStrictEqual(memberFindings(stackOf(earlier), stackOf(kept)), []);
  // A sha no old commit names, such as one only a local rewrite carries.
  const stray = commit("ffff0002", {
    subject: earlier.subject,
    message: "feat: aaaa1111\n\nSquashes:\n\n- 4290da0ce0 feat: aaaa1111\n",
  });
  assert.deepStrictEqual(memberFindings(stackOf(earlier), stackOf(stray)), [
    "ffff0002 feat: aaaa1111: cites 4290da0ce0, which the old range never names",
  ]);
});

it("reads fork PR refs from a subject marker, a fork pull URL, and earlier Squashes lines only", () => {
  const message = [
    "feat(web): first (#1355)",
    "",
    "Body cites https://github.com/RSI-Software/t3code-hyprws/pull/1361,",
    "an upstream https://github.com/pingdotgg/t3code/pull/6452, pingdotgg/t3code#6452,",
    "an issue RSI-Software/t3code-hyprws#999, and a bare #123.",
    "",
    "Squashes:",
    "",
    "- aaaa1111 feat: older (RSI-Software/t3code-hyprws#1370)",
    "- bbbb2222 fix: older still (#395)",
    "",
    "Fork-Domain: fork-meta",
  ].join("\n");
  assert.deepStrictEqual(forkPullRequests(message), [
    "RSI-Software/t3code-hyprws#1355",
    "RSI-Software/t3code-hyprws#1361",
    "RSI-Software/t3code-hyprws#1370",
    "RSI-Software/t3code-hyprws#395",
  ]);
});

const git = (root: string, args: ReadonlyArray<string>): string =>
  NodeChildProcess.execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: NodePath.join(root, ".isolated-global-gitconfig"),
      GIT_CONFIG_NOSYSTEM: "1",
    },
  }).trim();

const write = (root: string, path: string, text: string) =>
  NodeFS.writeFileSync(NodePath.join(root, path), text);

const commitAll = (root: string, subject: string, trailers: string): string => {
  git(root, ["add", "."]);
  git(root, ["commit", "-q", "-m", subject, "-m", trailers]);
  return git(root, ["rev-parse", "HEAD"]);
};

/** upstream: one seed commit; stack: meta one, zmux, meta two, zmux edit of the same line. */
const createStack = () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fork-fold-"));
  git(root, ["init", "-q", "-b", "fixture"]);
  git(root, ["config", "user.name", "Fork Fold Test"]);
  git(root, ["config", "user.email", "fork-fold@example.com"]);
  write(root, "seed.txt", "seed\n");
  write(root, "shared.txt", "line one\n");
  git(root, ["add", "."]);
  git(root, ["commit", "-q", "-m", "upstream: seed"]);
  const base = git(root, ["rev-parse", "HEAD"]);
  write(root, "meta.txt", "meta one\n");
  const metaOne = commitAll(root, "feat: meta one", "Fork-Domain: fork-meta\nFork-Tier: qol");
  write(root, "shared.txt", "zmux line\n");
  const zmux = commitAll(root, "feat: zmux", "Fork-Domain: zmux-estate\nFork-Tier: core");
  write(root, "meta2.txt", "meta two\n");
  const metaTwo = commitAll(root, "fix: meta two", "Fork-Domain: fork-meta\nFork-Tier: core");
  write(root, "shared.txt", "zmux line, edited\n");
  const zmuxEdit = commitAll(root, "fix: zmux edit", "Fork-Domain: zmux-estate\nFork-Tier: qol");
  return { root, base, metaOne, zmux, metaTwo, zmuxEdit, head: zmuxEdit };
};

/**
 * upstream: seed lines l1-l5; alpha (fold-a): feature (l1), dependent (other.txt);
 * beta (fold-b): edit (l2), cleanup (l1, adjacent to the
 * edit). The beta pair's replay position after the alpha fold conflicts on the
 * adjacent lines, so apply must fall back to the worktree rebase.
 */
const createWorktreeStack = () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fork-fold-wt-"));
  git(root, ["init", "-q", "-b", "fixture"]);
  git(root, ["config", "user.name", "Fork Fold Test"]);
  git(root, ["config", "user.email", "fork-fold@example.com"]);
  write(root, "shared.txt", "l1\nl2\nl3\nl4\nl5\n");
  git(root, ["add", "."]);
  git(root, ["commit", "-q", "-m", "upstream: seed lines"]);
  const base = git(root, ["rev-parse", "HEAD"]);
  write(root, "shared.txt", "A1\nl2\nl3\nl4\nl5\n");
  const alphaFeature = commitAll(
    root,
    "feat: alpha feature",
    "Fork-Domain: fold-a\nFork-Tier: core",
  );
  write(root, "other.txt", "alpha support\n");
  const alphaDependent = commitAll(
    root,
    "fix: alpha dependent",
    "Fork-Domain: fold-a\nFork-Tier: qol",
  );
  write(root, "shared.txt", "A1\nB2\nl3\nl4\nl5\n");
  const betaEdit = commitAll(root, "fix: beta edit", "Fork-Domain: fold-b\nFork-Tier: core");
  write(root, "shared.txt", "A1!\nB2\nl3\nl4\nl5\n");
  const betaCleanup = commitAll(root, "chore: beta cleanup", "Fork-Domain: fold-b\nFork-Tier: qol");
  return { root, base, alphaFeature, alphaDependent, betaEdit, betaCleanup, head: betaCleanup };
};

/**
 * upstream: seed; alpha (fold-a) and beta (fold-b) features; then what a sync
 * commits at the tip: a `fixup!` of each owner carrying its trailers, and one
 * upstream-fixes remainder no owner takes.
 */
const createTipFixupStack = () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fork-fold-fixup-"));
  git(root, ["init", "-q", "-b", "fixture"]);
  git(root, ["config", "user.name", "Fork Fold Test"]);
  git(root, ["config", "user.email", "fork-fold@example.com"]);
  write(root, "base.txt", "base\n");
  git(root, ["add", "."]);
  git(root, ["commit", "-q", "-m", "upstream: seed"]);
  const base = git(root, ["rev-parse", "HEAD"]);
  write(root, "alpha.txt", "alpha one\n");
  const alpha = commitAll(
    root,
    "feat: alpha feature (#31)",
    "Fork-Domain: fold-a\nFork-Tier: core",
  );
  write(root, "beta.txt", "beta one\n");
  const beta = commitAll(root, "feat: beta feature", "Fork-Domain: fold-b\nFork-Tier: core");
  write(root, "alpha.txt", "alpha one\nalpha adapted\n");
  const alphaFixup = commitAll(
    root,
    "fixup! feat: alpha feature (#31)",
    "Fork-Domain: fold-a\nFork-Tier: core",
  );
  write(root, "beta.txt", "beta one\nbeta adapted\n");
  const betaFixup = commitAll(
    root,
    "fixup! feat: beta feature",
    "Fork-Domain: fold-b\nFork-Tier: core",
  );
  write(root, "base.txt", "base\nresidue\n");
  const residue = commitAll(
    root,
    "fix: adapt the seed layout to the upstream change",
    "Fork-Domain: upstream-fixes\nFork-Tier: bugfix",
  );
  return { root, base, alpha, beta, alphaFixup, betaFixup, residue, head: residue };
};

/**
 * Upstream seeds l1-l5, optionally with createWorktreeStack's beta pair (its reorder conflicts on
 * the upstream file). Gamma (fold-c) and delta (fold-d) edit fork-owned ledger.txt, plus a
 * scratch.txt delta creates, gamma edits, and delta deletes, so folding gamma's edit into its lead
 * conflicts only on those fork-owned paths.
 */
const createLedgerStack = (withUpstreamConflict: boolean) => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "fork-fold-ledger-"));
  git(root, ["init", "-q", "-b", "fixture"]);
  git(root, ["config", "user.name", "Fork Fold Test"]);
  git(root, ["config", "user.email", "fork-fold@example.com"]);
  write(root, "shared.txt", "l1\nl2\nl3\nl4\nl5\n");
  git(root, ["add", "."]);
  git(root, ["commit", "-q", "-m", "upstream: seed lines"]);
  const base = git(root, ["rev-parse", "HEAD"]);
  const upstreamPair: Array<string> = [];
  if (withUpstreamConflict) {
    write(root, "shared.txt", "A1\nl2\nl3\nl4\nl5\n");
    upstreamPair.push(
      commitAll(root, "feat: alpha feature", "Fork-Domain: fold-a\nFork-Tier: core"),
    );
    write(root, "shared.txt", "A1\nB2\nl3\nl4\nl5\n");
    upstreamPair.push(commitAll(root, "fix: beta edit", "Fork-Domain: fold-b\nFork-Tier: core"));
    write(root, "shared.txt", "A1!\nB2\nl3\nl4\nl5\n");
    upstreamPair.push(
      commitAll(root, "chore: beta cleanup", "Fork-Domain: fold-b\nFork-Tier: qol"),
    );
  }
  write(root, "ledger.txt", "c\n");
  const gammaLead = commitAll(root, "feat: gamma", "Fork-Domain: fold-c\nFork-Tier: core");
  write(root, "ledger.txt", "c\nd\n");
  write(root, "scratch.txt", "d\n");
  const deltaLead = commitAll(root, "feat: delta", "Fork-Domain: fold-d\nFork-Tier: core");
  write(root, "ledger.txt", "c!\nd\n");
  write(root, "scratch.txt", "d\nc\n");
  const gammaEdit = commitAll(root, "fix: gamma edit", "Fork-Domain: fold-c\nFork-Tier: qol");
  NodeFS.rmSync(NodePath.join(root, "scratch.txt"));
  const deltaDrop = commitAll(
    root,
    "chore: delta drops scratch",
    "Fork-Domain: fold-d\nFork-Tier: qol",
  );
  const [alphaFeature, betaEdit, betaCleanup] = upstreamPair;
  const head = git(root, ["rev-parse", "HEAD"]);
  return {
    root,
    base,
    alphaFeature,
    betaEdit,
    betaCleanup,
    gammaLead,
    deltaLead,
    gammaEdit,
    deltaDrop,
    head,
  };
};

const withLedgerStack = (
  withUpstreamConflict: boolean,
  body: (stack: ReturnType<typeof createLedgerStack>) => void,
) => {
  const stack = createLedgerStack(withUpstreamConflict);
  try {
    body(stack);
  } finally {
    NodeFS.rmSync(stack.root, { recursive: true, force: true });
  }
};

const withTipFixupStack = (body: (stack: ReturnType<typeof createTipFixupStack>) => void) => {
  const stack = createTipFixupStack();
  try {
    body(stack);
  } finally {
    NodeFS.rmSync(stack.root, { recursive: true, force: true });
  }
};

const cli = (root: string, args: ReadonlyArray<string>, env?: NodeJS.ProcessEnv) => {
  const result = NodeChildProcess.spawnSync(process.execPath, [forkFoldScript, ...args], {
    cwd: root,
    encoding: "utf8",
    ...(env === undefined ? {} : { env: { ...process.env, ...env } }),
  });
  return { status: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
};

const withStack = (body: (stack: ReturnType<typeof createStack>) => void) => {
  const stack = createStack();
  try {
    body(stack);
  } finally {
    NodeFS.rmSync(stack.root, { recursive: true, force: true });
  }
};

const withWorktreeStack = (body: (stack: ReturnType<typeof createWorktreeStack>) => void) => {
  const stack = createWorktreeStack();
  try {
    body(stack);
  } finally {
    NodeFS.rmSync(stack.root, { recursive: true, force: true });
  }
};

/** Simulates the agent at one stop: write the resolved lines and stage them. */
const resolveStop = (root: string, worktree: string, shared: string) => {
  NodeFS.writeFileSync(NodePath.join(worktree, "shared.txt"), shared);
  git(root, ["-C", worktree, "add", "shared.txt"]);
};

const stateDir = (root: string) => NodePath.join(root, ".git", "fork-fold");
const worktreeDir = (root: string) => NodePath.join(stateDir(root), "worktree");

it("lists the ahead commits with their files in stack order", () =>
  withStack(({ root, base }) => {
    const listed = cli(root, ["list", "--json", "--base", base]);
    assert.strictEqual(listed.status, 0, listed.stderr);
    const stack = JSON.parse(listed.stdout) as FoldStack;
    assert.deepStrictEqual(
      stack.commits.map((entry) => [entry.subject, entry.domain, entry.files]),
      [
        ["feat: meta one", "fork-meta", ["meta.txt"]],
        ["feat: zmux", "zmux-estate", ["shared.txt"]],
        ["fix: meta two", "fork-meta", ["meta2.txt"]],
        ["fix: zmux edit", "zmux-estate", ["shared.txt"]],
      ],
    );
    const table = cli(root, ["list", "--base", base]);
    assert.include(table.stdout, "4 commits in");
    assert.include(table.stdout, "## zmux-estate");
  }));

it("replays an identity plan to a tree-equal tip without moving a ref", () =>
  withStack(({ root, base, metaOne, zmux, metaTwo, zmuxEdit, head }) => {
    NodeFS.writeFileSync(
      NodePath.join(root, "plan.tsv"),
      [metaOne, zmux, metaTwo, zmuxEdit].join("\n"),
    );
    const applied = cli(root, ["apply", "plan.tsv", "--base", base]);
    assert.strictEqual(applied.status, 0, applied.stderr);
    const tip = applied.stdout.trim();
    assert.strictEqual(git(root, ["rev-parse", "HEAD"]), head);
    assert.strictEqual(
      git(root, ["rev-parse", `${tip}^{tree}`]),
      git(root, ["rev-parse", `${head}^{tree}`]),
    );
    const messages = (ref: string) =>
      git(root, ["log", "--format=%an%n%aI%n%B", `${base}..${ref}`]);
    assert.strictEqual(messages(tip), messages(head));
  }));

it("folds same-domain commits across a disjoint neighbor and refuses a conflicting order", () =>
  withStack(({ root, base, metaOne, zmux, metaTwo, zmuxEdit, head }) => {
    NodeFS.writeFileSync(
      NodePath.join(root, "fold.tsv"),
      `${metaOne}\t${metaTwo}\n${zmux}\t${zmuxEdit}\tfeat: zmux, one intent\n`,
    );
    const applied = cli(root, ["apply", "fold.tsv", "--base", base]);
    assert.strictEqual(applied.status, 0, applied.stderr);
    const tip = applied.stdout.trim();
    assert.strictEqual(
      git(root, ["rev-parse", `${tip}^{tree}`]),
      git(root, ["rev-parse", `${head}^{tree}`]),
    );
    assert.deepStrictEqual(
      git(root, ["log", "--reverse", "--format=%s", `${base}..${tip}`]).split("\n"),
      ["feat: meta one", "feat: zmux, one intent"],
    );
    const meta = git(root, ["log", "-1", "--format=%B", `${tip}^`]);
    assert.include(meta, `- ${metaTwo.slice(0, 7)}`);
    assert.include(meta, "Fork-Tier: core");

    NodeFS.writeFileSync(
      NodePath.join(root, "conflict.tsv"),
      `${metaOne}\n${zmuxEdit}\n${metaTwo}\n${zmux}\n`,
    );
    const stopped = cli(root, ["apply", "conflict.tsv", "--base", base]);
    assert.strictEqual(stopped.status, 1);
    assert.include(stopped.stderr, "merge-tree refused");
    assert.include(stopped.stderr, "stopped: ");
    assert.include(stopped.stderr, "fix: zmux edit");
    assert.include(stopped.stderr, worktreeDir(root));
    assert.strictEqual(NodeFS.existsSync(worktreeDir(root)), true);
  }));

it("refuses a mixed-domain line before any replay work", () =>
  withWorktreeStack(({ root, base, alphaFeature, betaEdit }) => {
    NodeFS.writeFileSync(NodePath.join(root, "mixed.tsv"), `${alphaFeature}\t${betaEdit}\n`);
    const refused = cli(root, ["apply", "mixed.tsv", "--base", base]);
    assert.strictEqual(refused.status, 1);
    assert.include(refused.stderr, "fold mixes Fork-Domain: fold-a, fold-b");
    assert.strictEqual(NodeFS.existsSync(stateDir(root)), false);
  }));

it("falls back to a worktree rebase at the first refused block and resumes across stops to a tree-equal tip", () =>
  withWorktreeStack(({ root, base, alphaFeature, alphaDependent, betaCleanup, betaEdit, head }) => {
    NodeFS.writeFileSync(
      NodePath.join(root, "plan.tsv"),
      `${alphaFeature}\t${alphaDependent}\n${betaCleanup}\t${betaEdit}\n`,
    );
    const worktree = worktreeDir(root);
    const apply = (env?: NodeJS.ProcessEnv) =>
      cli(root, ["apply", "plan.tsv", "--base", base], env);
    // Repo scope outranks a developer's global opt-out, so the commit each
    // resume runs would detach auto maintenance here exactly as it does on CI.
    git(root, ["config", "maintenance.auto", "true"]);

    // The alpha fold carries the fast path; the beta pair refuses there — it
    // cannot replay before its dependent — and moves to the worktree rebase.
    const first = apply();
    assert.strictEqual(first.status, 1, first.stderr);
    assert.include(first.stderr, "merge-tree refused");
    assert.include(first.stderr, "stopped: ");
    assert.include(first.stderr, "chore: beta cleanup");
    assert.include(first.stderr, worktree);
    assert.strictEqual(NodeFS.existsSync(worktree), true);

    resolveStop(root, worktree, "A1!\nl2\nl3\nl4\nl5\n");
    const trace = NodePath.join(root, "trace2.json");
    const second = apply({ GIT_TRACE2_EVENT: trace });
    assert.strictEqual(second.status, 1, second.stderr);
    assert.include(second.stderr, "stopped: ");
    assert.include(second.stderr, "fix: beta edit");
    // A detached maintenance run's `rerere gc` would race the next pick for
    // MERGE_RR.lock and kill the rebase mid-stop (RSI-Software/t3code-hyprws#1459).
    assert.notInclude(NodeFS.readFileSync(trace, "utf8"), '"maintenance","run"');

    resolveStop(root, worktree, "A1!\nB2\nl3\nl4\nl5\n");
    const third = apply();
    assert.strictEqual(third.status, 0, third.stderr);
    const tip = third.stdout.trim();
    assert.strictEqual(
      git(root, ["rev-parse", `${tip}^{tree}`]),
      git(root, ["rev-parse", `${head}^{tree}`]),
    );
    assert.strictEqual(git(root, ["rev-parse", "HEAD"]), head);
    // A finished fold removes the throwaway worktree and its state.
    assert.strictEqual(NodeFS.existsSync(stateDir(root)), false);
    assert.deepStrictEqual(
      git(root, ["log", "--reverse", "--format=%s", `${base}..${tip}`]).split("\n"),
      ["feat: alpha feature", "chore: beta cleanup"],
    );
    const beta = git(root, ["log", "-1", "--format=%B", tip]);
    assert.include(beta, `- ${betaCleanup.slice(0, 7)}`);
    assert.include(beta, `- ${betaEdit.slice(0, 7)}`);
    assert.include(beta, "Fork-Domain: fold-b");
    assert.include(beta, "Fork-Tier: core");
  }));

it("keeps a fold whose members cancel as one empty commit in the worktree fallback", () =>
  withWorktreeStack(({ root, base, alphaFeature, alphaDependent, betaCleanup, betaEdit }) => {
    write(root, "gamma.fork.test.ts", "gamma\n");
    const gammaTest = commitAll(root, "test: gamma", "Fork-Domain: fold-c\nFork-Tier: qol");
    NodeFS.rmSync(NodePath.join(root, "gamma.fork.test.ts"));
    const gammaRetire = commitAll(
      root,
      "chore: retire gamma test",
      "Fork-Domain: fold-c\nFork-Tier: qol",
    );
    NodeFS.writeFileSync(
      NodePath.join(root, "plan.tsv"),
      `${alphaFeature}\t${alphaDependent}\n${betaCleanup}\t${betaEdit}\n${gammaTest}\t${gammaRetire}\n`,
    );
    const worktree = worktreeDir(root);
    const apply = () => cli(root, ["apply", "plan.tsv", "--base", base]);
    assert.strictEqual(apply().status, 1);
    resolveStop(root, worktree, "A1!\nl2\nl3\nl4\nl5\n");
    assert.strictEqual(apply().status, 1);
    resolveStop(root, worktree, "A1!\nB2\nl3\nl4\nl5\n");

    // The gamma pair empties its own lead: no stop, one empty fold.
    const applied = apply();
    assert.strictEqual(applied.status, 0, applied.stderr);
    const tip = applied.stdout.trim();
    assert.strictEqual(
      git(root, ["rev-parse", `${tip}^{tree}`]),
      git(root, ["rev-parse", `${gammaRetire}^{tree}`]),
    );
    assert.strictEqual(
      git(root, ["rev-parse", `${tip}^{tree}`]),
      git(root, ["rev-parse", `${tip}^^{tree}`]),
    );
    const gamma = git(root, ["log", "-1", "--format=%B", tip]);
    assert.include(gamma, "test: gamma");
    assert.include(gamma, `- ${gammaRetire.slice(0, 7)}`);
  }));

it("never replays a recorded rerere resolution in the worktree fallback", () =>
  withWorktreeStack(({ root, base, alphaFeature, alphaDependent, betaCleanup, betaEdit }) => {
    // A checkout with rerere on holds a stale postimage for the beta cleanup's conflict.
    git(root, ["config", "rerere.enabled", "true"]);
    git(root, ["checkout", "-q", "--detach", alphaDependent]);
    assert.throws(() => git(root, ["cherry-pick", betaCleanup]));
    write(root, "shared.txt", "stale\n");
    git(root, ["rerere"]);
    git(root, ["cherry-pick", "--abort"]);
    git(root, ["checkout", "-q", "fixture"]);

    NodeFS.writeFileSync(
      NodePath.join(root, "plan.tsv"),
      `${alphaFeature}\t${alphaDependent}\n${betaCleanup}\t${betaEdit}\n`,
    );
    const stopped = cli(root, ["apply", "plan.tsv", "--base", base]);
    assert.strictEqual(stopped.status, 1, stopped.stderr);
    const worktree = worktreeDir(root);
    assert.strictEqual(git(worktree, ["diff", "--name-only", "--diff-filter=U"]), "shared.txt");
    assert.include(NodeFS.readFileSync(NodePath.join(worktree, "shared.txt"), "utf8"), "<<<<<<<");
  }));

it("resolves fork-owned conflicts to the old head on the fast path", () =>
  withLedgerStack(false, ({ root, base, gammaLead, deltaLead, gammaEdit, deltaDrop, head }) => {
    NodeFS.writeFileSync(
      NodePath.join(root, "plan.tsv"),
      `${gammaLead}\t${gammaEdit}\n${deltaLead}\t${deltaDrop}\n`,
    );
    const applied = cli(root, ["apply", "plan.tsv", "--base", base]);
    assert.strictEqual(applied.status, 0, applied.stderr);
    const tip = applied.stdout.trim();
    assert.strictEqual(
      git(root, ["rev-parse", `${tip}^{tree}`]),
      git(root, ["rev-parse", `${head}^{tree}`]),
    );
    assert.strictEqual(NodeFS.existsSync(stateDir(root)), false);
    // The gamma fold holds the ledger's final form and never the deleted scratch file.
    assert.strictEqual(git(root, ["show", `${tip}^:ledger.txt`]), "c!\nd");
    assert.strictEqual(
      git(root, ["ls-tree", "--name-only", `${tip}^`])
        .split("\n")
        .includes("scratch.txt"),
      false,
    );
  }));

it("resolves fork-owned conflicts in the worktree fallback and stops only on upstream ones", () =>
  withLedgerStack(
    true,
    ({
      root,
      base,
      alphaFeature,
      betaEdit,
      betaCleanup,
      gammaLead,
      deltaLead,
      gammaEdit,
      deltaDrop,
      head,
    }) => {
      NodeFS.writeFileSync(
        NodePath.join(root, "plan.tsv"),
        [
          alphaFeature,
          `${betaCleanup}\t${betaEdit}`,
          `${gammaLead}\t${gammaEdit}`,
          `${deltaLead}\t${deltaDrop}`,
        ].join("\n"),
      );
      const worktree = worktreeDir(root);
      const apply = () => cli(root, ["apply", "plan.tsv", "--base", base]);

      const first = apply();
      assert.strictEqual(first.status, 1, first.stderr);
      assert.include(first.stderr, "chore: beta cleanup");
      resolveStop(root, worktree, "A1!\nl2\nl3\nl4\nl5\n");
      const second = apply();
      assert.strictEqual(second.status, 1, second.stderr);
      assert.include(second.stderr, "fix: beta edit");
      resolveStop(root, worktree, "A1!\nB2\nl3\nl4\nl5\n");

      // The gamma and delta folds conflict only on fork-owned paths: no third stop.
      const third = apply();
      assert.strictEqual(third.status, 0, third.stderr);
      const tip = third.stdout.trim();
      assert.strictEqual(
        git(root, ["rev-parse", `${tip}^{tree}`]),
        git(root, ["rev-parse", `${head}^{tree}`]),
      );
      assert.deepStrictEqual(
        git(root, ["log", "--reverse", "--format=%s", `${base}..${tip}`]).split("\n"),
        ["feat: alpha feature", "chore: beta cleanup", "feat: gamma", "feat: delta"],
      );
    },
  ));

it("folds tip fixups into their owners, every member listed and proven", () =>
  withTipFixupStack(({ root, base, alpha, beta, alphaFixup, betaFixup, residue, head }) => {
    NodeFS.writeFileSync(
      NodePath.join(root, "plan.tsv"),
      [`${alpha}\t${alphaFixup}`, `${beta}\t${betaFixup}`, residue].join("\n"),
    );
    const applied = cli(root, ["apply", "plan.tsv", "--base", base]);
    assert.strictEqual(applied.status, 0, applied.stderr);
    const tip = applied.stdout.trim();
    assert.strictEqual(
      git(root, ["rev-parse", `${tip}^{tree}`]),
      git(root, ["rev-parse", `${head}^{tree}`]),
    );
    assert.deepStrictEqual(
      git(root, ["log", "--reverse", "--format=%s", `${base}..${tip}`]).split("\n"),
      [
        "feat: alpha feature (#31)",
        "feat: beta feature",
        "fix: adapt the seed layout to the upstream change",
      ],
    );
    const alphaBody = git(root, ["log", "-1", "--format=%B", `${tip}~2`]);
    assert.include(alphaBody, `- ${alphaFixup.slice(0, 7)} fixup! feat: alpha feature (#31)`);
    assert.include(alphaBody, "Fork-Domain: fold-a\nFork-Tier: core");
    assert.deepStrictEqual(memberShas(alphaBody), [alpha.slice(0, 7), alphaFixup.slice(0, 7)]);
    // The remainder is a singleton: its message survives verbatim.
    assert.notInclude(git(root, ["log", "-1", "--format=%B", tip]), "Squashes:");

    const foldGit = systemFoldGit(root);
    const old = readStack(foldGit, base, head);
    const next = readStack(foldGit, base, tip);
    assert.deepStrictEqual(memberFindings(old, next), []);
    assert.deepStrictEqual(linkFindings(old, next), []);
  }));

it("proves tree equality, the delta check, and the replay scan, failing on any", () =>
  withStack(({ root, base, head }) => {
    const calls: Array<string> = [];
    const step: ProveStep = (command, args) => {
      calls.push([command, ...args].join(" "));
      return command === "git"
        ? runCommand(command, args, { cwd: root })
        : { status: 0, stdout: "", stderr: "" };
    };
    const target = git(root, ["merge-base", base, head]);
    assert.strictEqual(run(["prove", head, head, "--base", base], root, step), 0);
    assert.deepStrictEqual(calls, [
      `git diff --quiet ${head} ${head}`,
      `vp run fork:delta --check --base ${base} --head ${head}`,
      `vp run fork:scan --head ${head} --target ${target} --since ${target} --replay-of ${head} --no-typecheck`,
    ]);
    const parent = git(root, ["rev-parse", `${head}^`]);
    assert.strictEqual(run(["prove", head, parent, "--base", base], root, step), 1);
    assert.strictEqual(run(["prove", head], root, step), 2);
  }));
