// Fork-only (colleague-collab): saved colleagues on this app's own server, and the sync that keeps
// each colleague's environment in the catalog so their shares appear live. Mounted once by
// `__root.tsx`; a server without the capability is never asked.
import {
  type AtomCommandResult,
  createEnvironmentRpcCommand,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type ColleagueFork, EnvironmentId, WS_METHODS } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { createElement, Fragment, useEffect, useRef, useState } from "react";

import { environmentCatalog } from "~/connection/catalog";
import { connectPairing } from "~/connection/onboarding";
import { connectionAtomRuntime } from "~/connection/runtime";
import { getLocalStorageItem, setLocalStorageItem } from "~/hooks/useLocalStorage";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  colleagueAttachFailuresAtomFork,
  colleaguesAtom,
  colleaguesServedFork,
} from "~/state/colleagues.fork";
import { useServerConfigs } from "~/state/entities";
import {
  readPrimaryEnvironmentId,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { environmentServerConfigsAtom } from "~/state/server";
import { readPreparedConnection } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { waitForAtomValue } from "~/state/waitForAtomValue";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { createColleagueAttacherFork } from "./colleagueAttach.fork";
import { collaboratorErrorTextFork } from "./collaboratorErrors.fork";
import { ColleagueNameDialogHostFork } from "./ColleagueNameDialog.fork";
import { ColleagueCopiesSyncFork } from "./colleagueCopy.fork";
import { closeColleagueInboxFork } from "./colleagueInboxState.fork";
import { createColleagueReconcilerFork, type KnownColleagueFork } from "./colleagueReconcile.fork";

const pairClientCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "colleagues:pair-client",
  tag: WS_METHODS.colleaguePairClientFork,
});
const inviteCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "colleagues:invite",
  tag: WS_METHODS.colleagueInviteFork,
});
const saveCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "colleagues:save",
  tag: WS_METHODS.colleagueSaveFork,
});
const connectCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "colleagues:connect",
  tag: WS_METHODS.colleagueConnectFork,
});

// The sharer's server config and session arrive after pairing; past this, the save gives up and says so.
const SHARER_TIMEOUT_MS = 15_000;
// How often a colleague whose attach failed is tried again while their server stays down.
const COLLEAGUE_RETRY_MS = 15_000;

const sharerConnected = (environmentId: EnvironmentId) =>
  waitForAtomValue({
    registry: appAtomRegistry,
    atom: environmentCatalog.stateAtom(environmentId),
    predicate: (state) => AsyncResult.isSuccess(state) && state.value.phase === "connected",
    timeoutMs: SHARER_TIMEOUT_MS,
  });

const setAttachFailure = (environmentId: EnvironmentId, reason: string | null) => {
  const current = appAtomRegistry.get(colleagueAttachFailuresAtomFork);
  if ((current.get(environmentId) ?? null) === reason) return;
  const next = new Map(current);
  if (reason === null) next.delete(environmentId);
  else next.set(environmentId, reason);
  appAtomRegistry.set(colleagueAttachFailuresAtomFork, next);
};

// Sharers whose save already warned that they cannot reach this server; the saved toast stands down.
const warnedSaves = new Set<EnvironmentId>();

const linkBase = (environmentId: EnvironmentId) => {
  const linkBaseUrl = readPreparedConnection(environmentId)?.httpBaseUrl;
  return linkBaseUrl === undefined ? {} : { linkBaseUrl };
};

/**
 * Returns the accept that runs once a link with a colleague invite is paired: each server saves
 * the other as a colleague. A browser that is only the sharer's guest has no server of its own.
 */
