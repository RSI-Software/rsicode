import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  type EnvironmentSpeechModel,
} from "@t3tools/contracts/speech";
import { SPEECH_REMOTE_MODEL_ID_FORK } from "@t3tools/contracts/speechRemoteModel.fork";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Socket from "effect/socket/Socket";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SpeechCleanupTagger from "./cleanup/CleanupTagger.ts";
import { SPEECH_MODELS } from "./model.ts";
import * as RemoteSpeechModel from "./RemoteSpeechModel.fork.ts";
import * as RemoteSpeechModelStore from "./RemoteSpeechModelStore.fork.ts";
import * as SpeechModelStore from "./SpeechModelStore.ts";
import * as SpeechService from "./SpeechService.ts";

// The shape the fork's first dictation settings saved, still on disk for existing installs.
const legacy = {
  enabled: true,
  provider: "openai-compatible",
  endpoint: "https://speech.example/v1/audio/transcriptions",
  streamingEndpoint: "wss://speech.example/v1/realtime?intent=transcription",
  model: "nemo",
  apiKey: "private-key",
};
const localModel: EnvironmentSpeechModel = {
  ...SPEECH_MODELS[0]!,
  id: "local",
  active: true,
  state: "installed",
  languages: ["en"],
};
const options = {
  ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  speechLanguage: "en",
  speechCustomWords: [{ term: "Promptletariat", aliases: ["prompt proletariat"] }],
};
const audio = new Uint8Array(new Float32Array([0, 0.5, -0.5, 0.25]).buffer);

const harness = Effect.fn(function* (speechModelId = "local") {
  const settings = yield* ServerSettings.ServerSettingsService.pipe(
    Effect.provide(ServerSettings.layerTest({ speechModelId })),
  );
  const selectLocal = (modelId: string) =>
    settings
      .updateSettings({ speechModelId: modelId })
      .pipe(Effect.orDie, Effect.as({ models: [localModel] }));
  const requests: Array<HttpClientRequest.HttpClientRequest> = [];
  const socket = {
    input: yield* Queue.make<string, Socket.SocketError>(),
    output: yield* Queue.make<string | Uint8Array | Socket.CloseEvent>(),
  };
  const opened: Array<{ url: string; headers: unknown }> = [];
  const hooks = { removing: Effect.void, downloadCancelled: false, localModelLoaded: true };
  const layer = RemoteSpeechModel.layer((url, headers) =>
    Effect.sync(() => {
      opened.push({ url, headers });
      return Socket.make({
        reader: Effect.succeed({
          pull: Queue.take(socket.input).pipe(Effect.map((frame) => [frame] as const)),
          upgrade: () => Effect.void,
        }),
        writer: Effect.succeed({
          write: (frame) => Queue.offer(socket.output, frame).pipe(Effect.asVoid),
          writeAll: (frames) => Queue.offerAll(socket.output, frames).pipe(Effect.asVoid),
        }),
      });
    }),
  ).pipe(
    Layer.updateService(SpeechService.SpeechService, (local) => ({
      ...local,
      models: () => Effect.succeed({ models: [localModel] }),
      downloadModel: () =>
        Effect.sync(() => ({ models: [localModel], cancelled: hooks.downloadCancelled })),
      transcribe: () => Effect.succeed("local text"),
      unloadModel: () => Effect.sync(() => void (hooks.localModelLoaded = false)),
      updateAcceleration: () => Effect.succeed({ supported: false, reason: "local status" }),
      linkModels: () => selectLocal("local"),
      // Upstream replaces a selection it reads as its removed default model.
      removeModel: () => selectLocal("local").pipe(Effect.tap(() => hooks.removing)),
      selectModel: selectLocal,
    })),
    Layer.provide(Layer.merge(SpeechService.layer, RemoteSpeechModelStore.layer)),
    Layer.provide(Layer.merge(SpeechModelStore.layer, SpeechCleanupTagger.layer)),
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provide(
      Layer.mergeAll(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-remote-speech-" }),
        Layer.succeed(ServerSettings.ServerSettingsService, settings),
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.sync(() => {
              requests.push(request);
              return HttpClientResponse.fromWeb(
                request,
                Response.json({ text: " prompt proletariat works " }),
              );
            }),
          ),
        ),
      ),
    ),
    Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
  );
  const run = <A, E, R>(
    use: (service: SpeechService.SpeechService["Service"]) => Effect.Effect<A, E, R>,
  ) =>
    Effect.gen(function* () {
      const secrets = yield* ServerSecretStore.ServerSecretStore;
      yield* secrets.set("fork-voice-input", new TextEncoder().encode(JSON.stringify(legacy)));
      return yield* use(yield* SpeechService.SpeechService);
    }).pipe(Effect.provide(layer));
  return Object.assign(hooks, { settings, requests, socket, opened, run });
});

