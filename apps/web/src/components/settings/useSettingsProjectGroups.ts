import { useMessages } from "gt-react";
import { useClientSettings } from "../../hooks/useSettings";
import { buildSidebarProjectSnapshots } from "../../sidebarProjectGrouping";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { useProjects } from "../../state/entities";
import { useAtomValue } from "@effect/atom-react"; // fork-hook: colleague-collab/own-checkouts
import { colleagueEnvironmentIdsAtomFork } from "../../state/colleagues.fork"; // fork-hook: colleague-collab/own-checkouts

export function useSettingsProjectGroups() {
  const projects = useProjects();
  // Avoid object selector identities that rebuild groups and every settings row on each write.
  const sidebarProjectGroupingMode = useClientSettings(
    (settings) => settings.sidebarProjectGroupingMode,
  );
  const sidebarProjectGroupingOverrides = useClientSettings(
    (settings) => settings.sidebarProjectGroupingOverrides,
  );
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const m = useMessages();
  const labels = new Map(environments.map((entry) => [entry.environmentId, entry.label]));
  return buildSidebarProjectSnapshots(
    {
      projects,
      settings: { sidebarProjectGroupingMode, sidebarProjectGroupingOverrides },
      primaryEnvironmentId,
      resolveEnvironmentLabel: (id) => labels.get(id) ?? null,
      colleagueEnvironmentIdsFork: useAtomValue(colleagueEnvironmentIdsAtomFork), // fork-hook: colleague-collab/own-checkouts
    },
    m,
  ).sort((a, b) => a.displayName.localeCompare(b.displayName));
}
