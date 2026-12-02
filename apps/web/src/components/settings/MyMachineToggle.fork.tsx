// Fork-only (colleague-collab): "This is my machine" on a link. Two machines marked on each other,
// linked full-access both ways, share one person and every colleague (`PersonSync.fork.ts`). It sits
// on the link itself, so it serves every way a link is made, and stays to undo.
import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentId, type PeerLinkSummary, WS_METHODS } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useState } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { colleaguesServedFork } from "~/state/colleagues.fork";
import { useEnvironment } from "~/state/environments";
import { useServerConfigs } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { Checkbox } from "../ui/checkbox";
import { toastManager } from "../ui/toast";

const myMachinesQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "colleagues:my-machines",
  tag: WS_METHODS.colleagueMyMachinesFork,
});
const markMineCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "colleagues:mark-mine",
  tag: WS_METHODS.colleagueMarkMineFork,
});

/** The mark for `link`, held on `environmentId`; it marks the other end back when this app can. */
export function MyMachineToggleFork({
  environmentId,
  link,
}: {
  readonly environmentId: EnvironmentId;
  readonly link: PeerLinkSummary;
}) {
  const gt = useGT();
  const configs = useServerConfigs();
  const target = link.environmentId;
  const source = useEnvironment(environmentId)?.label ?? "";
  const servedThere = colleaguesServedFork(configs, target);
  const here = useEnvironmentQuery(
    colleaguesServedFork(configs, environmentId)
      ? myMachinesQuery({ environmentId, input: {} })
      : null,
  );
  const there = useEnvironmentQuery(
    servedThere ? myMachinesQuery({ environmentId: target, input: {} }) : null,
  );
  const canMark = useAtomValue(markMineCommand.permissionAtom(environmentId));
  const canMarkThere = useAtomValue(markMineCommand.permissionAtom(target)) && servedThere;
  const markMine = useAtomCommand(markMineCommand);
  const [busy, setBusy] = useState(false);
  const mine = here.data?.includes(target) ?? false;
  // Only a full-access link can join; a mark left on a weaker one still shows, to undo.
  if (here.data === null || (!mine && link.access !== "full-access")) return null;
  const names = { source, target: link.label };
  const toggle = async (next: boolean) => {
    setBusy(true);
    const marked = await markMine({ environmentId, input: { environmentId: target, mine: next } });
    const back =
      marked._tag === "Success" && canMarkThere
        ? await markMine({ environmentId: target, input: { environmentId, mine: next } })
        : null;
    setBusy(false);
    here.refresh();
    there.refresh();
    if (marked._tag === "Success" && next && back?._tag !== "Success") {
      toastManager.add({
        type: "warning",
        title: gt("Marked {target} as yours on {source} only", names),
        description: gt(
          "On {target}, open Linked environments and mark {source} as yours too.",
          names,
        ),
      });
    }
  };
  const markedBack = there.data?.includes(environmentId) ?? null;
  return (
    <label className="flex cursor-pointer items-start gap-2.5 pt-1 text-sm has-data-disabled:cursor-default">
      <Checkbox
        checked={mine}
        disabled={busy || !canMark}
        onCheckedChange={(next) => void toggle(next)}
      />
      <span className="min-w-0 space-y-0.5">
        <span className="block text-xs font-medium text-foreground">
          {gt("{target} is my machine", names)}
        </span>
        <span className="block text-xs text-muted-foreground">
          {mine && markedBack === false
            ? gt("{target} does not mark {source} as yours yet.", names)
            : gt(
                "Marked on each other with full access both ways, both machines share your colleagues.",
              )}
        </span>
      </span>
    </label>
  );
}
