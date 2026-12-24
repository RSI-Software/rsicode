import { recordServerClock } from "@t3tools/client-runtime/clock";
import type { CollaboratorMentionFork } from "@t3tools/contracts/collaborator.fork";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it, vi } from "vite-plus/test";

import {
  clusterOfFork,
  mentionArrivedFork,
  mentionArrivesFork,
  mentionRevisionFork,
} from "./cardCluster.logic.fork";

// The page loads at this instant; it must hold before the module under test reads the clock.
const LOADED_AT = vi.hoisted(() => {
  const at = Date.parse("2026-06-01T12:00:00.000Z");
  vi.useFakeTimers({ toFake: ["Date"], now: at });
  return at;
});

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

it("a mention raised while open arrives once per raise, even from a host whose clock lags", () => {
  const host = EnvironmentId.make("lagging-host");
  const at = (ms: number) => new Date(LOADED_AT + ms).toISOString();
  recordServerClock(host, {
    serverTimeMs: LOADED_AT - 60_000,
    requestedAtMs: LOADED_AT,
    receivedAtMs: LOADED_AT,
  });
  const raised = { ...mention("Sam"), createdAt: at(-59_000) };
  expect(mentionArrivesFork(host, raised)).toBe(true);

  mentionArrivedFork(mentionRevisionFork(host, raised));
  expect(mentionArrivesFork(host, raised)).toBe(false);
  // Raised again at the same message: the host re-stamps it.
  expect(mentionArrivesFork(host, { ...raised, createdAt: at(-58_000) })).toBe(true);
});
