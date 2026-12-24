import { THREAD_GROUP_TITLE_CLIENT_TIMEOUT_MS_FORK as DEFAULT_THREAD_GROUP_TITLE_TIMEOUT_MS } from "@t3tools/contracts/textGeneration.fork"; // fork-hook: thread-ordering/title-budget
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ThreadGroupTitleGenerationInput,
  ThreadGroupTitleGenerationResult,
} from "@t3tools/contracts/threadGroupTitle.fork";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpClient from "effect/http/HttpClient";
import type * as Atom from "effect/reactivity/Atom";

import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import type { PreparedConnection } from "../connection/model.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { ManagedRelayDpopSigner } from "../relay/managedRelay.ts";
import type { RemoteEnvironmentRequestError } from "../rpc/http.ts";
import { executeAuthenticatedEnvironmentHttpRequest } from "./environmentHttpAuth.ts";
import { createEnvironmentCommand } from "./runtime.ts";

export const fetchEnvironmentThreadGroupTitle = Effect.fn(
  "clientRuntime.state.fetchEnvironmentThreadGroupTitle",
)(function* (input: {
  readonly prepared: PreparedConnection;
  readonly request: ThreadGroupTitleGenerationInput;
  readonly signer: Option.Option<ManagedRelayDpopSigner["Service"]>;
  readonly remoteAuthorization?: Option.Option<
    RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization["Service"]
  >;
  readonly timeoutMs?: number;
}) {
  return yield* executeAuthenticatedEnvironmentHttpRequest({
    ...input,
    group: "orchestration",
    method: "POST",
    url: (urls) => urls.generateThreadGroupTitle(),
    timeoutMs: input.timeoutMs ?? DEFAULT_THREAD_GROUP_TITLE_TIMEOUT_MS,
    request: ({ client, headers }) =>
      client.generateThreadGroupTitle({ payload: input.request, headers }),
  });
});

export class ThreadGroupTitleLoader extends Context.Service<
  ThreadGroupTitleLoader,
  {
    readonly generate: (
      prepared: PreparedConnection,
      input: ThreadGroupTitleGenerationInput,
    ) => Effect.Effect<ThreadGroupTitleGenerationResult, RemoteEnvironmentRequestError>;
  }
>()("@t3tools/client-runtime/state/threadGroupTitleHttp/ThreadGroupTitleLoader") {}

export const threadGroupTitleLoaderLayer: Layer.Layer<
  ThreadGroupTitleLoader,
  never,
  HttpClient.HttpClient
> = Layer.effect(
  ThreadGroupTitleLoader,
  Effect.gen(function* () {
    const httpClient = yield* HttpClient.HttpClient;
    const signer = yield* Effect.serviceOption(ManagedRelayDpopSigner);
    const remoteAuthorization = yield* Effect.serviceOption(
      RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization,
    );
    return ThreadGroupTitleLoader.of({
      generate: Effect.fn("ThreadGroupTitleLoader.generate")(function (prepared, request) {
        return fetchEnvironmentThreadGroupTitle({
          prepared,
          request,
          signer,
          remoteAuthorization,
        }).pipe(Effect.provideService(HttpClient.HttpClient, httpClient));
      }),
    });
  }),
);

/** @public Required to name the error in consumers' inferred environment results. */
export class ThreadGroupTitleConnectionNotReadyError extends Schema.TaggedError<ThreadGroupTitleConnectionNotReadyError>()(
  "ThreadGroupTitleConnectionNotReadyError",
  { environmentId: EnvironmentId },
) {
  override get message() {
    return `The HTTP connection to environment ${this.environmentId} is not ready.`;
  }
}

/** Titles a group with the environment's text-generation model (thread-ordering fork). */
export function createThreadGroupTitleCommand<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | ThreadGroupTitleLoader | R, E>,
) {
  return createEnvironmentCommand(runtime, {
    label: "environment-data:thread-groups:generate-title",
    execute: Effect.fn("threadGroupTitle.execute")(function* (
      input: ThreadGroupTitleGenerationInput,
      _registry: unknown,
      environmentId: EnvironmentId,
    ) {
      const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
      const loader = yield* ThreadGroupTitleLoader;
      const prepared = yield* SubscriptionRef.get(supervisor.prepared);
      if (Option.isNone(prepared)) {
        return yield* new ThreadGroupTitleConnectionNotReadyError({ environmentId });
      }
      return yield* loader.generate(prepared.value, input);
    }),
  });
}