export function useSaveColleagueFork() {
  const gt = useGT();
  const quiet = { reportFailure: false } as const;
  const invite = useAtomCommand(inviteCommand, quiet);
  const save = useAtomCommand(saveCommand, quiet);
  const connect = useAtomCommand(connectCommand, quiet);
  const saveColleague = async (
    sharer: EnvironmentId,
    colleagueInvite: string,
    name: string,
  ): Promise<void> => {
    const own = readPrimaryEnvironmentId();
    if (own === null || own === sharer) return;
    if (!colleaguesServedFork(appAtomRegistry.get(environmentServerConfigsAtom), own)) return;
    const sharerKnown = await waitForAtomValue({
      registry: appAtomRegistry,
      atom: environmentServerConfigsAtom,
      predicate: (configs) => configs.has(sharer),
      timeoutMs: SHARER_TIMEOUT_MS,
    });
    const configs = appAtomRegistry.get(environmentServerConfigsAtom);
    const fail = (description: string, canRetry = true) => {
      const toastId = toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not save {name} as a colleague", { name }),
          description,
          ...(canRetry && {
            timeout: 0,
            actionProps: {
              children: gt("Retry"),
              onClick: () => {
                toastManager.close(toastId);
                void saveColleague(sharer, colleagueInvite, name);
              },
            },
          }),
        }),
      );
    };
    if (!sharerKnown) return fail(gt("{name} did not answer in time.", { name }));
    if (!colleaguesServedFork(configs, sharer)) {
      return fail(
        gt("{name} runs a T3 Code version that cannot save colleagues.", { name }),
        false,
      );
    }
    const invited = await invite({
      environmentId: own,
      input: { environmentId: sharer, name, ...linkBase(own) },
    });
    // A link to a sharer already in the catalog reconnects them; their old config is already known.
    if (invited._tag === "Success" && !(await sharerConnected(sharer))) {
      return fail(gt("{name} did not answer in time.", { name }));
    }
    const saved =
      invited._tag === "Success"
        ? await save({
            environmentId: sharer,
            input: { grant: invited.value, invite: colleagueInvite, ...linkBase(sharer) },
          })
        : invited;
    const unreachable = saved._tag === "Success" && saved.value.returnReachable === false;
    if (unreachable) warnedSaves.add(sharer);
    const connected =
      invited._tag === "Success" && saved._tag === "Success"
        ? await connect({
            environmentId: own,
            // The name the sharer goes by; an older server, or no name set, leaves the one given.
            input: {
              subject: invited.value.subject,
              name: saved.value.name ?? name,
              grant: saved.value,
            },
          })
        : saved;
    if (connected._tag === "Success" && unreachable && invited._tag === "Success") {
      const savedName = connected.value.name;
      const returnUrl = invited.value.url;
      const toastId = toastManager.add(
        stackedThreadToast({
          type: "warning",
          title: gt("Saved {name}, but they can't reach you", { name: savedName }),
          description: gt(
            "{name}'s machine can't open {url}, so threads you share won't reach them.",
            { name: savedName, url: returnUrl },
          ),
          timeout: 0,
          actionProps: {
            children: gt("Retry"),
            onClick: () => {
              toastManager.close(toastId);
              void saveColleague(sharer, colleagueInvite, name);
            },
          },
        }),
      );
      return;
    }
    warnedSaves.delete(sharer);
    if (connected._tag === "Success" || isAtomCommandInterrupted(connected)) return;
    const error = squashAtomCommandFailure(connected);
    fail(error instanceof Error ? error.message : String(error));
  };
  return saveColleague;
}

const attachColleagues = createColleagueAttacherFork();

// The device's last colleague list, so an app closed during a removal still forgets them.
const LastColleagues = Schema.Array(
  Schema.Struct({ environmentId: EnvironmentId, name: Schema.String }),
);
const LAST_COLLEAGUES_PREFIX = "t3code:colleagues-fork:";
const readLastColleagues = (key: string) => {
  try {
    return getLocalStorageItem(key, LastColleagues) ?? [];
  } catch {
    return [];
  }
};
// Read as this window starts, before its catalog loads: its first colleague list can arrive after
// another window has already cleaned up and rewritten the stored one.
const startupColleagues = (() => {
  try {
    return new Map(
      Object.keys(localStorage)
        .filter((key) => key.startsWith(LAST_COLLEAGUES_PREFIX))
        .map((key) => [key, readLastColleagues(key)] as const),
    );
  } catch {
    return new Map<string, ReadonlyArray<KnownColleagueFork>>();
  }
})();
const windowColleagueReconciler = (environmentId: EnvironmentId) => {
  const key = `${LAST_COLLEAGUES_PREFIX}${environmentId}`;
  return createColleagueReconcilerFork(startupColleagues.get(key) ?? [], (list) => {
    try {
      setLocalStorageItem(key, list, LastColleagues);
    } catch {
      // Storage off: removals still apply live, only not across a reload.
    }
  });
};

