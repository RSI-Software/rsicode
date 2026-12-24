// Fork-only (colleague-collab): a collaborator link offers a shared thread, a colleague invite, or
// both, not a backend. Once paired it opens the thread; only an invite saves both sides as
// colleagues. A plain pairing link falls through to the upstream flow.
import {
  fetchRemoteEnvironmentDescriptor,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  COLLABORATOR_HOST_LINK_PARAM,
  COLLABORATOR_THREAD_LINK_PARAM,
  COLLEAGUE_INVITE_LINK_PARAM,
  CollaboratorNameFork,
} from "@t3tools/contracts/collaborator.fork";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { resolveRemotePairingTarget } from "@t3tools/shared/remote";
import { useRouter } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { requestConfirmDialog } from "../../confirmDialog";
import { connectPairing } from "../../connection/onboarding";
import { resolvePrimaryEnvironmentHttpUrl } from "../../environments/primary";
import * as PrimaryEnvironmentHttpLayer from "../../environments/primary/httpLayer";
import { setColleagueEnvironmentsFork } from "../../state/colleagues.fork";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { collaboratorErrorTextFork } from "./collaboratorErrors.fork";
import { collaboratorLinkInputFork } from "./collaboratorLinkInput.logic.fork";
import { requestColleagueNameFork } from "./ColleagueNameDialog.fork";
import { useSaveColleagueFork } from "./colleagues.fork";

/** The shared thread a collaborator link names, if any. */
export const linkThreadIdFork = (pairingUrl: string) =>
  URL.parse(pairingUrl)?.searchParams.get(COLLABORATOR_THREAD_LINK_PARAM)?.trim() || undefined;

/** The colleague invite a collaborator link carries, if any. */
export const linkColleagueInviteFork = (pairingUrl: string) =>
  URL.parse(pairingUrl)?.searchParams.get(COLLEAGUE_INVITE_LINK_PARAM)?.trim() || undefined;

const isName = Schema.is(CollaboratorNameFork);
/** The name the link's host goes by, if the link says. */
const linkHostNameFork = (pairingUrl: string) => {
  const name = URL.parse(pairingUrl)?.searchParams.get(COLLABORATOR_HOST_LINK_PARAM)?.trim();
  return name !== undefined && isName(name) ? name : undefined;
};

/** The shared thread on this server, or home when the server cannot name its environment. */
export const sharedThreadPathFork = (threadId: string) =>
  Effect.runPromise(
    fetchRemoteEnvironmentDescriptor({ httpBaseUrl: resolvePrimaryEnvironmentHttpUrl("/") }).pipe(
      Effect.provide(PrimaryEnvironmentHttpLayer.layer),
      Effect.map(({ environmentId }) => `/${environmentId}/${encodeURIComponent(threadId)}`),
      Effect.orElseSucceed(() => "/"),
    ),
  );

/** Returns a handler that takes a collaborator link end to end; it returns false for any other link. */
export function useCollaboratorLinkPairingFork() {
  const gt = useGT();
  const messages = useMessages();
  const reportFailure = (error: unknown) =>
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Could not open the shared thread`,
        description: collaboratorErrorTextFork(error, messages) ?? gt`Failed to reach the host.`,
      }),
    );
  const router = useRouter();
  const connect = useAtomCommand(connectPairing, { reportFailure: false });
  const saveColleague = useSaveColleagueFork();
  return async (pairingUrl: string, paired = new Set<string>()): Promise<boolean> => {
    const threadId = linkThreadIdFork(pairingUrl);
    const invite = linkColleagueInviteFork(pairingUrl);
    if (!threadId && !invite) return false;
    const hostName = linkHostNameFork(pairingUrl);
    // A hosted link wraps the server it pairs with; the prompt names that server.
    let where: string;
    try {
      where = new URL(resolveRemotePairingTarget({ pairingUrl }).httpBaseUrl).origin;
    } catch (error) {
      reportFailure(error);
      return true;
    }
    // The link names its host unverified, so the real origin always shows beside it.
    const origin = hostName === undefined ? where : `${hostName} (${where})`;
    const question = !threadId
      ? gt`Save ${{ origin }} as a colleague? You then share threads with each other without a link.`
      : invite
        ? gt`Open the thread shared with you from ${{ origin }}, and save them as a colleague? Your messages run on their machine.`
        : gt`Open the thread shared with you from ${{ origin }}? Your messages run on their machine.`;
    // An invite that names nobody would save its host under their machine's label.
    const askName = invite !== undefined && hostName === undefined;
    const sharerName = askName ? await requestColleagueNameFork(question) : hostName;
    const confirmed = askName
      ? sharerName !== undefined
      : ((await requestConfirmDialog(question)) ?? false);
    if (!confirmed) return true;
    const result = await connect({ pairingUrl });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) reportFailure(squashAtomCommandFailure(result));
      return true;
    }
    paired.add(pairingUrl);
    setColleagueEnvironmentsFork((current) => ({
      ...current,
      [result.value]: current[result.value] ?? null,
    }));
    if (invite && sharerName) void saveColleague(result.value, invite, sharerName);
    if (!threadId) return true;
    toastManager.add({
      type: "success",
      title: gt`Shared thread added`,
      description: gt`It sits in your sidebar beside your own threads.`,
    });
    await router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(result.value, ThreadId.make(threadId))),
    });
    return true;
  };
}

// Links mid-pairing: pressing Add on the pasted link must not spend its one-time code again.
const pastedLinksPairing = new Set<string>();

/**
 * Takes a collaborator link typed or pasted where a backend address goes; false for anything else,
 * which the upstream pairing takes. `submit` takes only a whole link, so a partial one still gets
 * upstream's validation error.
 */
export function usePastedCollaboratorLinkFork() {
  const pair = useCollaboratorLinkPairingFork();
  const take = (value: string, setValue: (value: string) => void, onDone: () => void) => {
    const input = collaboratorLinkInputFork(value);
    if (input.kind === "other") return false;
    setValue(value);
    if (input.kind === "whole" && !pastedLinksPairing.has(input.link)) {
      pastedLinksPairing.add(input.link);
      void pair(input.link)
        .finally(() => pastedLinksPairing.delete(input.link))
        .then(onDone);
    }
    return true;
  };
  const submit = (value: string, onDone: () => void) =>
    collaboratorLinkInputFork(value).kind === "whole" && take(value, () => {}, onDone);
  return Object.assign(take, { submit });
}
