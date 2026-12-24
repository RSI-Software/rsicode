// Fork-only (colleague-collab): share a thread with a saved colleague in one click, with no link,
// and stop again. The thread menus, the share dialog, and the command palette share these.
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthAccessReadScope, AuthAccessWriteScope } from "@t3tools/contracts/auth";
import type { ColleagueFork } from "@t3tools/contracts/collaborator.fork";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { getMessages, msg } from "gt-react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { readThreadShell, useServerConfigs } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { environmentSession, readEnvironmentScope, sessionHasScope } from "~/state/session";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentServerConfigsAtom } from "~/state/server";
import { githubLoginOfFork } from "./colleaguePeople.logic.fork";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { useComposerDraftStore, type ComposerThreadTarget } from "~/composerDraftStore";
import { composerDraftContentChanged } from "../chat/composerSend.logic";
import { threadSharesSubscription } from "./collaboratorAccess.fork";
import { canShareWithCollaboratorFork } from "./collaboratorShareDialogState.fork";
import { collaboratorErrorTextFork } from "./collaboratorErrors.fork";
import { setJoinedFork } from "./leaveThread.fork";
import {
  colleagueForMenuId,
  colleagueShareTargets,
  mentionInvitesFork,
  type ColleagueShareTargetFork,
} from "./colleagueShare.logic.fork";
import type { PersonMentionRecordFork } from "@t3tools/shared/personMentions.fork";
import {
  colleaguesAtom,
  colleaguesServedFork,
  personGitHubLoginsAtomFork,
} from "~/state/colleagues.fork";

/** The thread menus' Share gate, read from the live server configs. */
export const collaboratorShareOfferedFork = (environmentId: EnvironmentId) =>
  canShareWithCollaboratorFork(appAtomRegistry.get(environmentServerConfigsAtom), environmentId);

export const colleagueShareThreadCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "share thread with colleague",
  tag: WS_METHODS.colleagueShareThreadFork,
});

const unshareThreadCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "stop sharing thread with collaborator",
  tag: WS_METHODS.collaboratorUnshareThreadFork,
});

const sharesAtom = ({ environmentId, threadId }: ScopedThreadRef) =>
  threadSharesSubscription({ environmentId, input: { threadId } });

const colleagueSharingAllowed = (environmentId: EnvironmentId) =>
  colleaguesServedFork(appAtomRegistry.get(environmentServerConfigsAtom), environmentId) &&
  appAtomRegistry.get(colleagueShareThreadCommand.permissionAtom(environmentId));

/** Who has one of my threads: saved colleagues, and one-off guests by link. */
type SharedColleague = { readonly name: string; readonly githubLogin?: string };
export type SharedWithFork = {
  readonly colleagues: readonly SharedColleague[];
  readonly guests: readonly string[];
};
type SharedWith = ReadonlyMap<string, SharedWithFork>;

const guestSharesFamily = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "collaborator:guest-shares",
  tag: WS_METHODS.collaboratorSubscribeSharesFork,
});

// An older server has no feed: its cards keep their colleague marks and show no guests.
const guestShares = (get: Atom.AtomContext, environmentId: EnvironmentId) =>
  get(environmentServerConfigsAtom).get(environmentId)?.environment?.capabilities
    .collaboratorSharesFeedFork === true
    ? (AsyncResult.getOrElse(get(guestSharesFamily({ environmentId, input: {} })), () => null)
        ?.guests ?? [])
    : [];

// Keeps the previous map while its entries hold, so the sidebar's cards skip a render.
const stable = <K, V>(previous: Option.Option<ReadonlyMap<K, V>>, next: ReadonlyMap<K, V>) => {
  const kept = Option.getOrNull(previous);
  return kept !== null && JSON.stringify([...kept]) === JSON.stringify([...next]) ? kept : next;
};

/**
 * Who each of my threads is shared with live, by scoped thread key, on every machine whose
 * colleagues I can read: saved colleagues' names, then guests'. Kept stable while the lists hold.
 * Reading it holds those lists open, so sidebar menus read them without waiting.
 */
