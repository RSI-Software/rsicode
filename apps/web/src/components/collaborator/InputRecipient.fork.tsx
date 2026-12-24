// Fork-only (colleague-collab): a question for someone else in a shared thread. The card and a
// composer notice say who it waits for; only the person it waits for gets the question panel.
import { useAtomValue } from "@effect/atom-react";
import {
  type NeededFork,
  othersNeededFork,
} from "@t3tools/client-runtime/state/input-recipient-fork";
import type { ThreadPendingUserInput } from "@t3tools/client-runtime/state/thread-requests";
import type { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { HourglassIcon } from "lucide-react";
import { useState } from "react";

import { useQuietThreadShell } from "~/state/entities";
import type { ComposerBannerStackItem } from "../chat/ComposerBannerStack";
import { Button } from "../ui/button";
import { hostNamesAtomFork } from "./colleagueShare.fork";

export interface OthersQuestionFork {
  readonly people: NeededFork;
  readonly question: string;
  /** Opens the question here; absent for a viewer the server lets answer nothing. */
  readonly answer?: () => void;
}

/** Splits a thread's open questions into this viewer's own and the first one others must answer. */
export function useInputRecipientFork(
  environmentId: EnvironmentId,
  threadId: ThreadId | null,
  inputs: ThreadPendingUserInput[],
): { readonly mine: ThreadPendingUserInput[]; readonly othersQuestion: OthersQuestionFork | null } {
  const thread = useQuietThreadShell(threadId === null ? null : { environmentId, threadId });
  const [opened, setOpened] = useState<RuntimeRequestId | null>(null);
  if (thread === null || inputs.length === 0) return { mine: inputs, othersQuestion: null };
  const access = thread.collaboratorFork;
  const mayAnswer = access === undefined || access === "send";
  const others = inputs.flatMap((input) => {
    const people = mayAnswer && input.requestId === opened ? null : othersNeededFork(thread, input);
    return people === null ? [] : [{ input, people }];
  });
  const [first] = others;
  if (first === undefined) return { mine: inputs, othersQuestion: null };
  return {
    mine: inputs.filter((input) => !others.some((other) => other.input === input)),
    othersQuestion: {
      people: first.people,
      question: first.input.questions.map(({ question }) => question).join("\n"),
      ...(mayAnswer && { answer: () => setOpened(first.input.requestId) }),
    },
  };
}

/** "Waiting for Sam"; the host's own name when known. */
function useWaitingForFork(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const hostNames = useAtomValue(hostNamesAtomFork);
  const host = environmentId === null ? undefined : hostNames.get(environmentId);
  return (people: NeededFork, separator?: string) => {
    const names = people.map(({ subject, name }) => (subject === "host" ? host : name));
    if (names.length === 1 && names[0] === undefined) return gt`Waiting for the host`;
    const known = names.map((name) => name ?? gt`The host`);
    const name =
      separator === undefined && known.length > 1
        ? `${known[0]} +${known.length - 1}`
        : known.join(separator);
    return gt`Waiting for ${{ name }}`;
  };
}

/** Names who a waiting row waits for, in place of its plain "Waiting". */
export function useWaitingRowLabelFork(environmentId: EnvironmentId) {
  const waitingFor = useWaitingForFork(environmentId);
  return (
    people: NeededFork | undefined,
    presentation: { readonly icon: string; label: string } | null,
  ): void => {
    if (people?.length && presentation?.icon === "waiting") presentation.label = waitingFor(people);
  };
}

/** The composer notice for a question that waits for someone else. */
export function useOthersQuestionBannerFork(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const waitingFor = useWaitingForFork(environmentId);
  return (question: OthersQuestionFork): ComposerBannerStackItem => ({
    id: "input-recipient",
    variant: "info",
    group: "attention",
    icon: <HourglassIcon />,
    title: waitingFor(question.people, ", "),
    description: question.question,
    actions: question.answer && (
      <Button size="xs" variant="ghost" onClick={question.answer}>
        {gt`Answer`}
      </Button>
    ),
  });
}
