import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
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
  inboxThreadsFork,
  teamInboxAvailableFork,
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

it("My inbox drops team-only threads; Team keeps team projects and their pinned folders; a colleague's keeps theirs", () => {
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

  expect(ids(inboxProjectKeysFork("mine", null, projects))).toBeNull();
  expect(ids(inboxProjectKeysFork("team", null, projects))).toEqual(["mine-team", "alex-team"]);
  expect(ids(inboxProjectKeysFork(alex, null, projects))).toEqual(["alex", "alex-team"]);
  const scoped = new Set([scopedProjectKey(scopeProjectRef(alex, ProjectId.make("alex")))]);
  expect(ids(inboxProjectKeysFork(alex, scoped, projects))).toEqual(["alex"]);

  const folder = (environmentId: EnvironmentId, projectId: string, pinned = true) => ({
    pinned,
    archived: false,
    memberProjectRefs: [{ environmentId, projectId }],
  });
  const { keepEmptyFolders } = inboxEmptyFoldersFork(
    "team",
    inboxProjectKeysFork("team", null, projects),
    false,
  );
  expect(keepEmptyFolders?.(folder(mine, "mine"))).toBe(false);
  expect(keepEmptyFolders?.(folder(mine, "mine-team"))).toBe(true);
  expect(keepEmptyFolders?.(folder(mine, "mine-team", false))).toBe(false);

  const threads = [{ title: "share" }, { title: "team only", collaboratorViaTeamFork: true }];
  expect(inboxThreadsFork("mine", threads).map((t) => t.title)).toEqual(["share"]);
  expect(inboxThreadsFork("team", threads)).toBe(threads);
  expect(inboxThreadsFork(alex, threads)).toBe(threads);
});

it("Team stays offered while a team project exists", () => {
  expect(teamInboxAvailableFork(0, [{}, { teamFork: true }])).toBe(true);
  expect(teamInboxAvailableFork(1, [])).toBe(true);
  expect(teamInboxAvailableFork(0, [{ teamFork: false }])).toBe(false);
});
