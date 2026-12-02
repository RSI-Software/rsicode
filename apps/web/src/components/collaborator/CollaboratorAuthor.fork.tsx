// Fork-only (colleague-collab): on a collaborator's copy, the host's messages carry the host's name,
// as saved with the colleague, or "the host"; never "You".
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { use } from "react";

import { useThreadRouteRef } from "~/hooks/useThreadRouteTarget";
import { useServerConfigs } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { MessageAuthorHeading } from "../chat/TimelineRowParts";
import { TimelineRowCtx, type TimelineRowSharedState } from "../chat/timelineRowContext";
import type { resolveUserMessagePresentation } from "@t3tools/client-runtime/user-message";
import { threadSharesSubscription, useCollaboratorSessionFork } from "./collaboratorAccess.fork";
import { collaboratorsServedFork } from "./collaboratorShareDialogState.fork";
import { PersonAvatarFork, usePersonGitHubLoginFork } from "./PersonAvatar.fork";
import { useSharerNamesFork } from "./SharedThreadCard.fork";

type Attribution = ReturnType<typeof resolveUserMessagePresentation>["attribution"];

function useHostLabel(environmentId: EnvironmentId) {
  const gt = useGT();
  const name = useSharerNamesFork().get(environmentId);
  return { name, label: name === undefined ? gt`The host` : gt`${{ name }} (host)` };
}

/** Above the host's message on a collaborator's copy. `announce` reads it out where no heading does. */
export function HostMessageNameFork({
  environmentId,
  attribution,
  announce = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly attribution: Attribution | undefined;
  readonly announce?: boolean;
}) {
  const collaborator = useCollaboratorSessionFork(environmentId);
  return collaborator && attribution === null ? (
    <HostName environmentId={environmentId} announce={announce} />
  ) : null;
}

function HostName({
  environmentId,
  announce,
}: {
  readonly environmentId: EnvironmentId;
  readonly announce: boolean;
}) {
  const { name, label } = useHostLabel(environmentId);
  const githubLogin = usePersonGitHubLoginFork(environmentId)("host");
  return (
    <p className="me-1 text-2xs text-muted-foreground" aria-hidden={announce ? undefined : true}>
      <PersonAvatarFork
        name={name ?? label}
        githubLogin={githubLogin}
        size={14}
        className={INLINE_AVATAR_CLASS}
      />
      <span aria-hidden>{name ?? label}</span>
      <span className="sr-only">{label}</span>
    </p>
  );
}

/** A collaborator's own messages carry their name, so each "You" heading on their copy is the host's. */
export function useHostHeadingFork(heading: string) {
  const gt = useGT();
  const environmentId = use(TimelineRowCtx).activeThreadEnvironmentId;
  const collaborator = useCollaboratorSessionFork(environmentId);
  return collaborator && heading === gt({ context: "author of the user's own message" })`You` ? (
    <HostHeading environmentId={environmentId} />
  ) : null;
}

function HostHeading({ environmentId }: { readonly environmentId: EnvironmentId }) {
  return <MessageAuthorHeading>{useHostLabel(environmentId).label}</MessageAuthorHeading>;
}

const INLINE_AVATAR_CLASS = "me-1 inline-grid align-middle";

/**
 * The face beside a guest's or collaborator's name above their message. The message carries only
 * their name, so it is matched among the thread's people for their subject; none on a page with no
 * thread, as a guest's own.
 */
export function GuestPictureFork({ name }: { readonly name: string }) {
  const row = use(TimelineRowCtx) as TimelineRowSharedState | null;
  const routeThread = useThreadRouteRef();
  const thread = row?.threadRef ?? routeThread;
  const environmentId = thread?.environmentId ?? null;
  const configs = useServerConfigs();
  const served = environmentId !== null && collaboratorsServedFork(configs, environmentId);
  const shares = useEnvironmentQuery(
    thread !== null && served
      ? threadSharesSubscription({
          environmentId: thread.environmentId,
          input: { threadId: thread.threadId },
        })
      : null,
  ).data;
  const loginOf = usePersonGitHubLoginFork(environmentId);
  if (thread === null) return null;
  const matches = shares?.sharedWith.filter((person) => person.name === name) ?? [];
  return (
    <PersonAvatarFork
      name={name}
      githubLogin={matches.length === 1 ? loginOf(matches[0]!.subject) : undefined}
      size={14}
      className={INLINE_AVATAR_CLASS}
    />
  );
}
