// Fork-only (colleague-collab): the thread details card lists who the thread is shared with. The
// host switches each between Needs approval and Can send; a collaborator reads the list, with the
// host, and the thread's linked artifacts, which otherwise ride the host-only branch row.
import { useAtomValue } from "@effect/atom-react";
import { selectEnvironmentQueryData } from "@t3tools/client-runtime/state/runtime";
import type { CollaboratorAccessFork, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { UserPlusIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { cn } from "~/lib/utils";
import { colleaguesAtom, colleaguesServedFork } from "~/state/colleagues.fork";
import { useQuietThreadShell, useServerConfigs } from "~/state/entities";
import { useEnvironmentQuery, useEnvironmentQuerySelector } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { ThreadDetailsControl } from "../chat/ThreadDetailsControl";
import { ThreadDetailsSection } from "../chat/ThreadDetailsSection";
import { THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS } from "../chat/threadDetailsPanelStyles";
import { ThreadDetailsArtifactRowsFork } from "../threadArtifacts/ThreadArtifactBadge.fork";
import { Switch } from "../ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ACCESS, setAccessCommand, threadSharesSubscription } from "./collaboratorAccess.fork";
import {
  collaboratorsServedFork,
  openCollaboratorShareDialog,
} from "./collaboratorShareDialogState.fork";
import { PersonAvatarFork, usePersonGitHubLoginFork } from "./PersonAvatar.fork";

interface ThreadCollaboratorsPanelProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

export function ColleagueThreadArtifactsFork({
  show,
  ...threadRef
}: ThreadCollaboratorsPanelProps & { readonly show: boolean }) {
  const gt = useGT();
  const artifacts = useQuietThreadShell(threadRef)?.artifacts;
  return show && artifacts?.length ? (
    <ThreadDetailsSection
      headingId="thread-details-artifacts-heading"
      title={gt`Artifacts`}
      showHeading={false}
    >
      <div className="flex flex-col">
        <ThreadDetailsArtifactRowsFork threadRef={threadRef} artifacts={artifacts} />
      </div>
    </ThreadDetailsSection>
  ) : null;
}

export function ThreadCollaboratorsPanelFork({
  show,
  collaborator,
  ...props
}: ThreadCollaboratorsPanelProps & { readonly show: boolean; readonly collaborator: boolean }) {
  // A stock server shows nothing here.
  const canShare = useAtomValue(setAccessCommand.permissionAtom(props.environmentId));
  const served = collaboratorsServedFork(useServerConfigs(), props.environmentId);
  return show && (canShare || collaborator) && served ? (
    <ThreadCollaboratorsList
      key={`${props.environmentId}:${props.threadId}`}
      readOnly={!canShare}
      {...props}
    />
  ) : null;
}

function ThreadCollaboratorsList({
  environmentId,
  threadId,
  readOnly,
}: ThreadCollaboratorsPanelProps & { readonly readOnly: boolean }) {
  const gt = useGT();
  const messages = useMessages();
  const sharesAtom = threadSharesSubscription({ environmentId, input: { threadId } });
  const shares = useEnvironmentQuerySelector(sharesAtom, selectEnvironmentQueryData);
  const setAccess = useAtomCommand(setAccessCommand);
  const [busySubject, setBusySubject] = useState<string | null>(null);
  const loginOf = usePersonGitHubLoginFork(environmentId);
  // My own saved colleagues; anyone else I shared with holds a guest link. Unknown until it loads.
  const configs = useServerConfigs();
  const colleagues = useEnvironmentQuery(
    !readOnly && colleaguesServedFork(configs, environmentId)
      ? colleaguesAtom(environmentId)
      : null,
  ).data;
  const isGuest = (subject: string) =>
    colleagues != null && !colleagues.some((colleague) => colleague.subject === subject);

  const sharedWith = shares?.sharedWith ?? [];
  const host = readOnly ? shares?.host : undefined;
  if (sharedWith.length === 0 && host === undefined) return null;

  const changeAccess = async (subject: string, access: CollaboratorAccessFork) => {
    setBusySubject(subject);
    await setAccess({ environmentId, input: { threadId, subject, access } });
    setBusySubject(null);
  };

  const person = (
    key: string,
    name: string,
    githubLogin: string | undefined,
    detail: string,
    control?: ReactNode,
  ) => (
    <li
      key={key}
      className={cn("flex items-center rounded-lg py-1.5", THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS)}
    >
      <PersonAvatarFork name={name} githubLogin={githubLogin} />
      <div className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-foreground/80">{name}</span>
        <p className="truncate text-2xs text-muted-foreground">{detail}</p>
      </div>
      {control}
    </li>
  );

  return (
    <ThreadDetailsSection
      headingId="thread-details-collaborators-heading"
      title={gt`Collaborators`}
      actions={
        readOnly ? undefined : (
          <Tooltip>
            <TooltipTrigger
              render={
                <ThreadDetailsControl
                  size="icon-xs"
                  variant="ghost"
                  part="icon"
                  aria-label={gt`Share with collaborator`}
                  onClick={() => openCollaboratorShareDialog({ environmentId, threadId })}
                >
                  <UserPlusIcon className="size-3.5" />
                </ThreadDetailsControl>
              }
            />
            <TooltipPopup>{gt`Share with collaborator`}</TooltipPopup>
          </Tooltip>
        )
      }
    >
      <ul className="m-0 list-none p-0">
        {host === undefined ? null : person("host", host, loginOf("host"), gt`Host`)}
        {sharedWith.map((collaborator) =>
          person(
            collaborator.subject,
            collaborator.name,
            loginOf(collaborator.subject),
            isGuest(collaborator.subject)
              ? gt`${{ access: messages(ACCESS[collaborator.access].label) }} · Guest`
              : messages(ACCESS[collaborator.access].label),
            readOnly ? null : (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Switch
                      checked={collaborator.access === "send"}
                      disabled={busySubject !== null}
                      aria-label={gt`Let ${{ name: collaborator.name }} send without approval`}
                      onCheckedChange={(send) =>
                        void changeAccess(collaborator.subject, send ? "send" : "approve")
                      }
                    />
                  }
                />
                <TooltipPopup side="left">
                  {collaborator.access === "send"
                    ? gt`Turn off to approve each message first`
                    : gt`Turn on to let messages reach the agent at once`}
                </TooltipPopup>
              </Tooltip>
            ),
          ),
        )}
      </ul>
    </ThreadDetailsSection>
  );
}