describe("remote speech model", () => {
  it.effect("transcribes locally until the remote model is selected", () =>
    Effect.gen(function* () {
      const h = yield* harness();
      yield* h.run((speech) =>
        Effect.gen(function* () {
          expect(
            (yield* speech.models(false)).models.map(({ id, active }) => [id, active]),
          ).toEqual([
            [SPEECH_REMOTE_MODEL_ID_FORK, false],
            ["local", true],
          ]);
          expect(yield* speech.transcribe(audio, options)).toBe("local text");

          const selected = yield* speech.selectModel(SPEECH_REMOTE_MODEL_ID_FORK);
          expect((yield* h.settings.getSettings).speechModelId).toBe(SPEECH_REMOTE_MODEL_ID_FORK);
          expect(selected.models.map(({ active }) => active)).toEqual([true, false]);
          yield* speech.unloadModel();
          expect(h.localModelLoaded).toBe(false);
          expect(yield* speech.status).not.toHaveProperty("modelLoadState");
          expect(yield* speech.transcribe(audio, options)).toBe("Promptletariat works");

          const [request] = h.requests;
          expect(request?.url).toBe("https://speech.example/v1/audio/transcriptions");
          expect(request?.headers.authorization).toBe("Bearer private-key");
          const form = request?.body._tag === "FormData" ? request.body.formData : undefined;
          expect([form?.get("model"), form?.get("prompt")]).toEqual(["nemo", "Promptletariat"]);

          expect(yield* speech.updateAcceleration("cpu")).toMatchObject({
            modelId: SPEECH_REMOTE_MODEL_ID_FORK,
          });

          const linked = yield* speech.linkModels("/models");
          expect((yield* h.settings.getSettings).speechModelId).toBe(SPEECH_REMOTE_MODEL_ID_FORK);
          expect(linked.models.map(({ id, active }) => [id, active])).toEqual([
            [SPEECH_REMOTE_MODEL_ID_FORK, true],
            ["local", false],
          ]);

          for (const cancelled of [false, true]) {
            h.downloadCancelled = cancelled;
            const downloaded = yield* speech.downloadModel("local");
            expect(downloaded.cancelled).toBe(cancelled);
            expect(downloaded.models.map(({ id, active }) => [id, active])).toEqual([
              [SPEECH_REMOTE_MODEL_ID_FORK, true],
              ["local", false],
            ]);
          }

          const removed = yield* speech.removeModel("local");
          expect((yield* h.settings.getSettings).speechModelId).toBe(SPEECH_REMOTE_MODEL_ID_FORK);
          expect(removed.models.map(({ id, active }) => [id, active])).toEqual([
            [SPEECH_REMOTE_MODEL_ID_FORK, true],
            ["local", false],
          ]);

          // A selection made during removal waits for the restore, so it is not overwritten.
          const started = yield* Deferred.make<void>();
          const gate = yield* Deferred.make<void>();
          h.removing = Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(gate)),
          );
          const removing = yield* speech.removeModel("local").pipe(Effect.forkChild);
          yield* Deferred.await(started);
          const selecting = yield* speech
            .selectModel("local")
            .pipe(Effect.forkChild({ startImmediately: true }));
          yield* Deferred.succeed(gate, undefined);
          yield* Fiber.join(removing);
          yield* Fiber.join(selecting);
          expect((yield* h.settings.getSettings).speechModelId).toBe("local");
        }),
      );
    }),
  );

  it.effect("relays a live recording over OpenAI Realtime", () =>
    Effect.gen(function* () {
      const h = yield* harness(SPEECH_REMOTE_MODEL_ID_FORK);
      yield* h.run((speech) =>
        Effect.gen(function* () {
          const starting = yield* speech.startStream(options).pipe(Effect.forkChild);
          const session = String(yield* Queue.take(h.socket.output));
          expect(JSON.parse(session).session.audio.input.transcription).toEqual({
            model: "nemo",
            language: "en",
            prompt: "Promptletariat",
          });
          expect(h.opened).toEqual([
            {
              url: "wss://speech.example/v1/realtime?intent=transcription",
              headers: { authorization: "Bearer private-key" },
            },
          ]);
          // The reader handles frames in order, so the delta lands before start resolves.
          yield* Queue.offer(
            h.socket.input,
            '{"type":"conversation.item.input_audio_transcription.delta","delta":"prompt prole"}',
          );
          yield* Queue.offer(h.socket.input, '{"type":"session.updated"}');
          const stream = yield* Fiber.join(starting);

          expect(yield* stream.feed(audio)).toEqual({
            revision: 1,
            text: { committed: "", tentative: "prompt prole" },
          });
          const append = JSON.parse(String(yield* Queue.take(h.socket.output)));
          expect(append.type).toBe("input_audio_buffer.append");
          // Four 16 kHz samples, minus the one held back to interpolate, become five at 24 kHz.
          expect(Buffer.from(append.audio, "base64").byteLength).toBe(10);

          const finishing = yield* stream.finish.pipe(Effect.forkChild);
          expect(yield* Queue.take(h.socket.output)).toBe('{"type":"input_audio_buffer.commit"}');
          yield* Queue.offer(
            h.socket.input,
            '{"type":"conversation.item.input_audio_transcription.completed","transcript":"prompt proletariat works"}',
          );
          expect(yield* Fiber.join(finishing)).toBe("Promptletariat works");
        }).pipe(Effect.scoped),
      );
    }),
  );
});
