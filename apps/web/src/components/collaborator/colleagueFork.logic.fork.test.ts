import {
  type PreparedConnection,
  PrimaryConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { Persistence } from "@t3tools/client-runtime/platform";
import {
  colleagueForkMessagesFork,
  readColleagueThreadFork,
} from "@t3tools/client-runtime/state/colleague-thread-read";
import { ThreadSnapshotLoader } from "@t3tools/client-runtime/state/threads";
import type { AuthEnvironmentScope } from "@t3tools/contracts/auth";
import {
  COLLABORATOR_SCOPES,
  type CollaboratorAttributionFork,
} from "@t3tools/contracts/collaborator.fork";
import { ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import { EnvironmentId, MessageId, ProjectId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadDetailSnapshot } from "@t3tools/contracts/orchestrationV2";
import type { RepositoryIdentity } from "@t3tools/contracts/environment";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as HttpClient from "effect/http/HttpClient";

import { makeThreadProjectionFixture } from "../../test-fixtures";
import { forkDestinationsFork, matchingProjectFork } from "./colleagueFork.logic.fork";

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("alex"),
  label: "Alex",
  httpBaseUrl: "https://alex.example.test",
  wsBaseUrl: "wss://alex.example.test",
});
const PREPARED: PreparedConnection = {
  environmentId: TARGET.environmentId,
  label: TARGET.label,
  httpBaseUrl: TARGET.httpBaseUrl,
  socketUrl: TARGET.wsBaseUrl,
  httpAuthorization: null,
  target: TARGET,
};
const PROJECTION = makeThreadProjectionFixture();
const THREAD_ID = PROJECTION.thread.id;
const AT = DateTime.makeUnsafe("2026-11-27T00:00:00.000Z");

const row = (
  text: string,
  ordinal: number,
  type: "user_message" | "assistant_message",
  said?: CollaboratorAttributionFork,
) => ({
  position: ordinal,
  visibility: "local" as const,
  sourceThreadId: THREAD_ID,
  sourceItemId: TurnItemId.make(`item-${ordinal}`),
  item: {
    id: TurnItemId.make(`item-${ordinal}`),
    threadId: THREAD_ID,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed" as const,
    title: null,
    startedAt: AT,
    completedAt: AT,
    updatedAt: AT,
    messageId: MessageId.make(`message-${ordinal}`),
    text,
    ...(type === "user_message"
      ? {
          type,
          createdBy: "user" as const,
          creationSource: "web" as const,
          inputIntent: "turn_start" as const,
          ...(said === undefined
            ? {}
            : { context: { version: 1 as const, records: [], collaboratorFork: said } }),
          // An empty text stands for an image-only message.
          attachments:
            text === ""
              ? [
                  {
                    type: "image" as const,
                    id: "img",
                    name: "plan.png",
                    mimeType: "image/png",
                    sizeBytes: 1,
                  },
                ]
              : [],
        }
      : { type, streaming: false }),
  },
});

const snapshot = (texts: ReadonlyArray<string>, hasMoreHistory: boolean) =>
  ({
    snapshotSequence: 1,
    projection: {
      ...PROJECTION,
      visibleTurnItems: texts.map((text, index) =>
        row(text, index + 1, index % 2 === 0 ? "user_message" : "assistant_message"),
      ),
    },
    hasMoreHistory,
  }) satisfies OrchestrationV2ThreadDetailSnapshot;

