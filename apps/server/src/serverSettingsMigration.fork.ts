import { fromLenientJson } from "@t3tools/shared/schemaJson";
import { toWireThreadEnvModeFields } from "@t3tools/shared/threadEnvMode.fork";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

const decodeJson = Schema.decodeUnknownExit(fromLenientJson(Schema.Unknown));

/**
 * Lifts a settings file that stored `defaultThreadEnvMode: "worktrunk"` into the wire pair before
 * the upstream schema rejects the value and resets the whole file to defaults. Invalid JSON is left
 * for its error path; the file converges on the next write.
 */
export const migrateLegacySettingsJsonFork = Effect.map((raw: string) => {
  const parsed = decodeJson(raw);
  if (parsed._tag === "Failure") return raw;
  const settings = parsed.value;
  if (!Predicate.isObject(settings) || Array.isArray(settings)) return raw;
  if (settings.defaultThreadEnvMode !== "worktrunk") return raw;
  return JSON.stringify({ ...settings, ...toWireThreadEnvModeFields("worktrunk") });
});
