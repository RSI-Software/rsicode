// Fork-only: the fork's WS RPC handlers, spread into upstream's handler table in `ws.ts`
// (`upstream-fixes/ws-rpc-handlers`). Upstream registers that table as two smaller groups to stay
// under TypeScript's instantiation limit, so the fork's handlers ride the same table.
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RpcGroup from "effect/rpc/RpcGroup";
import type { AuthEnvironmentScope } from "@t3tools/contracts/auth";
import type { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { RpcScopeAuthorization, WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import { wsRpcsFork } from "@t3tools/contracts/rpc.fork";

import {
  collaboratorConfigHandlersFork,
  type CollaboratorConfigHandlersFork,
} from "./collaborator/CollaboratorConfig.fork.ts";
import { isCollaboratorSubject } from "./collaborator/collaboratorSubject.fork.ts";
import * as CollaboratorShares from "./collaborator/CollaboratorShares.fork.ts";
import * as Colleagues from "./collaborator/Colleagues.fork.ts";
import * as ColleagueThreadFork from "./collaborator/ColleagueThreadFork.fork.ts";
import * as IssueService from "./issue/IssueService.ts";
import { RpcInstrumentation } from "./observability/RpcInstrumentation.ts";
import * as PullRequestService from "./pullRequest/PullRequestService.ts";
import type { WsConnectionContext } from "./ws.ts";

// The middleware only types the handlers; `RpcServer.make` runs upstream's full group, whose
// middleware wraps these RPCs too.
const WsRpcGroupFork = RpcGroup.make(...wsRpcsFork)
  .middleware(RpcScopeAuthorization)
  .middleware(RpcInstrumentation);

type SharesFork = CollaboratorShares.CollaboratorSharesFork["Service"];
type GuardedHandlersFork = Parameters<SharesFork["wrapHandlers"]>[1] &
  CollaboratorConfigHandlersFork;

export const guardWsRpcHandlersFork =
  (collaborators: SharesFork, connection: WsConnectionContext) =>
  <Services, Failure, Input>(layer: Layer.Layer<Services, Failure, Input>) =>
    Layer.flatMap(layer, (context) => {
      const { subject } = connection.session;
      const entries = new Map<string, unknown>(context.mapUnsafe);
      const lookup = (tag: string) => {
        const rpc = WsRpcGroup.requests.get(tag);
        const entry = rpc && entries.get(rpc.key);
        if (!rpc || !entry || typeof entry !== "object" || !("handler" in entry)) {
          throw new Error(`Missing WebSocket handler: ${tag}`);
        }
        return { key: rpc.key, entry };
      };
      const original = <Tag extends keyof GuardedHandlersFork>(tag: Tag) =>
        lookup(tag).entry.handler as GuardedHandlersFork[Tag];
      const methods = ORCHESTRATION_V2_WS_METHODS;
      const wrapped = collaborators.wrapHandlers(subject, {
        [methods.dispatchCommand]: original(methods.dispatchCommand),
        [methods.launchThread]: original(methods.launchThread),
        [methods.subscribeShell]: original(methods.subscribeShell),
        [methods.subscribeThread]: original(methods.subscribeThread),
        [methods.subscribeCommandOutput]: original(methods.subscribeCommandOutput),
        [methods.getArchivedShellSnapshot]: original(methods.getArchivedShellSnapshot),
      });
      const config = isCollaboratorSubject(subject)
        ? collaboratorConfigHandlersFork({
            [WS_METHODS.serverGetConfig]: original(WS_METHODS.serverGetConfig),
            [WS_METHODS.subscribeServerConfig]: original(WS_METHODS.subscribeServerConfig),
            [WS_METHODS.subscribeServerLifecycle]: original(WS_METHODS.subscribeServerLifecycle),
          })
        : {};
      for (const [tag, handler] of Object.entries({ ...wrapped, ...config })) {
        const { key, entry } = lookup(tag);
        entries.set(key, { ...entry, handler });
      }
      const authorize = Effect.service(RpcScopeAuthorization).pipe(collaborators.guardRpc(subject));
      return Layer.merge(
        Layer.succeedContext(Context.makeUnsafe<Services>(entries)),
        Layer.effect(RpcScopeAuthorization, authorize).pipe(Layer.provide(connection.middleware)),
      );
    });

export const makeWsRpcHandlersFork = Effect.fn("makeWsRpcHandlersFork")(function* (session: {
  readonly subject: string;
  readonly sessionId: AuthSessionId;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
}) {
  const pullRequests = yield* PullRequestService.PullRequestService;
  const issues = yield* IssueService.IssueService;
  const collaborators = yield* CollaboratorShares.CollaboratorSharesFork;
  const colleagues = yield* Colleagues.ColleaguesFork;
  const colleagueThreads = yield* ColleagueThreadFork.ColleagueThreadForkFork;
  return WsRpcGroupFork.of({
    "pullRequests.createAttachmentUploadUrl": (input) =>
      pullRequests.createAttachmentUploadUrl(input),
    "pullRequests.uploadAttachment": (input) => pullRequests.uploadAttachment(input),
    "collaborator.shareThreadFork": (input) => collaborators.share(input),
    "collaborator.subscribeThreadSharesFork": (input) =>
      colleagues.threadShares(input.threadId, session.subject),
    "collaborator.subscribeSharesFork": () => colleagues.guestShares,
    "collaborator.unshareThreadFork": (input) => collaborators.unshare(input),
    "collaborator.setAccessFork": (input) => collaborators.setAccess(input),
    "collaborator.subscribeMentionsFork": () =>
      collaborators.messageHandlers(session.subject)["collaborator.subscribeMentionsFork"](),
    "collaborator.readMentionFork": (input) =>
      collaborators.messageHandlers(session.subject)["collaborator.readMentionFork"](input),
    "collaborator.subscribeMessagesFork": () =>
      collaborators.messageHandlers(null)["collaborator.subscribeMessagesFork"](),
    "collaborator.submitMessageFork": (input) =>
      collaborators.messageHandlers(null)["collaborator.submitMessageFork"](input),
    "collaborator.resolveMessageFork": (input) =>
      collaborators.messageHandlers(null)["collaborator.resolveMessageFork"](input),
    "collaborator.setJoinedFork": (input) =>
      collaborators.messageHandlers(null)["collaborator.setJoinedFork"](input),
    "collaborator.setTypingFork": (input) =>
      collaborators.typingHandlers(null)["collaborator.setTypingFork"](input),
    "collaborator.subscribeTypingFork": (input) =>
      collaborators.typingHandlers(null)["collaborator.subscribeTypingFork"](input),
    "collaborator.subscribePresenceFork": () =>
      collaborators.typingHandlers(null)["collaborator.subscribePresenceFork"](),
    "colleague.inviteFork": (input) => colleagues.invite(input),
    "colleague.inviteLinkFork": (input) => collaborators.inviteColleague(input),
    "colleague.saveFork": (input) => colleagues.save(session, input),
    "colleague.connectFork": (input) => colleagues.connect(input),
    "colleague.subscribeFork": () => colleagues.changes,
    "colleague.removeFork": (input) => colleagues.remove(input.subject),
    "colleague.removeIfStaleFork": (input) =>
      colleagues.removeIfStale(input.subject, input.refused),
    "colleague.vouchFork": (input) => colleagues.vouch(input.environmentId, input.grant),
    "colleague.pairClientFork": (input) => colleagues.pairClient(input),
    "colleague.shareThreadFork": (input) => colleagues.shareThread(input),
    "colleague.subscribeOutboxFork": () => colleagues.outbox,
    "colleague.queueMessageFork": (input) => colleagues.queueMessage(input),
    "colleague.unqueueMessageFork": (input) => colleagues.unqueueMessage(input),
    "colleague.claimMessageFork": (input) => colleagues.claimMessage(input),
    "colleague.forkThreadFork": (input) => colleagueThreads.fork(input),
    "issues.summaryFork": (input) => issues.summaryFork(input),
  });
});