/** Reads with the host answering `host` (absent: offline) over a device copy `copy`. */
const read = (input: {
  readonly host?: OrchestrationV2ThreadDetailSnapshot | null;
  readonly copy?: OrchestrationV2ThreadDetailSnapshot;
}) =>
  readColleagueThreadFork(
    TARGET.environmentId,
    input.host === undefined ? Option.none() : Option.some(PREPARED),
    THREAD_ID,
  ).pipe(
    Effect.provideService(
      Persistence.EnvironmentCacheStore,
      Persistence.EnvironmentCacheStore.of({
        loadShell: () => Effect.succeedNone,
        saveShell: () => Effect.void,
        loadThread: () => Effect.succeed(Option.fromNullishOr(input.copy)),
        saveThread: () => Effect.void,
        saveThreadIfNewer: () => Effect.succeed(false),
        removeThread: () => Effect.void,
        loadServerConfig: () => Effect.succeedNone,
        saveServerConfig: () => Effect.void,
        loadVcsRefs: () => Effect.succeedNone,
        saveVcsRefs: () => Effect.void,
        removeVcsRefs: () => Effect.void,
        clearVcsRefs: () => Effect.void,
        clear: () => Effect.void,
      }),
    ),
    Effect.provideService(
      ThreadSnapshotLoader,
      ThreadSnapshotLoader.of({
        load: () =>
          Effect.succeed(
            input.host == null
              ? { _tag: "unavailable" as const }
              : {
                  _tag: "present" as const,
                  snapshot: input.host,
                  history: { historyCursor: null, hasMoreHistory: false },
                },
          ),
      }),
    ),
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make(() => Effect.die("no history page in these threads")),
    ),
  );

