import type { DesktopServerModeStateFork } from "@t3tools/contracts";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { m } from "~/i18n/messages";
import { T, useGT } from "gt-react";
import { useEffect, useState } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

function useServerModeStateFork() {
  const bridge = window.desktopBridge?.serverModeFork;
  const [state, setState] = useState<DesktopServerModeStateFork | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the desktop process's saved mode once
  useEffect(() => {
    void bridge?.get().then(setState);
  }, [bridge]);
  return { bridge, state };
}

/** The service runs without the app's Tailscale Serve settings, so that control is unavailable. */
export function useTailscaleManagedFork(
  endpoint: { readonly status: string } | null,
  remoteClientsDenial: string | undefined,
): string | undefined {
  const gt = useGT();
  const { state } = useServerModeStateFork();
  if (state?.mode === "service" && state.error === null) {
    return gt`Not available with the background service.`;
  }
  return endpoint?.status === "available" ? undefined : remoteClientsDenial;
}

// Replaces upstream's local-environment switch: the desktop always runs this machine's server,
// in the app or as the background service. Changing it relaunches the app.
export function ServerModeSettingFork() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const { bridge, state } = useServerModeStateFork();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!bridge || !state) return null;
  const enabled = state.mode === "service";

  const applyChange = async () => {
    setIsUpdating(true);
    setError(null);
    try {
      await bridge.set(enabled ? "app" : "service");
    } catch (cause) {
      setError(
        cause instanceof Error
          ? (thrownErrorMessage(cause, m) ?? cause.message)
          : gt`Couldn't change this setting.`,
      );
      setIsUpdating(false);
    }
  };

  return (
    <>
      <SettingsRow
        {...searchableSetting("local-environment")}
        description={gt`Agents keep running after you close the app.`}
        status={
          state.error ? (
            <span className="text-destructive">
              {gt`The background service didn't start, so the app runs the server: ${state.error}`}
            </span>
          ) : null
        }
        control={
          <Switch
            checked={enabled}
            disabled={isUpdating}
            onCheckedChange={() => setConfirmOpen(true)}
            aria-label={gt`Background service`}
          />
        }
      />
      <AlertDialog
        open={confirmOpen}
        onOpenChange={(open) => {
          if (isUpdating) return;
          setConfirmOpen(open);
          if (!open) setError(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Restart the app?`}</AlertDialogTitle>
            <AlertDialogDescription>
              <T>Agents and terminals running now will stop.</T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          {error ? <p className="px-6 pb-4 text-sm text-destructive">{error}</p> : null}
          <AlertDialogFooter>
            <AlertDialogClose disabled={isUpdating} render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button disabled={isUpdating} onClick={() => void applyChange()}>
              {isUpdating ? (
                <>
                  <Spinner size="sm" />
                  <T>Restarting…</T>
                </>
              ) : (
                gt`Restart`
              )}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
