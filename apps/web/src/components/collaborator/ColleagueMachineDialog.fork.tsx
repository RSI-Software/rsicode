// Fork-only (colleague-collab): when several of my machines could keep a colleague being saved,
// the save asks which one instead of guessing.
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Atom from "effect/reactivity/Atom";
import { useGT } from "gt-react";
import { useEffect } from "react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useEnvironment } from "~/state/environments";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";

interface MachineRequest {
  readonly options: ReadonlyArray<EnvironmentId>;
  readonly answer: (machine: EnvironmentId | undefined) => void;
}

const requestAtom = Atom.make<MachineRequest | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("colleague-machine:request"),
);

const answer = (machine?: EnvironmentId) => {
  const request = appAtomRegistry.get(requestAtom);
  appAtomRegistry.set(requestAtom, null);
  request?.answer(machine);
};

/** Asks which machine keeps the colleague; undefined when the user cancels. */
export const requestColleagueMachineFork = (options: ReadonlyArray<EnvironmentId>) =>
  new Promise<EnvironmentId | undefined>((resolve) => {
    answer();
    appAtomRegistry.set(requestAtom, { options, answer: resolve });
  });

export function ColleagueMachineDialogHostFork() {
  const gt = useGT();
  const request = useAtomValue(requestAtom);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a host leaving answers its open request, so the save waiting on it moves on.
  useEffect(() => () => answer(), []);
  if (request === null) return null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) answer();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{gt("Which machine keeps this colleague?")}</DialogTitle>
          <DialogDescription>
            {gt(
              "Several of your machines can keep colleagues. New ones are saved on the one you pick.",
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-2">
            {request.options.map((machine) => (
              <MachineButton key={machine} machine={machine} />
            ))}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={() => answer()}>
            {gt("Cancel")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function MachineButton({ machine }: { readonly machine: EnvironmentId }) {
  const label = useEnvironment(machine)?.label ?? machine;
  return (
    <Button variant="outline" onClick={() => answer(machine)}>
      {label}
    </Button>
  );
}
