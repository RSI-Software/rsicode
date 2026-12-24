// Fork-only (colleague-collab): what the host did with a collaborator's message, shown to them.
// A sent one marks the message, queued or in the transcript; a reply quotes it above the host's
// answer; a dismissed one, or an answered ask for Can send, stays until cleared.
import { useAtomValue } from "@effect/atom-react";
import {
  type CollaboratorMessageFork,
  isCollaboratorSessionFork,
} from "@t3tools/contracts/collaborator.fork";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import { assistantCitationsToPlainText } from "@t3tools/shared/assistantCitations";
import { part, plural, T, useGT, Var } from "gt-react";
import { CheckIcon, CircleSlashIcon, ReplyIcon, XIcon } from "lucide-react";

import { environmentSession } from "~/state/session";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { TimelineRowTimestamp } from "../chat/TimelineRowParts";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/** A dismissed message or answered ask in the waiting list, with the way to clear it. */
export function AnsweredMessageFork({
  message,
  timestampFormat,
  busy,
  onClear,
}: {
  readonly message: CollaboratorMessageFork;
  readonly timestampFormat: TimestampFormat;
  readonly busy: boolean;
  readonly onClear: () => void;
}) {
  const gt = useGT();
  const granted = message.outcome === "granted";
  return (
    <li className="flex w-full flex-col items-end gap-1">
      <div className="flex min-w-0 max-w-[80%] flex-col rounded-2xl border border-dashed border-border px-3 py-2 text-muted-foreground/70 text-sm">
        <p className="whitespace-pre-wrap wrap-anywhere">
          {message.asksAccessFork
            ? gt`You asked for Can send`
            : assistantCitationsToPlainText(message.text)}
        </p>
      </div>
      <div className="flex items-center gap-0.5 pe-1 text-muted-foreground text-xs">
        <span className="me-1 flex items-center px-1">
          <TimelineRowTimestamp
            createdAt={message.submittedAt}
            timestampFormat={timestampFormat}
            alwaysVisible
          />
        </span>
        <span className="flex items-center gap-1 px-1">
          {granted ? (
            <CheckIcon aria-hidden className="size-3" />
          ) : (
            <CircleSlashIcon aria-hidden className="size-3" />
          )}
          {granted ? (
            gt`Granted by the host`
          ) : message.asksAccessFork ? (
            gt`Declined by the host`
          ) : (
            <T>Dismissed by the host</T>
          )}
        </span>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                disabled={busy}
                aria-label={message.asksAccessFork ? gt`Clear answer` : gt`Clear dismissed message`}
                onClick={onClear}
              />
            }
          >
            <XIcon />
          </TooltipTrigger>
          <TooltipPopup>
            <T>Clear</T>
          </TooltipPopup>
        </Tooltip>
      </div>
    </li>
  );
}

/** The waiting list's name: how many still wait, or that the host answered them all. */
export function useWaitingListLabelFork(messages: ReadonlyArray<CollaboratorMessageFork>) {
  const gt = useGT();
  const count = messages.filter((message) => message.outcome === undefined).length;
  return count === 0
    ? gt`Answered by the host`
    : gt`${plural({ count }, { one: part`${{ count }} message waiting for the host`, other: part`${{ count }} messages waiting for the host` })}`;
}

/** Beside a collaborator's message the host sent from the waiting list, on collaborators' screens. */
export function CollaboratorSentByHostFork({
  context,
  environmentId,
}: {
  readonly context: OrchestrationMessageContext | undefined;
  readonly environmentId: EnvironmentId;
}) {
  return context?.collaboratorFork?.sentByHost === true ? (
    <SentByHost environmentId={environmentId} />
  ) : null;
}

function SentByHost({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const session = useAtomValue(environmentSession.sessionStateAtom(environmentId));
  // The host sent it, so only collaborators need telling.
  if (session._tag !== "Success" || !isCollaboratorSessionFork(session.value)) {
    return null;
  }
  return (
    <p className="me-1 flex items-center gap-1 text-muted-foreground text-xs">
      <CheckIcon aria-hidden className="size-3" />
      <T>Sent by the host</T>
    </p>
  );
}

/** Above the host's reply to a waiting message: whose message it answers, and its words. */
export function CollaboratorReplyQuoteFork({
  context,
}: {
  readonly context: OrchestrationMessageContext | undefined;
}) {
  const replyTo = context?.collaboratorFork?.replyTo;
  if (replyTo === undefined) return null;
  return (
    <figure className="me-1 flex max-w-[80%] flex-col items-end gap-0.5 text-muted-foreground text-xs">
      <figcaption className="flex items-center gap-1">
        <ReplyIcon aria-hidden className="size-3" />
        <T>
          Replied to <Var>{replyTo.name}</Var>
        </T>
      </figcaption>
      <blockquote className="line-clamp-2 whitespace-pre-wrap wrap-anywhere border-e-2 border-guest/50 pe-2 text-end">
        {assistantCitationsToPlainText(replyTo.text)}
      </blockquote>
    </figure>
  );
}