function AttachColleagues(props: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const { data } = useEnvironmentQuery(colleaguesAtom(props.environmentId));
  // Colleagues already saved when this app loaded; any other is new and confirmed with a toast.
  const seen = useRef<Set<string> | null>(null);
  const reconciled = useRef<ReadonlyArray<ColleagueFork> | null>(null);
  const [reconcile] = useState(() => windowColleagueReconciler(props.environmentId));
  const removeEnvironment = useAtomCommand(environmentCatalog.remove, { reportFailure: false });
  const { environments, isReady } = useEnvironments();
  const pairClient = useAtomCommand(pairClientCommand, { reportFailure: false });
  const connect = useAtomCommand(connectPairing, { reportFailure: false });
  const known = new Set(environments.map((environment) => environment.environmentId));
  const unattached =
    isReady && (data ?? []).some((colleague) => !known.has(colleague.environmentId));
  const [retry, setRetry] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a colleague's server gives no sign it is back, so an unattached one is tried again on a slow timer.
  useEffect(() => {
    if (!unattached) return;
    const timer = setInterval(() => setRetry((count) => count + 1), COLLEAGUE_RETRY_MS);
    return () => clearInterval(timer);
  }, [unattached]);
  const attach = async (colleague: ColleagueFork) => {
    const noteFailure = (result: AtomCommandResult<unknown, unknown>) => {
      if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
      setAttachFailure(
        colleague.environmentId,
        collaboratorErrorTextFork(squashAtomCommandFailure(result)) ??
          gt("Their machine did not answer."),
      );
    };
    const pairing = await pairClient({
      environmentId: props.environmentId,
      input: { subject: colleague.subject },
    });
    if (pairing._tag === "Failure") return noteFailure(pairing);
    const connected = await connect({
      host: pairing.value.url,
      pairingCode: pairing.value.credential,
      expectedEnvironmentId: pairing.value.environmentId,
    });
    if (connected._tag === "Failure") return noteFailure(connected);
    setAttachFailure(colleague.environmentId, null);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pairs the external environment catalog with saved colleagues: adds new ones, forgets removed ones.
  useEffect(() => {
    if (data === null || !isReady) return;
    const saves = data.map((colleague) => `${colleague.subject}:${colleague.savedAt}`);
    for (const colleague of seen.current === null ? [] : data) {
      if (seen.current?.has(`${colleague.subject}:${colleague.savedAt}`)) continue;
      if (warnedSaves.delete(colleague.environmentId)) continue;
      toastManager.add({
        type: "success",
        title: gt("Saved {name} as a colleague", { name: colleague.name }),
        description: gt("Threads you share with each other now appear without a new link."),
      });
    }
    seen.current = new Set(saves);
    void attachColleagues({ colleagues: data, known, retry, attach });
    if (reconciled.current === data) return;
    reconciled.current = data;
    void reconcile({
      current: data,
      known,
      remove: async (environmentId) => (await removeEnvironment(environmentId))._tag === "Success",
      forgotten: (colleague) => {
        closeColleagueInboxFork(colleague.environmentId);
        toastManager.add({
          type: "info",
          title: gt("{name} is no longer a colleague", { name: colleague.name }),
          description: gt("Threads shared between you are gone from this app."),
        });
      },
    });
  });
  return null;
}

/**
 * Adds each saved colleague's environment the catalog lacks, through a one-time client pairing,
 * and forgets one whose colleague was removed. Copies of shared threads follow any server, and so
 * does the dialog naming an invite's host.
 */
export function ColleaguesAttachSyncFork() {
  const primary = usePrimaryEnvironmentId();
  const configs = useServerConfigs();
  return createElement(
    Fragment,
    null,
    createElement(ColleagueCopiesSyncFork),
    createElement(ColleagueNameDialogHostFork),
    primary === null || !colleaguesServedFork(configs, primary)
      ? null
      : createElement(AttachColleagues, { key: primary, environmentId: primary }),
  );
}
