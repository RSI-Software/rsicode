// Fork-only (colleague-collab): a colleague invite whose link names nobody asks what to call its
// host, so they are saved under a name the user gives instead of their machine's label.
import { useAtomValue } from "@effect/atom-react";
import { CollaboratorNameFork } from "@t3tools/contracts/collaborator.fork";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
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
import { Input } from "../ui/input";

interface NameRequest {
  readonly id: number;
  readonly question: string;
  readonly answer: (name: string | undefined) => void;
}

const requestAtom = Atom.make<NameRequest | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("colleague-name:request"),
);
const isName = Schema.is(CollaboratorNameFork);
let asked = 0;

/** Asks the question with a name field; undefined when the user cancels. */
export const requestColleagueNameFork = (question: string) =>
  new Promise<string | undefined>((resolve) => {
    appAtomRegistry.get(requestAtom)?.answer(undefined);
    appAtomRegistry.set(requestAtom, { id: ++asked, question, answer: resolve });
  });

export function ColleagueNameDialogHostFork() {
  const request = useAtomValue(requestAtom);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a host leaving answers its open request, so the link waiting on it moves on.
  useEffect(
    () => () => {
      appAtomRegistry.get(requestAtom)?.answer(undefined);
      appAtomRegistry.set(requestAtom, null);
    },
    [],
  );
  return request === null ? null : <ColleagueNameDialog key={request.id} request={request} />;
}

function ColleagueNameDialog({ request }: { readonly request: NameRequest }) {
  const gt = useGT();
  const [name, setName] = useState("");
  const trimmed = name.trim();
  const close = (answer?: string) => {
    appAtomRegistry.set(requestAtom, null);
    request.answer(answer);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="max-w-md">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (isName(trimmed)) close(trimmed);
          }}
        >
          <DialogHeader>
            <DialogTitle>{gt`Name this colleague`}</DialogTitle>
            <DialogDescription>{request.question}</DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <Input
              autoFocus
              aria-label={gt`Colleague name`}
              placeholder={gt`Name`}
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
            />
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => close()}>
              {gt`Cancel`}
            </Button>
            <Button type="submit" disabled={!isName(trimmed)}>
              {gt`Save`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
