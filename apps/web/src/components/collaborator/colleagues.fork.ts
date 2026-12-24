// Fork-only (colleague-collab): saved colleagues on my machines, and the sync that keeps
// each colleague's environment in the catalog so their shares appear live. Mounted once by
// `__root.tsx`; a server without the capability is never asked.
import {
  type AtomCommandResult,
  createEnvironmentRpcCommand,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type ColleagueFork,
  ColleagueRemovedErrorFork,
} from "@t3tools/contracts/collaborator.fork";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import { useGT } from "gt-react";
import { createElement, Fragment, useEffect, useRef, useState } from "react";

import { environmentCatalog } from "~/connection/catalog";
import { connectPairing } from "~/connection/onboarding";
import { connectionAtomRuntime } from "~/connection/runtime";
import { getLocalStorageItem, setLocalStorageItem } from "~/hooks/useLocalStorage";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  attachableColleagueMachinesAtomFork,
  colleagueMachinesAtomFork,
  LAST_COLLEAGUES_KEY,
  LAST_COLLEAGUES_PREFIX,
  LastColleagues,
  startupColleagues,
  removeColleagueMachineFork,
  removedColleagueMachinesAtomFork,
  repairedShareHostsAtomFork,
  setColleagueEnvironmentsFork,
  colleagueAttachFailuresAtomFork,
  colleagueKeepersAtomFork,
  colleaguePeopleAtomFork,
  colleagueSaverAtomFork,
  colleagueSaversAtomFork,
  colleaguesServedFork,
  myColleagueListsAtomFork,
  refusedEnvironmentsAtomFork,
} from "~/state/colleagues.fork";
import { useEnvironments } from "~/state/environments";
import { useWithColleaguesFork } from "~/state/withColleagues.fork";
import { environmentServerConfigsAtom } from "~/state/server";
import { readPreparedConnection } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { waitForAtomValue } from "~/state/waitForAtomValue";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { colleagueUnattachedFork, createColleagueAttacherFork } from "./colleagueAttach.fork";
import { ColleagueNameDialogHostFork } from "./ColleagueNameDialog.fork";
import { ColleagueCopiesSyncFork } from "./colleagueCopy.fork";
import { closeColleagueInboxFork } from "./colleagueInboxState.fork";
import {
  type ColleagueCopyFork,
  colleagueCopiesFork,
  type ColleagueListFork,
  type ColleagueMachineFork,
} from "./colleaguePeople.logic.fork";
import { createColleagueReconcilerFork } from "./colleagueReconcile.fork";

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
const vouchCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "colleagues:vouch",
  tag: WS_METHODS.colleagueVouchFork,
});
export const removeColleagueCommandFork = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "remove colleague",
  tag: WS_METHODS.colleagueRemoveFork,
});
// An older server rejects this method, so a copy's removal there does nothing, never a plain remove.
const removeIfStaleCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "colleagues:remove-if-stale",
  tag: WS_METHODS.colleagueRemoveIfStaleFork,
});
const isRemoved = Schema.is(ColleagueRemovedErrorFork);
const quiet = { reportFailure: false } as const;

// The sharer's server config and session arrive after pairing; past this, the save gives up and says so.
const SHARER_TIMEOUT_MS = 15_000;
// A copy that failed, say while a colleague machine was offline, tries again this long after. Each
// try leaves an unused grant until the sweep ends it, so not sooner.
const COPY_RETRY_MS = 10 * 60_000;
// How often a colleague whose attach failed is tried again while their server stays down.
const COLLEAGUE_RETRY_MS = 15_000;

const sharerConnected = (environmentId: EnvironmentId) =>
  waitForAtomValue({
    registry: appAtomRegistry,
    atom: environmentCatalog.stateAtom(environmentId),
    predicate: (state) => AsyncResult.isSuccess(state) && state.value.phase === "connected",
    timeoutMs: SHARER_TIMEOUT_MS,
  });

const setAttachFailure = (environmentId: EnvironmentId, failure: unknown) => {
  const current = appAtomRegistry.get(colleagueAttachFailuresAtomFork);
  if (failure === null ? !current.has(environmentId) : current.get(environmentId) === failure)
    return;
  const next = new Map(current);
  if (failure === null) next.delete(environmentId);
  else next.set(environmentId, failure);
  appAtomRegistry.set(colleagueAttachFailuresAtomFork, next);
};