export const sharedWithAtomFork = Atom.make((get): SharedWith => {
  const configs = get(environmentServerConfigsAtom);
  const logins = get(personGitHubLoginsAtomFork);
  const byThread = new Map<string, { colleagues: SharedColleague[]; guests: string[] }>();
  const entryOf = (key: string) => {
    const entry = byThread.get(key) ?? { colleagues: [], guests: [] };
    byThread.set(key, entry);
    return entry;
  };
  for (const environmentId of configs.keys()) {
    if (
      !colleaguesServedFork(configs, environmentId) ||
      !sessionHasScope(get(environmentSession.sessionStateAtom(environmentId)), AuthAccessReadScope)
    ) {
      continue;
    }
    const keyOf = (threadId: ThreadId) => scopedThreadKey(scopeThreadRef(environmentId, threadId));
    // The server repeats a colleague's threads on each of their machines: name them once.
    const named = new Set<string>();
    for (const { name, subject, threadIds } of AsyncResult.getOrElse(
      get(colleaguesAtom(environmentId)),
      () => [],
    )) {
      if (named.has(subject)) continue;
      named.add(subject);
      const githubLogin = githubLoginOfFork(logins, environmentId, subject);
      const person = githubLogin === undefined ? { name } : { name, githubLogin };
      for (const threadId of threadIds) entryOf(keyOf(threadId)).colleagues.push(person);
    }
    for (const { name, threadIds } of guestShares(get, environmentId)) {
      for (const threadId of threadIds) entryOf(keyOf(threadId)).guests.push(name);
    }
  }
  return stable(get.self<SharedWith>(), byThread);
});

/**
 * The name each machine's owner goes by, by its environment, from its live server config, so a
 * guest copy names its sharer. Kept stable while the names hold.
 */
export const hostNamesAtomFork = Atom.make((get): ReadonlyMap<EnvironmentId, string> => {
  const names = new Map<EnvironmentId, string>();
  for (const [environmentId, config] of get(environmentServerConfigsAtom)) {
    const name = config.settings.displayNameFork || config.displayNameDefaultFork;
    if (name) names.set(environmentId, name);
  }
  return stable(get.self<ReadonlyMap<EnvironmentId, string>>(), names);
});

// Reads a value only if something already holds the atom, so a menu never starts a request.
export const loadedValue = <A, E>(atom: Atom.Atom<AsyncResult.AsyncResult<A, E>>): A | undefined =>
  Option.getOrUndefined(
    Option.flatMap(appAtomRegistry.getNodes().get(atom)?.valueOption() ?? Option.none(), (result) =>
      AsyncResult.value(result as AsyncResult.AsyncResult<A, E>),
    ),
  );

// The sidebar's `sharedWithAtomFork` read keeps these loaded.
export const loadedColleagues = (environmentId: EnvironmentId): ReadonlyArray<ColleagueFork> =>
  colleagueSharingAllowed(environmentId) ? (loadedValue(colleaguesAtom(environmentId)) ?? []) : [];

/** A thread menu's colleagues as loaded now; empty until `useColleagueShareTargetsWarmFork` has both. */
export function readColleagueShareTargetsFork(
  threadRef: ScopedThreadRef | null,
): ReadonlyArray<ColleagueShareTargetFork> {
  if (threadRef === null) return [];
  const saved = loadedColleagues(threadRef.environmentId);
  if (saved.length === 0) return [];
  const shares = loadedValue(sharesAtom(threadRef));
  return shares === undefined ? [] : colleagueShareTargets(saved, shares.sharedWith);
}

/** Keeps the colleagues and this thread's shares loaded, so its menu lists them on first open. */
export function useColleagueShareTargetsWarmFork(threadRef: ScopedThreadRef | null) {
  const environmentId = threadRef?.environmentId ?? null;
  const served =
    colleaguesServedFork(useServerConfigs(), environmentId) &&
    environmentId !== null &&
    readEnvironmentScope(environmentId, AuthAccessWriteScope);
  const colleagues = useEnvironmentQuery(served ? colleaguesAtom(environmentId) : null).data ?? [];
  useEnvironmentQuery(threadRef !== null && colleagues.length > 0 ? sharesAtom(threadRef) : null);
}

/**
 * The sidebar's menu serves every row, so nothing keeps a row's shares warm; with colleagues
 * saved, it loads them as the menu opens. With none, it opens at once.
 */
export function loadColleagueShareTargetsFork(
  threadRef: ScopedThreadRef,
): ReadonlyArray<ColleagueShareTargetFork> | Promise<ReadonlyArray<ColleagueShareTargetFork>> {
  const saved = loadedColleagues(threadRef.environmentId);
  if (saved.length === 0) return [];
  // A menu never waits long on a slow server; it opens without colleagues instead.
  return loadShares(threadRef).then((shares) =>
    shares === undefined ? [] : colleagueShareTargets(saved, shares.sharedWith),
  );
}

