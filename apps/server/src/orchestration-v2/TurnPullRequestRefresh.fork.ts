import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestRef } from "@t3tools/contracts/pullRequest";
import * as Effect from "effect/Effect";

import type * as PullRequestService from "../pullRequest/PullRequestService.ts";
import {
  normalizeThreadPullRequestKey,
  visibleThreadPullRequests,
} from "../sourceControl/threadPullRequests.ts";
import type * as ProjectionStore from "./ProjectionStore.ts";

export type TurnFork = Pick<OrchestrationV2Run, "id" | "threadId">;

const MAX_COMMANDS = 200;
const HOST_CLI = /(?<![\w.-])(?:gh|glab|az|cafe)\s|api\.github\.com/u;
const HOST_READS =
  /(?<![\w.-])gh\s+(?:(?:-R|--repo)[\s=]\S+\s+)?(?:pr\s+(?:view|list|checks|diff|status)|run\s+(?:view|list|watch|download)|issue\s+(?:view|list|status)|release\s+(?:view|list|download)|repo\s+(?:view|list|clone)|workflow\s+(?:view|list)|search|auth|api)(?=\s|$)/gu;
const API_CALL = /(?<![\w.-])gh\s+(?:(?:-R|--repo)[\s=]\S+\s+)?api\s/u;
const API_WRITE_FLAG = /\s["']?(?:-[XfF]|--(?:method|field|raw-field|input)\b)/u;

/** True unless every host CLI call in the command is a known read, so doubt refreshes too much. */
export const mayWriteToHostFork = (command: string): boolean =>
  HOST_CLI.test(command.replace(HOST_READS, "")) ||
  (API_CALL.test(command) && API_WRITE_FLAG.test(command));

/**
 * Refreshes the pull requests a finished turn can have changed. A host CLI can edit any pull
 * request, so a turn that may have written with one refreshes the whole project. Any other turn
 * refreshes only its own thread's: every open reader pays a host read for each refresh, and all
 * threads share one host quota.
 */
export const refreshAfterTurnFork =
  (services: {
    readonly projections: Pick<
      ProjectionStore.ProjectionStoreV2["Service"],
      "getThreadShell" | "getTurnItemTail"
    >;
    readonly pullRequests: Pick<
      PullRequestService.PullRequestService["Service"],
      "invalidate" | "refreshAfterTurn"
    >;
  }) =>
  (projectId: ProjectId, turn: TurnFork): Effect.Effect<void> =>
    Effect.gen(function* () {
      const commands = yield* services.projections.getTurnItemTail(turn.threadId, {
        runIds: [turn.id],
        types: ["command_execution"],
        limit: MAX_COMMANDS,
      });
      const mayHaveWritten =
        commands.length === MAX_COMMANDS ||
        commands.some(
          (item) => item.type === "command_execution" && mayWriteToHostFork(item.input),
        );
      const thread = mayHaveWritten
        ? null
        : yield* services.projections.getThreadShell(turn.threadId);
      if (thread === null) return yield* services.pullRequests.refreshAfterTurn(projectId);

      const references = new Map<string, PullRequestRef>();
      const add = (reference: PullRequestRef) =>
        references.set(`${reference.repository.toLowerCase()}#${reference.number}`, reference);
      for (const linked of [thread.linkedPullRequest, thread.branchPullRequest]) {
        if (linked) {
          const { repository, number } = linked;
          add({ projectId: linked.projectId, repository, number });
        }
      }
      for (const link of visibleThreadPullRequests(thread.pullRequests ?? [])) {
        if (link.snapshot?.state === "merged") continue;
        const { host } = normalizeThreadPullRequestKey(link);
        add({ projectId, host, repository: link.repository, number: link.number });
      }
      yield* Effect.forEach(
        references.values(),
        (reference) =>
          services.pullRequests.invalidate({ reference }, { notifyReaders: true, reason: "turn" }),
        { discard: true },
      );
    }).pipe(
      Effect.catch(() => services.pullRequests.refreshAfterTurn(projectId)),
      Effect.withSpan("RunFinalizationService.refreshAfterTurn"),
    );
