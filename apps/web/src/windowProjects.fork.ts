// Fork-owned: each desktop window reports the projects its sidebar scope shows, so
// tools outside the app can find the window a project's work lives in
// (`apps/desktop/src/window/WindowProjectManifest.fork.ts`).
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type {
  DesktopBridge,
  DesktopWindowProjectScope,
  ScopedProjectRef,
} from "@t3tools/contracts";
import { useEffect } from "react";

import { useClientSettings } from "./hooks/useSettings";
import { useSidebarProjectGroups } from "./hooks/useSidebarProjectGroups";
import { resolveSidebarProjectScopeKeys } from "./sidebarProjectGrouping";
import { useAllEnvironmentProjectSnapshotsReady, useProjects } from "./state/entities";
import { useUiStateStore } from "./uiStateStore";
import { pendingWindowScopeSeed } from "./windowSidebarScope.fork";

interface ScopeGroup {
  readonly projectKey: string;
  readonly memberProjectRefs: ReadonlyArray<ScopedProjectRef>;
}

/**
 * The window's scope: a pending seed project, else the members of the scope's groups.
 * No scope keys show every project. `null` while a key or member is still unknown, since a
 * partial scope would turn its window away; once every environment settles, unknown
 * members are left out. A pending seed is what the window shows until the sidebar applies it.
 */
export function publishedWindowScope(input: {
  readonly scopeKeys: ReadonlyArray<string>;
  readonly groups: ReadonlyArray<ScopeGroup>;
  readonly pendingSeed: ScopedProjectRef | null;
  readonly settled: boolean;
  readonly projects: ReadonlyArray<EnvironmentProject>;
}): DesktopWindowProjectScope | null {
  const { scopeKeys, groups, pendingSeed, settled, projects } = input;
  if (pendingSeed === null && scopeKeys.length === 0) return { kind: "all" };
  const scopeGroups = scopeKeys.map((key) => groups.find((group) => group.projectKey === key));
  if (pendingSeed === null && !settled && scopeGroups.includes(undefined)) return null;
  const members =
    pendingSeed === null
      ? scopeGroups.flatMap((group) => group?.memberProjectRefs ?? [])
      : [pendingSeed];
  const projectOf = (member: ScopedProjectRef) =>
    projects.find(
      (project) =>
        project.environmentId === member.environmentId && project.id === member.projectId,
    );
  if (!settled && members.some((member) => projectOf(member) === undefined)) return null;
  const seen = new Set<string>();
  const shown = members.flatMap((member) => {
    const project = projectOf(member);
    const key = `${member.environmentId}\u0000${member.projectId}`;
    if (project === undefined || seen.has(key)) return [];
    seen.add(key);
    return [
      {
        environmentId: member.environmentId,
        projectId: member.projectId,
        workspaceRoot: project.workspaceRoot,
      },
    ];
  });
  return { kind: "projects", projects: shown };
}

/**
 * Publishes this window's scope whenever it changes; a no-op off desktop. Reads the
 * window's own scope keys, which hold with or without the sidebar mounted.
 */
function usePublishWindowProjectsFork(
  bridge: DesktopBridge | undefined = window.desktopBridge,
): void {
  const storedKeys = useUiStateStore((store) => store.sidebarProjectScopeKeys);
  const groups = useSidebarProjectGroups();
  const settings = useClientSettings(selectProjectGroupingSettings);
  const settled = useAllEnvironmentProjectSnapshotsReady();
  const projects = useProjects();
  // Read on each change of the inputs: the seed only ever goes from pending to
  // applied, and applying it changes the scope keys.
  const pendingSeed = pendingWindowScopeSeed();
  const scopeKeys = resolveSidebarProjectScopeKeys({
    groups,
    keys: storedKeys,
    settings,
    canClearMissingScope: settled,
  });
  // Keyed by content, so a project update that changes no checkout never republishes.
  const payload = (() => {
    const scope = publishedWindowScope({ scopeKeys, groups, pendingSeed, settled, projects });
    return scope === null ? null : JSON.stringify(scope);
  })();
  const windowId = bridge?.windowId;
  const publish = bridge?.publishWindowProjects;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the window's project scope to the desktop main process over IPC.
  useEffect(() => {
    if (payload === null || windowId === undefined || publish === undefined) return;
    void publish({ windowId, scope: JSON.parse(payload) as DesktopWindowProjectScope }).catch(
      () => undefined,
    );
  }, [payload, publish, windowId]);
}

/** Mounts the publisher in the root route. */
export function WindowProjectsPublishFork(): null {
  usePublishWindowProjectsFork();
  return null;
}
