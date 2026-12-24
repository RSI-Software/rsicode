import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { threadTriagePermitted } from "~/state/use-orchestration-command";
import { DraftId } from "~/composerDraftStore";
import { permitSharedUploadFork, readSendPermittedFork } from "./collaboratorAccess.fork";
import {
  allSettledScopesFork,
  closeColleagueInboxFork,
  colleagueInboxAtom,
  inboxProjectKeysFork,
  inboxEmptyFoldersFork,
  inboxListsDraftFork,
  inboxListsThreadFork,
  inboxPinsFork,
  inboxSearchScopeFork,
  type InboxViewFork,
  provideColleaguePeopleFork,
  sharedInboxAvailableFork,
  teamProjectKeysFork,
} from "./colleagueInboxState.fork";
import { readEnvironmentScopeDenied } from "~/state/session";

// A thread's id names its access here; "not-shared" has no thread.
vi.mock("~/state/entities", async (original) => ({
  ...(await original<typeof import("~/state/entities")>()),
  readThreadShell: (ref: { threadId: string }) =>
    ref.threadId === "not-shared" ? null : { collaboratorFork: ref.threadId },
}));

it("browsing a colleague's inbox denies operate on each of their machines only, except a shared thread's send and one upload for it, even with no session there (offline), until it closes", () => {
  const alex = EnvironmentId.make("alex");
  const laptop = EnvironmentId.make("alex-laptop");
  const mine = EnvironmentId.make("mine");
  const machine = (environmentId: EnvironmentId) => ({
    subject: "alex",
    name: "Alex",
    environmentId,
    url: "",
    savedAt: "",
    threadIds: [],
    server: mine,
    listings: [{ server: mine, subject: "alex" }],
  });
  provideColleaguePeopleFork(
    Atom.make([
      {
        key: alex,
        name: "Alex",
        githubLogin: undefined,
        machines: [machine(alex), machine(laptop)],
      },
    ]),
  );
  expect(threadTriagePermitted(alex)).toBe(true);

  appAtomRegistry.set(colleagueInboxAtom, alex);
  expect(threadTriagePermitted(alex)).toBe(false);
  expect(threadTriagePermitted(laptop)).toBe(false);
  expect(threadTriagePermitted(mine)).toBe(true);
  expect(readEnvironmentScopeDenied(alex, AuthOrchestrationReadScope)).toBe(false);
  expect(readSendPermittedFork(alex, { collaboratorFork: "send" })).toBe(true);
  expect(readSendPermittedFork(alex, { collaboratorFork: "approve" })).toBe(true);
  expect(readSendPermittedFork(alex, { collaboratorFork: "frozen" })).toBe(false);
  expect(readSendPermittedFork(alex, {})).toBe(false);
  const denied = () => readEnvironmentScopeDenied(alex, AuthOrchestrationOperateScope);
  const upload = (environmentId: EnvironmentId, threadId: string) =>
    permitSharedUploadFork({
      environmentId: alex,
      draftTarget: { environmentId, threadId: ThreadId.make(threadId) },
    });
  for (const shared of ["send", "approve"]) {
    upload(alex, shared);
    expect(denied()).toBe(false);
    expect(denied()).toBe(true);
  }
  for (const other of ["read", "frozen", "not-shared"]) {
    upload(alex, other);
    expect(denied()).toBe(true);
  }
  upload(mine, "send");
  expect(denied()).toBe(true);
  permitSharedUploadFork({ environmentId: alex, draftTarget: DraftId.make("draft") });
  expect(denied()).toBe(true);

  closeColleagueInboxFork(mine);
  expect(denied()).toBe(true);
  // Their machine I browse from goes; another of theirs stays, so the inbox moves to it.
  closeColleagueInboxFork(alex, laptop);
  expect(threadTriagePermitted(laptop)).toBe(false);
  closeColleagueInboxFork(laptop);
  expect(threadTriagePermitted(alex)).toBe(true);
  expect(threadTriagePermitted(laptop)).toBe(true);
});

