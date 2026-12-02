import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { threadTriagePermitted } from "~/state/use-orchestration-command";
import { DraftId } from "~/composerDraftStore";
import { permitSharedUploadFork, readSendPermittedFork } from "./collaboratorAccess.fork";
import {
  closeColleagueInboxFork,
  colleagueInboxAtom,
  inboxProjectKeysFork,
  inboxEmptyFoldersFork,
  inboxListsThreadFork,
  type InboxViewFork,
  provideColleaguePeopleFork,
  sharedInboxAvailableFork,
} from "./colleagueInboxState.fork";
import { readEnvironmentScopeDenied } from "~/state/session";

// A thread's id names its access here; "not-shared" has no thread.
vi.mock("~/state/entities", async (original) => ({
  ...(await original<typeof import("~/state/entities")>()),
  readThreadShell: (ref: { threadId: string }) =>
    ref.threadId === "not-shared" ? null : { collaboratorFork: ref.threadId },
}));

it("browsing a colleague's inbox denies operate on their environment only, except a shared thread's send and one upload for it, even with no session there (offline), until it closes", () => {
  const alex = EnvironmentId.make("alex");
  const mine = EnvironmentId.make("mine");
  expect(threadTriagePermitted(alex)).toBe(true);

  appAtomRegistry.set(colleagueInboxAtom, alex);
  expect(threadTriagePermitted(alex)).toBe(false);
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
  expect(readEnvironmentScopeDenied(alex, AuthOrchestrationOperateScope)).toBe(true);
  closeColleagueInboxFork(alex);
  expect(threadTriagePermitted(alex)).toBe(true);
});

it("browsing a colleague's inbox from either machine of theirs denies operate on both", () => {
  const alex = EnvironmentId.make("alex");
  const laptop = EnvironmentId.make("alex-laptop");
  const machine = (environmentId: EnvironmentId) => ({
    subject: "alex",
    name: "Alex",
    environmentId,
    url: "",
    savedAt: "",
    threadIds: [],
    server: EnvironmentId.make("mine"),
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
  appAtomRegistry.set(colleagueInboxAtom, laptop);
  expect(threadTriagePermitted(alex)).toBe(false);
  expect(threadTriagePermitted(laptop)).toBe(false);
  closeColleagueInboxFork(laptop);
  expect(threadTriagePermitted(alex)).toBe(true);
});

it("My inbox drops team-only threads; Shared keeps hand shares either way and no empty folders; All keeps everything; a colleague's keeps theirs", () => {
  const alex = EnvironmentId.make("alex");
  const mine = EnvironmentId.make("mine");
  const project = (environmentId: EnvironmentId, id: string, teamFork?: true) => ({
    environmentId,
    id: ProjectId.make(id),
    ...(teamFork && { teamFork }),
  });
  const projects = [
    project(mine, "mine"),
    project(mine, "mine-team", true),
    project(alex, "alex"),
    project(alex, "alex-team", true),
    project(EnvironmentId.make("guest"), "guest"),
  ];
  const ids = (keys: ReadonlySet<string> | null) =>
    keys &&
    projects.flatMap((p) =>
      keys.has(scopedProjectKey(scopeProjectRef(p.environmentId, p.id))) ? [p.id] : [],
    );

  const browsed = new Set([alex]);
  expect(ids(inboxProjectKeysFork(new Set(), null, projects))).toBeNull();
  expect(ids(inboxProjectKeysFork(browsed, null, projects))).toEqual(["alex", "alex-team"]);
  const scoped = new Set([scopedProjectKey(scopeProjectRef(alex, ProjectId.make("alex")))]);
  expect(ids(inboxProjectKeysFork(browsed, scoped, projects))).toEqual(["alex"]);
  // A colleague with two machines: both machines' projects.
  const laptop = EnvironmentId.make("alex-laptop");
  const both = inboxProjectKeysFork(new Set([alex, laptop]), null, [
    ...projects,
    project(laptop, "lap"),
  ]);
  expect(both?.has(scopedProjectKey(scopeProjectRef(laptop, ProjectId.make("lap"))))).toBe(true);
  expect(ids(both)).toEqual(["alex", "alex-team"]);

  const folder = (environmentId: EnvironmentId, projectId: string, pinned = true) => ({
    pinned,
    archived: false,
    memberProjectRefs: [{ environmentId, projectId }],
  });
  const { keepEmptyFolders } = inboxEmptyFoldersFork(
    alex,
    inboxProjectKeysFork(browsed, null, projects),
    false,
  );
  expect(keepEmptyFolders?.(folder(mine, "mine"))).toBe(false);
  expect(keepEmptyFolders?.(folder(alex, "alex"))).toBe(true);
  expect(keepEmptyFolders?.(folder(alex, "alex", false))).toBe(false);
  expect(inboxEmptyFoldersFork("shared", null, true).keepEmptyFolders?.(folder(mine, "mine"))).toBe(
    false,
  );
  expect(inboxEmptyFoldersFork("all", null, false)).toEqual({});

  const threads = [
    { title: "mine" },
    { title: "shared out" },
    { title: "shared in", collaboratorFork: "send" },
    { title: "frozen", collaboratorFork: "frozen" },
    { title: "team only", collaboratorFork: "approve", collaboratorViaTeamFork: true },
  ];
  const sharedOut = (thread: (typeof threads)[number]) => thread.title === "shared out";
  const titles = (view: InboxViewFork) => {
    const lists = inboxListsThreadFork(view, sharedOut);
    return lists === undefined ? undefined : threads.filter(lists).map((t) => t.title);
  };
  expect(titles("mine")).toEqual(["mine", "shared out", "shared in", "frozen"]);
  expect(titles("shared")).toEqual(["shared out", "shared in"]);
  expect(titles("all")).toBeUndefined();
  expect(titles(alex)).toBeUndefined();
});

it("Shared stays offered while a team project or a guest-link share exists", () => {
  expect(sharedInboxAvailableFork(0, 0, [{}, { teamFork: true }])).toBe(true);
  expect(sharedInboxAvailableFork(1, 0, [])).toBe(true);
  expect(sharedInboxAvailableFork(0, 1, [])).toBe(true);
  expect(sharedInboxAvailableFork(0, 0, [{ teamFork: false }])).toBe(false);
});