// The live list stays waiting while it streams, so its first answer is enough.
const loadShares = (threadRef: ScopedThreadRef) => {
  const atom = sharesAtom(threadRef);
  return AtomRegistry.mount(appAtomRegistry, atom).pipe(
    Effect.andThen(AtomRegistry.getResult(appAtomRegistry, atom)),
    Effect.scoped,
    Effect.timeout("2 seconds"),
    Effect.orElseSucceed(() => undefined),
    Effect.runPromise,
  );
};

/**
 * Before a message on my thread sends, shares it with each saved colleague the text mentions who
 * lacks it, so the mention reaches them. False when one fails, or the draft changed meanwhile:
 * a toast says why, and the draft stays.
 */
export async function shareMentionedColleaguesFork(
  threadRef: ScopedThreadRef,
  text: string,
  mentions: ReadonlyArray<PersonMentionRecordFork>,
  sendInFlight: { current: boolean },
  draftTarget: ComposerThreadTarget,
): Promise<boolean> {
  const mentioned = mentionInvitesFork(
    readThreadShell(threadRef),
    loadedColleagues(threadRef.environmentId),
    text,
    mentions,
  );
  if (mentioned.length === 0) return true;
  const readDraft = () => useComposerDraftStore.getState().getComposerDraft(draftTarget);
  const draftBefore = readDraft();
  const draftChanged = () => {
    const draft = readDraft();
    return (
      composerDraftContentChanged(draftBefore, draft) ||
      draftBefore?.modelSelectionByProvider !== draft?.modelSelectionByProvider
    );
  };
  const wasInFlight = sendInFlight.current;
  sendInFlight.current = true;
  try {
    // Unknown shares share anyway: a repeat share keeps the person's access.
    const shared = new Set(
      ((await loadShares(threadRef))?.sharedWith ?? []).map(({ subject }) => subject),
    );
    // A chip removed while the list loaded must not grant access.
    for (const person of draftChanged() ? [] : mentioned) {
      if (shared.has(person.subject)) continue;
      if (!(await toggleColleagueShareFork(threadRef, { ...person, shared: false }))) return false;
    }
  } finally {
    sendInFlight.current = wasInFlight;
  }
  if (!draftChanged()) return true;
  const messages = await getMessages();
  toastManager.add(
    stackedThreadToast({
      type: "warning",
      title: messages(msg("Draft changed while preparing this message. Review it and send again.")),
    }),
  );
  return false;
}

/** Shares with an unshared colleague, or stops sharing with a shared one, and says which. */
export async function toggleColleagueShareFork(
  threadRef: ScopedThreadRef,
  target: ColleagueShareTargetFork,
): Promise<boolean> {
  const call = {
    environmentId: threadRef.environmentId,
    input: { threadId: threadRef.threadId, subject: target.subject },
  };
  const result = target.shared
    ? await runAtomCommand(appAtomRegistry, unshareThreadCommand, call, { reportFailure: false })
    : await runAtomCommand(appAtomRegistry, colleagueShareThreadCommand, call, {
        reportFailure: false,
      });
  if (isAtomCommandInterrupted(result)) return false;
  const messages = await getMessages();
  const name = target.name;
  toastManager.add(
    stackedThreadToast(
      result._tag === "Success"
        ? {
            type: "success",
            title: target.shared
              ? messages(msg`Stopped sharing with ${{ name }}`)
              : messages(msg`Shared with ${{ name }}`),
            description: target.shared
              ? messages(msg("The direct share ended."))
              : messages(msg("It shows in their sidebar now. No link needed.")),
          }
        : {
            type: "error",
            title: target.shared
              ? messages(msg`Could not stop sharing with ${{ name }}`)
              : messages(msg`Could not share with ${{ name }}`),
            description:
              collaboratorErrorTextFork(squashAtomCommandFailure(result), messages) ??
              messages(msg("An error occurred.")),
          },
    ),
  );
  return result._tag === "Success";
}

/** Runs a thread menu's colleague entry, Leave included; false for any other entry. */
export function dispatchColleagueShareFork(
  threadRef: ScopedThreadRef,
  action: string,
  targets: ReadonlyArray<ColleagueShareTargetFork>,
): Promise<void> | false {
  if (action === "leave-thread") return setJoinedFork(threadRef, false);
  const target = colleagueForMenuId(action, targets);
  if (target === null) return false;
  return target === undefined
    ? Promise.resolve()
    : toggleColleagueShareFork(threadRef, target).then(() => undefined);
}
