import type { ServerConfig } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { vi } from "vite-plus/test";

import { npmReleaseAtom } from "./npmRelease";
import { serverEnvironment } from "./server";

vi.mock("./server", () => ({
  serverEnvironment: { npmRelease: vi.fn(), configValueAtom: vi.fn() },
}));
vi.mock("./presentation", () => ({
  environmentSummaries: { connectedEnvironmentIdsAtom: Atom.make(["stock", "rsi"]) },
}));
vi.mock("./primaryEnvironment", () => ({ primaryEnvironmentIdAtom: Atom.make(null) }));

// A stock server ignores `forkRelease` and answers upstream's npm release.
const capabilities: Record<string, ServerConfig["environment"]["capabilities"]> = {
  stock: { repositoryIdentity: true, npmReleaseLookup: true },
  rsi: { repositoryIdentity: true, npmReleaseLookup: true, releaseLookupFork: true },
};

it.effect("with no primary, asks a connected RSI server, never a stock one", () =>
  Effect.gen(function* () {
    vi.mocked(serverEnvironment.configValueAtom).mockImplementation((id) =>
      Atom.make({ environment: { capabilities: capabilities[id ?? ""] } } as ServerConfig),
    );
    vi.mocked(serverEnvironment.npmRelease).mockImplementation(({ environmentId }) =>
      Atom.make(AsyncResult.success({ version: environmentId })),
    );
    const registry = AtomRegistry.make();
    const release = npmReleaseAtom("latest");
    const unmount = registry.mount(release);
    try {
      expect(
        yield* AtomRegistry.getResult(registry, release, { suspendOnWaiting: true }),
      ).toMatchObject({ version: "rsi" });
    } finally {
      unmount();
      registry.dispose();
    }
  }),
);
