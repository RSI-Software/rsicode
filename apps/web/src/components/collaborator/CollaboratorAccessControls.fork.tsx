// Fork-only (colleague-collab): one person's access and Stop sharing. The thread's Collaborators
// panel and the Share dialog both render it, so the two lists read and act the same way.
import type { CollaboratorAccessFork, ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { ACCESS, setAccessCommand } from "./collaboratorAccess.fork";
import { unshareThreadCommand } from "./colleagueShare.fork";

export function CollaboratorAccessControlsFork({
  threadRef,
  collaborator,
  disabled = false,
  onStopped,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly collaborator: {
    readonly subject: string;
    readonly name: string;
    readonly access: CollaboratorAccessFork;
  };
  readonly disabled?: boolean;
  readonly onStopped?: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const setAccess = useAtomCommand(setAccessCommand);
  const unshare = useAtomCommand(unshareThreadCommand);
  const [busy, setBusy] = useState(false);
  const { environmentId, threadId } = threadRef;
  const { subject, name } = collaborator;

  const changeAccess = async (access: CollaboratorAccessFork) => {
    setBusy(true);
    await setAccess({ environmentId, input: { threadId, subject, access } });
    setBusy(false);
  };

  const stopSharing = async () => {
    setBusy(true);
    const result = await unshare({ environmentId, input: { threadId, subject } });
    setBusy(false);
    if (result._tag === "Success") onStopped?.();
  };

  return (
    <div className="flex flex-wrap items-center gap-1">
      <Select
        value={collaborator.access}
        disabled={disabled || busy}
        onValueChange={(next) => {
          if (next === "send" || next === "approve") void changeAccess(next);
        }}
      >
        <SelectTrigger size="xs" aria-label={gt`${{ name }}'s access`} className="w-auto">
          <SelectValue>
            {(selected: CollaboratorAccessFork) => messages(ACCESS[selected].label)}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup align="end" alignItemWithTrigger={false} matchTriggerWidth={false}>
          {(["approve", "send"] as const).map((access) => (
            <SelectItem key={access} value={access}>
              <span className="flex flex-col py-0.5">
                <span>{messages(ACCESS[access].label)}</span>
                <span className="text-muted-foreground text-xs">
                  {messages(ACCESS[access].detail)}
                </span>
              </span>
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      <Button
        size="xs"
        variant="ghost-destructive"
        disabled={disabled || busy}
        aria-label={gt`Stop sharing with ${{ name }}`}
        onClick={() => void stopSharing()}
      >
        {gt`Stop sharing`}
      </Button>
    </div>
  );
}
