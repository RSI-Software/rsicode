// Fork-only (colleague-collab): a colleague invite pasted into Add environment.
import { Atom, AsyncResult } from "effect/reactivity";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { useState } from "react";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import { render, stubGlobal } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";

const connectPairing = vi.hoisted(() =>
  vi.fn<(input: unknown) => Promise<AtomCommandResult<void, Error>>>(async () =>
    AsyncResult.success(undefined),
  ),
);

vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) => command) as never,
}));
vi.mock(import("~/connection/onboarding"), async (original) => ({
  ...(await original()),
  connectPairing: connectPairing as never,
}));
vi.mock(import("~/confirmDialog"), async (original) => ({
  ...(await original()),
  requestConfirmDialog: (async () => true) as never,
}));
vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: [],
    isPending: false,
    error: null,
    refresh: () => {},
  })) as never,
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useRelayEnvironmentDiscovery: (() => ({ environments: new Map() })) as never,
}));
vi.mock(import("~/state/server"), async (original) => ({
  ...(await original()),
  primaryServerKeybindingsAtom: Atom.make([]) as never,
}));

import { AddEnvironmentDialog } from "./AddEnvironmentDialog";

function Owner() {
  const [open, setOpen] = useState(true);
  const [error, setError] = useState<string | null>(null);
  return (
    <AppAtomRegistryProvider>
      <AddEnvironmentDialog
        open={open}
        prefill={null}
        routeTarget={null}
        error={error}
        savedEnvironments={[]}
        onOpenChange={setOpen}
        onErrorChange={setError}
      />
    </AppAtomRegistryProvider>
  );
}

// Before: Add environment ran the upstream pairing on the pasted link too, spending the invite.
it("pairs a pasted colleague invite once, even when Add environment is pressed", async () => {
  using _bridge = stubGlobal("desktopBridge", {});
  connectPairing.mockImplementationOnce(() => new Promise(() => {}));
  await using _screen = await render(<Owner />);

  await userEvent.fill(
    page.getByPlaceholder("backend.example.com"),
    "http://host.test:8534/pair?colleague=abc&from=Sam#token=K7M2Q9R4T6WX",
  );
  await vi.waitFor(() => expect(connectPairing).toHaveBeenCalledOnce());
  await userEvent.click(page.getByRole("dialog").getByRole("button", { name: "Add environment" }));

  expect(connectPairing).toHaveBeenCalledOnce();
});
