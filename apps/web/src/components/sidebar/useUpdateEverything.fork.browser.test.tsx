import type { EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

// The colleague's machine is reachable and has a provider update, so base lists it in both parts.
vi.mock(import("../../state/environments"), () => ({
  useEnvironments: (() => ({
    environments: [
      { environmentId: "mine", label: "Studio", phase: "disconnected", enabled: false },
      { environmentId: "colleague", label: "Alex · laptop", phase: "connected", enabled: true },
    ].map(({ phase, enabled, ...environment }) => ({
      ...environment,
      serverConfig: null,
      connection: { phase, error: null },
      entry: { enabled },
    })),
  })) as never,
  useProviderUpdateCandidates: () =>
    new Map([
      [
        "colleague" as EnvironmentId,
        [
          {
            instanceId: "codex",
            driver: "codex",
            enabled: true,
            installed: true,
            version: "1.0.0",
            status: "ready",
            auth: { status: "authenticated" },
            checkedAt: "2026-10-21T00:00:00.000Z",
            models: [],
            slashCommands: [],
            skills: [],
            versionAdvisory: {
              status: "behind_latest",
              currentVersion: "1.0.0",
              latestVersion: "1.1.0",
              updateCommand: "npm install -g @openai/codex",
              canUpdate: true,
              checkedAt: "2026-10-21T00:00:00.000Z",
              message: "Update available.",
            },
          } as never,
        ],
      ],
    ]),
}));
// A share link's session is the simplest way to mark the machine a colleague's; the scope mock
// below stands in for a pairing that can manage its providers.
vi.mock(import("../../state/presentation"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentSummaries: {
      ...actual.environmentSummaries,
      identitiesAtom: Atom.make([
        { environmentId: "colleague" as EnvironmentId, label: "Alex · laptop" },
      ]),
    },
  };
});
vi.mock(import("../../state/session"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentSession: {
      ...actual.environmentSession,
      sessionStateValueAtom: () => Atom.make({ authenticated: true, collaboratorFork: true }),
    } as never,
    useEnvironmentsWithScope: (environments) =>
      new Set(environments.map(({ environmentId }) => environmentId)),
  };
});

import { useUpdateEverything } from "./useUpdateEverything";

it("leaves a colleague's machine out of Update everything", async () => {
  let result: ReturnType<typeof useUpdateEverything> | undefined;
  function Probe() {
    result = useUpdateEverything(null);
    return null;
  }
  await using _screen = await render(<Probe />);

  expect(result?.rows.map((row) => [row.label, row.skipped, row.providers])).toEqual([
    ["Studio", "turned off", []],
  ]);
  expect(result?.machines.map((machine) => machine.environmentId)).toEqual(["mine"]);
});
