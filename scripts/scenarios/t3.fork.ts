// Fork-only (colleague-collab): a scenario RPC client signed in with a given session, as someone
// other than the server's owner, such as a collaborator who paired through a link.
import * as NodeWS from "@effect/platform-node/NodeWS";
import { EnvironmentHttpApi, ORCHESTRATION_PROTOCOL_VERSION, WsRpcGroup } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import { FetchHttpClient } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";

/** Mirrors `rpcClient` in `t3.ts`, signed in with `bearer` instead of the owner's CLI session. */
export const rpcClientAsFork = Effect.fn("scenario.rpcClientAsFork")(function* (
  origin: string,
  bearer: string,
) {
  const { ticket } = yield* Effect.flatMap(
    HttpApiClient.make(EnvironmentHttpApi, { baseUrl: origin }),
    (api) => api.auth.webSocketTicket({ headers: { authorization: `Bearer ${bearer}` } }),
  ).pipe(Effect.provide(FetchHttpClient.layer));
  const protocol = yield* Layer.build(
    RpcClient.layerProtocolSocket().pipe(
      Layer.provide(
        Socket.layerWebSocket(
          `${origin.replace(/^http/, "ws")}/ws?orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION}&wsTicket=${encodeURIComponent(Redacted.value(ticket))}`,
        ),
      ),
      Layer.provide(RpcSerialization.layerJson),
      Layer.provide(NodeWS.layerWebSocketConstructor),
    ),
  );
  return yield* RpcClient.make(WsRpcGroup).pipe(Effect.provideContext(protocol));
});