it("My inbox drops team-only threads; Shared keeps hand shares either way and no empty folders; All keeps team projects and shares, either way; a colleague's keeps theirs", () => {
  const alex = EnvironmentId.make("alex");
  const mine = EnvironmentId.make("mine");
  const project = (environmentId: EnvironmentId, id: string, teamFork?: true) => ({
    environmentId,
    id: ProjectId.make(id),
    ...(teamFork && { teamFork }),
  });
  const laptop = EnvironmentId.make("alex-laptop");
  const projects = [
    project(mine, "mine"),
    project(mine, "mine-team", true),
    project(alex, "alex"),
    project(alex, "alex-team", true),
    project(laptop, "lap"),
    project(EnvironmentId.make("guest"), "guest"),
  ];
  const ids = (keys: ReadonlySet<string> | null) =>
    keys &&
    projects.flatMap((p) =>
      keys.has(scopedProjectKey(scopeProjectRef(p.environmentId, p.id))) ? [p.id] : [],
    );

  const browsed = new Set([alex, laptop]);
  expect(ids(inboxProjectKeysFork(new Set(), null, projects))).toBeNull();
  expect(ids(inboxProjectKeysFork(browsed, null, projects))).toEqual(["alex", "alex-team", "lap"]);
  const scoped = new Set([scopedProjectKey(scopeProjectRef(alex, ProjectId.make("alex")))]);
  expect(ids(inboxProjectKeysFork(browsed, scoped, projects))).toEqual(["alex"]);

  const folder = (environmentId: EnvironmentId, projectId: string, pinned = true) => ({
    pinned,
    archived: false,
    memberProjectRefs: [{ environmentId, projectId }],
  });
  const team = teamProjectKeysFork(projects);
  const { keepEmptyFolders } = inboxEmptyFoldersFork(
    alex,
    inboxProjectKeysFork(browsed, null, projects),
    false,
    team,
  );
  expect(keepEmptyFolders?.(folder(mine, "mine"))).toBe(false);
  expect(keepEmptyFolders?.(folder(alex, "alex"))).toBe(true);
  expect(keepEmptyFolders?.(folder(alex, "alex", false))).toBe(false);
  expect(
    inboxEmptyFoldersFork("shared", null, true, team).keepEmptyFolders?.(folder(mine, "mine-team")),
  ).toBe(false);
  expect(inboxEmptyFoldersFork("mine", null, false, team)).toEqual({});
  const allFolders = inboxEmptyFoldersFork("all", null, false, team).keepEmptyFolders;
  expect(allFolders?.(folder(mine, "mine"))).toBe(false);
  expect(allFolders?.(folder(mine, "mine-team"))).toBe(true);
  // All pages older settled history from Team projects only, within the project scope.
  expect(allSettledScopesFork([{ environmentId: mine, projectIds: null }], projects)).toEqual([
    { environmentId: mine, projectIds: ["mine-team"] },
  ]);
  expect(
    allSettledScopesFork([{ environmentId: mine, projectIds: [ProjectId.make("mine")] }], projects),
  ).toEqual([]);

  const thread = (title: string, projectId: string, more: object = {}) => ({
    title,
    environmentId: projectId.startsWith("alex") ? alex : mine,
    projectId: ProjectId.make(projectId),
    ...more,
  });
  const threads = [
    thread("mine", "mine"),
    thread("mine team", "mine-team"),
    thread("shared out", "mine-shared"),
    thread("shared in", "alex", { collaboratorFork: "send" }),
    thread("frozen", "alex", { collaboratorFork: "frozen" }),
    thread("team only", "alex-team", {
      collaboratorFork: "approve",
      collaboratorViaTeamFork: true,
    }),
  ];
  const sharedOut = (t: (typeof threads)[number]) => t.title === "shared out";
  let left = "";
  const leaving = (t: (typeof threads)[number]) => t.title === left;
  const titles = (view: InboxViewFork) => {
    const lists = inboxListsThreadFork(view, sharedOut, team, leaving);
    return lists === undefined ? undefined : threads.filter(lists).map((t) => t.title);
  };
  expect(titles("mine")).toEqual(["mine", "mine team", "shared out", "shared in", "frozen"]);
  expect(titles("shared")).toEqual(["shared out", "shared in"]);
  expect(titles("all")).toEqual(["mine team", "shared out", "shared in", "frozen", "team only"]);
  expect(titles(alex)).toBeUndefined();
  // A leave its offline host has not heard yet still leaves my lists; theirs keeps it to undo.
  left = "shared in";
  expect(titles("mine")).toEqual(["mine", "mine team", "shared out", "frozen"]);
  expect(titles("shared")).toEqual(["shared out"]);
  expect(titles("all")).toContain("shared in");
  left = "";
  // My pins order My inbox alone.
  const pinned = [{ pinnedAt: "2026-01-01T00:00:00.000Z", pinOrderKey: "a0" }];
  expect(inboxPinsFork("mine", pinned)).toBe(pinned);
  expect(inboxPinsFork("shared", pinned)).toEqual([{ pinnedAt: null, pinOrderKey: null }]);
  // All searches only what it lists, so private titles never fill the server's older-title batch.
  const listedInAll = threads.filter(inboxListsThreadFork("all", sharedOut, team, leaving)!);
  expect(inboxSearchScopeFork(false, "all", projects, listedInAll)).toEqual({
    projectIdsByEnvironment: {
      [alex]: ["alex", "alex-team"],
      [mine]: ["mine-shared", "mine-team"],
    },
  });
  expect(inboxSearchScopeFork(false, "mine", projects, listedInAll)).toEqual({});
  expect(inboxSearchScopeFork(true, "all", projects, listedInAll)).toEqual({});

  const drafts = [thread("draft", "mine"), thread("team draft", "mine-team")];
  const draftTitles = (view: InboxViewFork) =>
    drafts.filter(inboxListsDraftFork(view, team, null)).map((d) => d.title);
  expect(draftTitles("mine")).toEqual(["draft", "team draft"]);
  expect(draftTitles("shared")).toEqual([]);
  expect(draftTitles("all")).toEqual(["team draft"]);
  // Browsing a colleague lists only drafts in their machines' projects.
  const browsedDrafts = [...drafts, thread("alex draft", "alex-team")];
  const browsing = inboxProjectKeysFork(browsed, null, projects);
  expect(
    browsedDrafts.filter(inboxListsDraftFork("mine", team, browsing)).map((d) => d.title),
  ).toEqual(["alex draft"]);
});

it("Shared stays offered while a team project or a guest-link share exists", () => {
  expect(sharedInboxAvailableFork(0, 0, [{}, { teamFork: true }])).toBe(true);
  expect(sharedInboxAvailableFork(1, 0, [])).toBe(true);
  expect(sharedInboxAvailableFork(0, 1, [])).toBe(true);
  expect(sharedInboxAvailableFork(0, 0, [{ teamFork: false }])).toBe(false);
});