// Sharers whose save already warned that they cannot reach this server; the saved toast stands down.
const warnedSaves = new Set<EnvironmentId>();

const linkBase = (environmentId: EnvironmentId) => {
  const linkBaseUrl = readPreparedConnection(environmentId)?.httpBaseUrl;
  return linkBaseUrl === undefined ? {} : { linkBaseUrl };
};

/**
 * Returns the accept that runs once a link with a colleague invite is paired: the sharer and one of
 * my environments save each other, and the copy loop spreads them to the rest of mine.
 */
export function useSaveColleagueFork() {
  const gt = useGT();
  const invite = useAtomCommand(inviteCommand, quiet);
  const save = useAtomCommand(saveCommand, quiet);
  const connect = useAtomCommand(connectCommand, quiet);
  const saveColleague = async (
    sharer: EnvironmentId,
    colleagueInvite: string,
    name: string,
  ): Promise<void> => {
    const fail = (description: string, canRetry = true) => {
      const toastId = toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not save ${{ name }} as a colleague`,
          description,
          ...(canRetry && {
            timeout: 0,
            actionProps: {
              children: gt`Retry`,
              onClick: () => {
                toastManager.close(toastId);
                void saveColleague(sharer, colleagueInvite, name);
              },
            },
          }),
        }),
      );
    };
    await waitForAtomValue({
      registry: appAtomRegistry,
      atom: colleagueSaverAtomFork,
      predicate: (saver) => saver !== undefined,
      timeoutMs: SHARER_TIMEOUT_MS,
    });
    const own = appAtomRegistry.get(colleagueSaverAtomFork);
    // The invite stays unspent until the sharer saves us, so Retry works once a machine is back.
    if (own === undefined) return fail(gt`Your machines did not answer in time.`);
    if (own === null || own === sharer) {
      return fail(gt`Saving colleagues needs full access to your machine.`, own === null);
    }
    const sharerKnown = await waitForAtomValue({
      registry: appAtomRegistry,
      atom: environmentServerConfigsAtom,
      predicate: (configs) => configs.has(sharer),
      timeoutMs: SHARER_TIMEOUT_MS,
    });
    const configs = appAtomRegistry.get(environmentServerConfigsAtom);
    if (!sharerKnown) return fail(gt`${{ name }} did not answer in time.`);
    if (!colleaguesServedFork(configs, sharer)) {
      return fail(gt`${{ name }} runs a T3 Code version that cannot save colleagues.`, false);
    }
    const invited = await invite({
      environmentId: own,
      input: { environmentId: sharer, name, ...linkBase(own) },
    });
    // A link to a sharer already in the catalog reconnects them; their old config is already known.
    if (invited._tag === "Success" && !(await sharerConnected(sharer))) {
      return fail(gt`${{ name }} did not answer in time.`);
    }
    const saved =
      invited._tag === "Success"
        ? await save({
            environmentId: sharer,
            // Step 1's grant id stays with this side's server.
            input: {
              grant: Struct.omit(invited.value, ["grantId"]),
              invite: colleagueInvite,
              ...linkBase(sharer),
            },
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
              ...(invited.value.grantId === undefined ? {} : { grantId: invited.value.grantId }),
            },
          })
        : saved;
    if (connected._tag === "Success" && unreachable && invited._tag === "Success") {
      const savedName = connected.value.name;
      const returnUrl = invited.value.url;
      const toastId = toastManager.add(
        stackedThreadToast({
          type: "warning",
          title: gt`Saved ${{ name: savedName }}, but they can't reach you`,
          description: gt`${{ name: savedName }}'s machine can't open ${{ url: returnUrl }}, so threads you share won't reach them.`,
          timeout: 0,
          actionProps: {
            children: gt`Retry`,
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

// The subject each colleague's host held this server under when this device last paired there. It
// must outlive a reload: a merge while the app is closed ends this pairing, and only the stored
// subject tells that refusal apart from a manual revoke.
const PairedUnder = Schema.Record(EnvironmentId, Schema.String);
const PAIRED_UNDER_KEY = "t3code:colleagues-paired-fork";
const readPairedUnder = () => {
  try {
    return getLocalStorageItem(PAIRED_UNDER_KEY, PairedUnder) ?? {};
  } catch {
    return {};
  }
};
const pairedUnder = new Map(Object.entries(readPairedUnder()) as Array<[EnvironmentId, string]>);
const attachColleagues = createColleagueAttacherFork<ColleagueMachineFork>(
  pairedUnder,
  (environmentId, theirSubject) => {
    try {
      setLocalStorageItem(
        PAIRED_UNDER_KEY,
        { ...readPairedUnder(), [environmentId]: theirSubject },
        PairedUnder,
      );
    } catch {
      // Storage off: a merge still re-pairs live, only not across a reload.
    }
  },
);

// One for the window's life: a remount after an outage keeps its last list.
let windowReconciler: ReturnType<typeof createColleagueReconcilerFork> | null = null;
const windowColleagueReconciler = () =>
  (windowReconciler ??= createColleagueReconcilerFork(startupColleagues, (list) => {
    try {
      setLocalStorageItem(LAST_COLLEAGUES_KEY, list, LastColleagues);
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith(LAST_COLLEAGUES_PREFIX) && key !== LAST_COLLEAGUES_KEY) {
          localStorage.removeItem(key);
        }
      }
    } catch {
      // Storage off: removals still apply live, only not across a reload.
    }
  }));

function AttachColleagues() {
  const gt = useGT();
  const lists = useAtomValue(myColleagueListsAtomFork);
  const people = useAtomValue(colleaguePeopleAtomFork);
  const allMachines = useAtomValue(colleagueMachinesAtomFork);
  const machines = useAtomValue(attachableColleagueMachinesAtomFork);
  const removed = useAtomValue(removedColleagueMachinesAtomFork);
  // Each machine of mine's colleague machines when its list first came; any other is new.
  const seen = useRef(new Map<EnvironmentId, ReadonlySet<EnvironmentId>>());
  const reconciled = useRef<ReadonlyArray<ColleagueListFork> | null>(null);
  const [reconcile] = useState(windowColleagueReconciler);
  const removeEnvironment = useAtomCommand(removeColleagueMachineFork, { reportFailure: false });
  const { environments, isReady } = useWithColleaguesFork(useEnvironments());
  const pairClient = useAtomCommand(pairClientCommand, { reportFailure: false });
  const connect = useAtomCommand(connectPairing, { reportFailure: false });
  const refused = useAtomValue(refusedEnvironmentsAtomFork);
  const known = new Set(environments.map((environment) => environment.environmentId));
  const unattached =
    isReady &&
    machines.some((machine) => colleagueUnattachedFork(machine, known, refused, pairedUnder));
  const [retry, setRetry] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a colleague's server gives no sign it is back, so an unattached one is tried again on a slow timer.
  useEffect(() => {
    if (!unattached) return;
    const timer = setInterval(() => setRetry((count) => count + 1), COLLEAGUE_RETRY_MS);
    return () => clearInterval(timer);
  }, [unattached]);
  const attach = async (colleague: ColleagueMachineFork) => {
    const noteFailure = (result: AtomCommandResult<unknown, unknown>) => {
      if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
      setAttachFailure(colleague.environmentId, squashAtomCommandFailure(result));
    };
    // Any machine of mine listing them can pair them; one that cannot leaves it to the next.
    let pairing: Awaited<ReturnType<typeof pairClient>> | undefined;
    for (const { server, subject } of colleague.listings) {
      pairing = await pairClient({
        environmentId: server,
        input: { subject, environmentId: colleague.environmentId },
      });
      if (pairing._tag === "Success") break;
    }
    if (pairing === undefined) return false;
    if (pairing._tag === "Failure") {
      noteFailure(pairing);
      return false;
    }
    const connected = await connect({
      host: pairing.value.url,
      pairingCode: pairing.value.credential,
      expectedEnvironmentId: pairing.value.environmentId,
    });
    if (connected._tag === "Failure") {
      noteFailure(connected);
      return false;
    }
    setAttachFailure(colleague.environmentId, null);
    setColleagueEnvironmentsFork((current) => ({
      ...current,
      [colleague.environmentId]: colleague.name,
    }));
    return true;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pairs the external environment catalog with saved colleagues: adds new ones, forgets removed ones.
  useEffect(() => {
    if (!isReady) return;
    const before = seen.current;
    const seenMachines = new Set([...before.values()].flatMap((ids) => [...ids]));
    for (const person of people) {
      const isNew = person.machines.every(
        (machine) => before.has(machine.server) && !seenMachines.has(machine.environmentId),
      );
      if (!isNew) continue;
      if (person.machines.some((machine) => warnedSaves.delete(machine.environmentId))) continue;
      toastManager.add({
        type: "success",
        title: gt`Saved ${{ name: person.name }} as a colleague`,
        description: gt`Threads you share with each other now appear without a new link.`,
      });
    }
    // A machine of mine that went offline keeps its baseline, so its colleagues stay known.
    seen.current = new Map([
      ...before,
      ...lists.map(
        ({ server, colleagues }) =>
          [server, new Set(colleagues.map((colleague) => colleague.environmentId))] as const,
      ),
    ]);
    // Each colleague machine in the catalog is theirs from now on, whatever later lists say.
    setColleagueEnvironmentsFork((current) => ({
      ...current,
      ...Object.fromEntries(
        people.flatMap((person) =>
          person.machines
            .filter((machine) => known.has(machine.environmentId))
            .map((machine) => [machine.environmentId, person.name]),
        ),
      ),
    }));
    void attachColleagues({ colleagues: machines, known, refused, retry, attach });
    // Removed from this device: dropped here, so a pairing that lands after Remove goes too.
    for (const { environmentId } of allMachines) {
      if (removed.has(environmentId) && known.has(environmentId)) {
        void removeEnvironment(environmentId);
      }
    }
    if (reconciled.current === lists) return;
    reconciled.current = lists;
    const answered = lists.filter((list) => list.retained !== true);
    void reconcile({
      current: answered.flatMap(({ server, colleagues }) =>
        colleagues.map(({ environmentId, name, subject }) => ({
          environmentId,
          name,
          subject,
          server,
        })),
      ),
      answered: new Set(answered.map((list) => list.server)),
      known,
      remove: async (environmentId) => (await removeEnvironment(environmentId))._tag === "Success",
      forgotten: (colleague, survivor) => {
        closeColleagueInboxFork(colleague.environmentId, survivor);
        toastManager.add(
          survivor !== undefined
            ? {
                type: "info",
                title: gt`Removed access for one of ${{ name: colleague.name }}'s machines`,
                description: gt`${{ name: colleague.name }} is still a colleague on their other machines.`,
              }
            : {
                type: "info",
                title: gt`${{ name: colleague.name }} is no longer a colleague`,
                description: gt`Threads shared between you are gone from this app.`,
              },
        );
      },
    });
  });
  return null;
}

/**
 * Records a copy's refusal; once every machine `from` keeps the person under now was refused as
 * removed on `to`, those saves, which `from` removes the person at only while none is newer there.
 * Only a removal counts: any other refusal, or a tag an older server lacks, is a plain failure.
 */
export function removedEverywhereFork(
  refused: Map<string, Set<string>>,
  { to, from, colleague }: ColleagueCopyFork,
  failure: unknown,
): ReadonlyArray<Pick<ColleagueFork, "environmentId" | "savedAt">> | undefined {
  if (!isRemoved(failure)) return undefined;
  const lists = appAtomRegistry.get(myColleagueListsAtomFork);
  const key = `${from}\n${to}\n${colleague.subject}`;
  const machines = refused.get(key) ?? new Set();
  refused.set(key, machines.add(`${colleague.environmentId}@${colleague.savedAt}`));
  const held = lists
    .find((list) => list.server === from)
    ?.colleagues.filter((saved) => saved.subject === colleague.subject);
  if (!held?.every((saved) => machines.has(`${saved.environmentId}@${saved.savedAt}`))) {
    return undefined;
  }
  refused.delete(key);
  return held.map(({ environmentId, savedAt }) => ({ environmentId, savedAt }));
}

/**
 * Saves each colleague machine one of my environments holds on every other one of mine: invite
 * there, the holder vouches to the machine, connect there. A failed copy tries again later.
 * Once every machine the holder keeps a person under is refused as removed there, that person was
 * removed while the holder was offline: the holder removes them too.
 */
function CopyColleagues() {
  const lists = useAtomValue(myColleagueListsAtomFork);
  const savers = useAtomValue(colleagueSaversAtomFork);
  const invite = useAtomCommand(inviteCommand, quiet);
  const vouch = useAtomCommand(vouchCommand, quiet);
  const connect = useAtomCommand(connectCommand, quiet);
  const removeIfStale = useAtomCommand(removeIfStaleCommand, quiet);
  const [retry, setRetry] = useState(0);
  const tried = useRef<{ lists: unknown; savers: unknown; retry: number } | null>(null);
  const [running] = useState(() => new Set<string>());
  // When each copy last failed: list changes, as each last-seen stamp makes, must not retry sooner.
  const [failedAt] = useState(() => new Map<string, number>());
  // Each refused machine with the save it was refused at, so a newer save of it never counts.
  const [refused] = useState(() => new Map<string, Set<string>>());
  const copy = async ({ to, from, colleague, subject }: ColleagueCopyFork): Promise<boolean> => {
    const invited = await invite({
      environmentId: to,
      input: {
        environmentId: colleague.environmentId,
        name: colleague.name,
        ...(subject === undefined ? {} : { subject }),
        savedAt: colleague.savedAt,
        ...linkBase(to),
      },
    });
    if (invited._tag !== "Success") {
      const failure = isAtomCommandInterrupted(invited)
        ? undefined
        : squashAtomCommandFailure(invited);
      const saves = removedEverywhereFork(refused, { to, from, colleague, subject }, failure);
      if (saves !== undefined) {
        await removeIfStale({
          environmentId: from,
          input: { subject: colleague.subject, refused: saves },
        });
      }
      // Waits like a failure, so the next pass asks about this person's next machine.
      return false;
    }
    const vouched = await vouch({
      environmentId: from,
      input: {
        environmentId: colleague.environmentId,
        grant: Struct.omit(invited.value, ["grantId"]),
      },
    });
    if (vouched._tag !== "Success") return false;
    const connected = await connect({
      environmentId: to,
      input: {
        subject: invited.value.subject,
        name: colleague.name,
        grant: vouched.value,
        ...(invited.value.grantId === undefined ? {} : { grantId: invited.value.grantId }),
      },
    });
    return connected._tag === "Success";
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- copies colleagues between my environments' servers as their lists change.
  useEffect(() => {
    const last = tried.current;
    if (last?.lists === lists && last.savers === savers && last.retry === retry) return;
    tried.current = { lists, savers, retry };
    const ready = new Set([...savers].flatMap(([id, saves]) => (saves === "yes" ? [id] : [])));
    const copying = (to: EnvironmentId, machine: EnvironmentId) => {
      const key = `${to}\n${machine}`;
      if (running.has(key)) return "running";
      return Date.now() - (failedAt.get(key) ?? -Infinity) < COPY_RETRY_MS ? "waiting" : undefined;
    };
    for (const pair of colleagueCopiesFork(lists, ready, copying)) {
      const key = `${pair.to}\n${pair.colleague.environmentId}`;
      running.add(key);
      void copy(pair).then((done) => {
        running.delete(key);
        if (done) failedAt.delete(key);
        else {
          failedAt.set(key, Date.now());
          setRetry((count) => count + 1);
          setTimeout(() => setRetry((count) => count + 1), COPY_RETRY_MS);
        }
      });
    }
  });
  return null;
}

/**
 * Adds each colleague machine saved on any machine of mine the catalog lacks, through a one-time
 * client pairing, and forgets one my machines removed. Copies of shared threads follow any server,
 * and so does the dialog naming an invite's host.
 */
export function ColleaguesAttachSyncFork() {
  const keepers = useAtomValue(colleagueKeepersAtomFork);
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const repaired = useAtomValue(repairedShareHostsAtomFork);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an environment gone from the catalog, or a share host re-paired with full access, drops its kind: it is mine.
  useEffect(() => {
    if (!catalog.isReady) return;
    setColleagueEnvironmentsFork((current) =>
      Object.fromEntries(
        Object.entries(current).filter(([key, kind]) => {
          const id = EnvironmentId.make(key);
          return catalog.entries.has(id) && !(kind === null && repaired.includes(id));
        }),
      ),
    );
  }, [catalog, repaired]);
  return createElement(
    Fragment,
    null,
    createElement(ColleagueCopiesSyncFork),
    createElement(ColleagueNameDialogHostFork),
    [...keepers.values()].includes("yes") ? createElement(AttachColleagues) : null,
    [...keepers.values()].includes("yes") ? createElement(CopyColleagues) : null,
  );
}