describe("forking a colleague's thread", () => {
  it.effect("reads the host while it answers, else this device's copy, else nothing", () =>
    Effect.gen(function* () {
      const copy = snapshot(["plan", "reply", ""], true);
      const live = yield* read({ host: snapshot(["plan", "reply", "follow-up"], false), copy });
      expect(live).toMatchObject({ source: "host", partial: false });
      expect(live.messages.map(({ role, text }) => `${role}:${text}`)).toEqual([
        "user:plan",
        "assistant:reply",
        "user:follow-up",
      ]);

      // An unreachable host falls back to the copy, which lacks its oldest messages.
      for (const host of [undefined, null]) {
        const offline = yield* read({ ...(host === undefined ? {} : { host }), copy });
        expect(offline).toMatchObject({ source: "copy", partial: true });
        expect(offline.messages.map(({ text, attachments }) => [text, attachments.length])).toEqual(
          [
            ["plan", 0],
            ["reply", 0],
            ["", 1],
          ],
        );
      }

      expect(yield* read({})).toEqual({ messages: [], partial: false, source: "none" });
    }),
  );

  it.effect("sends the attachments it copied and names the rest", () =>
    Effect.gen(function* () {
      const file = (name: string) => ({
        type: "file" as const,
        id: ChatAttachmentId.make(name.replace(/\W/g, "-")),
        name,
        mimeType: "application/pdf",
        sizeBytes: 1,
      });
      const createdAt = "2026-11-27T00:00:00.000Z";
      const forked = yield* colleagueForkMessagesFork(
        [
          {
            role: "user",
            text: "See both",
            createdAt,
            attachments: [file("a.pdf"), file("b.pdf")],
          },
          { role: "user", text: "", createdAt, attachments: [file("gone.pdf")] },
          { role: "assistant", text: "Read them", createdAt, attachments: [] },
        ],
        (attachment) =>
          attachment.name === "a.pdf"
            ? Effect.succeed({ ...attachment, id: ChatAttachmentId.make("pending-a") })
            : attachment.name === "b.pdf"
              ? Effect.fail("host gone")
              : Effect.succeed(null),
        { host: "Jordan", you: null },
      );
      expect(forked.missingAttachments).toEqual(["b.pdf", "gone.pdf"]);
      expect(
        forked.messages.map(({ text, attachments }) => [text, attachments?.map(({ id }) => id)]),
      ).toEqual([
        ["See both\n\n[Not copied: b.pdf]", ["pending-a"]],
        ["[Not copied: gone.pdf]", undefined],
        ["Read them", undefined],
      ]);
    }),
  );

  it.effect("copies what each person typed, under their name, live and from the copy", () =>
    Effect.gen(function* () {
      // Alex forks Jordan's thread: Jordan's lines, plain or attributed, are the host's.
      const items = [
        row("[Alex, a collaborator…]\n\nShip it?", 1, "user_message", {
          name: "Alex",
          text: "Ship it?",
          subject: "colleague:alex",
        }),
        row("[Jordan, the owner…]\n\nNot yet", 2, "user_message", {
          name: "Jordan",
          text: "Not yet",
          host: true,
        }),
        row("[Jordan, the owner… in reply…]\n\nFriday", 3, "user_message", {
          name: "Jordan",
          text: "Friday",
          host: true,
          replyTo: { name: "Alex", text: "When?" },
        }),
        row("Before sharing", 4, "user_message"),
        // Another Alex, and a line from before lines were signed: neither is the forker's.
        row("[Alex, a collaborator…]\n\nMe too", 5, "user_message", {
          name: "Alex",
          text: "Me too",
          subject: "colleague:alex-2",
        }),
        row("[Alex, a collaborator…]\n\nEarlier", 6, "user_message", {
          name: "Alex",
          text: "Earlier",
        }),
      ];
      const thread = {
        ...snapshot([], false),
        projection: { ...PROJECTION, visibleTurnItems: items },
      };
      for (const source of [{ host: thread }, { copy: thread }]) {
        const { messages } = yield* read(source);
        const copy = (you: string | null) =>
          colleagueForkMessagesFork(messages, () => Effect.succeed(null), { host: "Jordan", you });
        const lines = (yield* copy("colleague:alex")).messages.map(({ text, author, replyTo }) => [
          text,
          author,
          replyTo?.name,
        ]);
        expect(lines).toEqual([
          ["Ship it?", undefined, undefined],
          ["Not yet", "Jordan", undefined],
          ["Friday", "Jordan", "Alex"],
          ["Before sharing", "Jordan", undefined],
          ["Me too", "Alex", undefined],
          ["Earlier", "Alex", undefined],
        ]);
        // Not knowing who forks, every line keeps its author's name.
        expect((yield* copy(null)).messages[0]?.author).toBe("Alex");
      }
    }),
  );

  it("preselects the one project here with the colleague's repository", () => {
    const identity = (canonicalKey: string): RepositoryIdentity => ({
      canonicalKey,
      locator: { source: "git-remote", remoteName: "origin", remoteUrl: canonicalKey },
    });
    const project = (id: string, key: string | null) => ({
      id: ProjectId.make(id),
      repositoryIdentity: key === null ? null : identity(key),
    });
    const source = { repositoryIdentity: identity("github.com/acme/launch") };
    expect(
      matchingProjectFork(source, [
        project("scratch", null),
        project("launch", "github.com/acme/launch"),
        project("other", "github.com/acme/other"),
      ]),
    ).toBe(ProjectId.make("launch"));
    expect(
      matchingProjectFork(source, [
        project("launch", "github.com/acme/launch"),
        project("launch-copy", "github.com/acme/launch"),
      ]),
    ).toBeNull();
    expect(
      matchingProjectFork(undefined, [project("launch", "github.com/acme/launch")]),
    ).toBeNull();
  });

  it("offers projects on every machine of mine that allows the fork, whichever saves colleagues", () => {
    // Before: only the save machine's projects showed, so saving on an empty machine hid them all.
    const at = (environmentId: string, archivedAt: string | null = null) => ({
      environmentId: EnvironmentId.make(environmentId),
      archivedAt,
    });
    const grant = (
      ...permissions: AuthEnvironmentScope[]
    ): {
      authenticated: boolean;
      permissions: AuthEnvironmentScope[];
      collaboratorFork?: true;
    } => ({
      authenticated: true,
      permissions,
    });
    const destinations = forkDestinationsFork(
      [
        at("laptop"),
        at("laptop", "2026-11-27T00:00:00.000Z"),
        at("reader"),
        at("logan"),
        at("desk"),
      ],
      new Map([
        [
          EnvironmentId.make("laptop"),
          grant("orchestration:read", "orchestration:operate", "access:read"),
        ],
        [EnvironmentId.make("reader"), grant("orchestration:read")],
        [EnvironmentId.make("logan"), { ...grant(...COLLABORATOR_SCOPES), collaboratorFork: true }],
        // A pairing with the share link's scopes is still my machine: only the server's flag marks a guest.
        [EnvironmentId.make("desk"), grant(...COLLABORATOR_SCOPES)],
      ]),
    );
    expect(destinations).toEqual([at("laptop"), at("desk")]);
  });
});
