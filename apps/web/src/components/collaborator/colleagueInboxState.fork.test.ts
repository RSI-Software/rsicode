import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentId,
  ProjectId,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { threadTriagePermitted } from "~/state/use-orchestration-command";
import { readSendPermittedFork } from "./collaboratorAccess.fork";
import {
  closeColleagueInboxFork,
  colleagueInboxAtom,
  inboxProjectKeysFork,
  inboxThreadsFork,
} from "./colleagueInboxState.fork";
import { readEnvironmentScopeDenied } from "~/state/session";

it("browsing a colleague's inbox denies operate on their environment only, except a shared thread's send, even with no session there (offline), until it closes", () => {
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

  closeColleagueInboxFork(mine);
  expect(readEnvironmentScopeDenied(alex, AuthOrchestrationOperateScope)).toBe(true);
  closeColleagueInboxFork(alex);
  expect(threadTriagePermitted(alex)).toBe(true);
});

it("My inbox drops team-only threads; Team keeps team projects; a colleague's keeps theirs", () => {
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

  const threads = [{ title: "share" }, { title: "team only", collaboratorViaTeamFork: true }];
  expect(inboxThreadsFork("mine", threads).map((t) => t.title)).toEqual(["share"]);
  expect(inboxThreadsFork("team", threads)).toBe(threads);
  expect(inboxThreadsFork(alex, threads)).toBe(threads);
});
