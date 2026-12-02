import {
  type CollaboratorMentionFork,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { clusterOfFork } from "./cardCluster.logic.fork";

const mention = (senderName: string, agent = false): CollaboratorMentionFork => ({
  threadId: ThreadId.make("thread"),
  messageId: `message-${senderName}`,
  senderName,
  createdAt: "2026-01-01T00:00:00.000Z",
  ...(agent && {
    sender: {
      kind: "agent" as const,
      providerInstanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
    },
  }),
});

it("orders people mentioned, typing, viewing, away; a sender who left shows as away", () => {
  const { people, agentMention } = clusterOfFork({
    participants: [
      { subject: "a", name: "Ana Away", state: "away" },
      { subject: "v", name: "Vic View", state: "viewing" },
      { subject: "host", state: "typing" },
    ],
    mentions: [mention("Sam Patel"), mention("Codex", true)],
    hostName: "Hana Host",
  });

  expect(people.map(({ name, state }) => [name, state])).toEqual([
    ["Sam Patel", "away"],
    ["Hana Host", "typing"],
    ["Vic View", "viewing"],
    ["Ana Away", "away"],
  ]);
  expect(agentMention?.senderName).toBe("Codex");
});
