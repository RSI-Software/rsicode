import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { publishedWindowScope } from "./windowProjects.fork";

const local = EnvironmentId.make("environment:local");
const remote = EnvironmentId.make("environment:remote");
const web = ProjectId.make("project:web");
const api = ProjectId.make("project:api");

const project = (environmentId: EnvironmentId, id: ProjectId, workspaceRoot: string) =>
  ({ environmentId, id, workspaceRoot }) as unknown as EnvironmentProject;

const projects = [
  project(local, web, "/home/me/src/web"),
  project(local, api, "/home/me/src/api"),
  project(remote, web, "/srv/web"),
];

const groups = [
  {
    projectKey: "web",
    memberProjectRefs: [
      { environmentId: local, projectId: web },
      { environmentId: remote, projectId: web },
    ],
  },
  { projectKey: "api", memberProjectRefs: [{ environmentId: local, projectId: api }] },
];

const apiOnly = {
  kind: "projects",
  projects: [{ environmentId: local, projectId: api, workspaceRoot: "/home/me/src/api" }],
};

describe("publishedWindowScope", () => {
  it("publishes every project with no scope, before environments settle", () => {
    expect(
      publishedWindowScope({
        scopeKeys: [],
        groups: [],
        pendingSeed: null,
        settled: false,
        projects: [],
      }),
    ).toEqual({ kind: "all" });
  });

  it("reports each member of the scope's groups with its checkout", () => {
    expect(
      publishedWindowScope({
        scopeKeys: ["web"],
        groups,
        pendingSeed: null,
        settled: true,
        projects,
      }),
    ).toEqual({
      kind: "projects",
      projects: [
        { environmentId: local, projectId: web, workspaceRoot: "/home/me/src/web" },
        { environmentId: remote, projectId: web, workspaceRoot: "/srv/web" },
      ],
    });
  });

  it("holds a scope key or member that is unknown until every environment settles", () => {
    const loading = projects.filter((candidate) => candidate.id !== api);
    const input = { scopeKeys: ["api"], pendingSeed: null, settled: false };
    expect(publishedWindowScope({ ...input, groups: [], projects })).toBeNull();
    expect(publishedWindowScope({ ...input, groups, projects: loading })).toBeNull();
    expect(publishedWindowScope({ ...input, groups, projects })).toEqual(apiOnly);
  });

  it("leaves out members with no checkout once settled", () => {
    expect(
      publishedWindowScope({
        scopeKeys: ["api", "web"],
        groups,
        pendingSeed: null,
        settled: true,
        projects: [projects[1]!],
      }),
    ).toEqual(apiOnly);
  });

  it("publishes a pending seed project over the unseeded scope", () => {
    expect(
      publishedWindowScope({
        scopeKeys: [],
        groups,
        pendingSeed: { environmentId: remote, projectId: web },
        settled: true,
        projects,
      }),
    ).toEqual({
      kind: "projects",
      projects: [{ environmentId: remote, projectId: web, workspaceRoot: "/srv/web" }],
    });
  });
});
