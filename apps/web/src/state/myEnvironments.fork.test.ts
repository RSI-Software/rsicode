import { expect, it } from "vite-plus/test";

const sources = import.meta.glob<string>(
  [
    "../components/{settings,usage,workflows}/**/*.{ts,tsx}",
    "../components/{ProviderUpdatesAction,sidebar/useUpdateEverything}.{ts,tsx}",
    "../hooks/{useDefaultTheme,useSettings}.ts",
    "./usage.ts",
    "!**/*.test.{ts,tsx}",
  ],
  { query: "?raw", import: "default", eager: true },
);

/** List reads that also hold colleagues' machines; `presentationAtom(id)` reads one machine. */
const EVERYONES =
  /\b(?:useWithColleaguesFork|useEnvironmentIdentities|useConnectedEnvironmentIds|environmentServerConfigsAtom|identitiesAtom|environmentIdsAtom|connectedEnvironmentIdsAtom|catalogValueAtom)\b/;
const PRESENTATION_LISTS =
  /\benvironmentPresentations\s*\.(?:presentationsAtom|presentationsWithProvidersAtom|serverConfigsAtom|providersByEnvironmentAtom)\b/;
const holdsEveryone = (source: string) =>
  EVERYONES.test(source) ||
  (PRESENTATION_LISTS.test(source) &&
    !source.includes("myEnvironmentPresentationsFork as environmentPresentations"));

const ALLOWED: Record<string, string> = {
  "../components/settings/ConnectionsSettings.tsx": "filters by useListedEnvironmentFork",
  "../components/settings/EnvironmentsMap.tsx": "filters by useListedEnvironmentFork",
  "../components/settings/PullRequestRoutingSettings.tsx": "looks its own machines up by id",
  "../components/settings/SettingsScopeContext.tsx": "takes only the order from the catalog",
  "../components/settings/SidebarRowLayoutRow.tsx": "looks this machine's label up by id",
  "../components/usage/UsageAccessDialog.tsx": "looks a prompt's machine up by id",
  "../components/workflows/WorkflowsPage.tsx": "checks whether the asked machine is connected",
  "../components/workflows/useWorkflowEnvironmentIds.ts": "keeps ids with a config of my own",
  "../components/workflows/useWorkflowThreadOpen.ts": "checks one machine by id",
  "../hooks/useDefaultTheme.ts": "wakes on every config, then reads mine",
  "../hooks/useSettings.ts": "skips colleagues before it writes",
};

// Upstream has no colleagues, so a list it adds or rewrites holds their machines too. Before: the
// settings scope offered them as my environments, and a setting saved to all of them.
it("settings, updates, usage, and workflows read only my environments", () => {
  const everyones = Object.keys(sources).filter((path) => holdsEveryone(sources[path]!));
  expect(
    everyones.toSorted(),
    "A colleague's machine is not my environment. Read `useEnvironments()` or `myEnvironmentPresentationsFork`; allow a file here only when it never lists the extra machines.",
  ).toEqual(Object.keys(ALLOWED).toSorted());
});
