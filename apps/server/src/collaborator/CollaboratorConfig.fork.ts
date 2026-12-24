// Fork-only (colleague-collab): the server config a collaborator session receives. Each value is
// picked by name, so a field, flag, or event upstream adds later stays with the host until it is
// listed here. Fields the wire schema requires, but a collaborator has no use for, stay neutral.
import {
  DEFAULT_SERVER_SETTINGS,
  resolveProviderInstanceEnabled,
  type ServerSettings,
  ServerSettingsError,
} from "@t3tools/contracts/settings";
import type {
  ExecutionEnvironmentCapabilities,
  ExecutionEnvironmentDescriptor,
} from "@t3tools/contracts/environment";
import type { KeybindingsConfigError } from "@t3tools/contracts/keybindings";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderOptionDescriptor } from "@t3tools/contracts/model";
import type { EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import type {
  ServerConfig,
  ServerConfigStreamEvent,
  ServerLifecycleStreamEvent,
  ServerProvider,
} from "@t3tools/contracts/server";
import { WS_METHODS, type WsSubscribeServerConfigRpc } from "@t3tools/contracts/rpc";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { readCustomModelEntries } from "@t3tools/shared/model";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type * as Rpc from "effect/rpc/Rpc";

const CONFIG = WS_METHODS.serverGetConfig;
const CONFIG_STREAM = WS_METHODS.subscribeServerConfig;
const LIFECYCLE = WS_METHODS.subscribeServerLifecycle;

/** Stands in for a required host path or folder name. */
const WITHHELD = "/";

type SubscribeInput = Rpc.Payload<typeof WsSubscribeServerConfigRpc>;
type ConfigError = KeybindingsConfigError | ServerSettingsError | EnvironmentAuthorizationError;

// `options: never` accepts each upstream handler whatever its RPC options type.
export interface CollaboratorConfigHandlersFork {
  readonly [CONFIG]: (
    input: object,
    options: never,
  ) => Effect.Effect<ServerConfig, ConfigError, never>;
  readonly [CONFIG_STREAM]: (
    input: SubscribeInput,
    options: never,
  ) => Stream.Stream<ServerConfigStreamEvent, ConfigError, never>;
  readonly [LIFECYCLE]: (
    input: object,
    options: never,
  ) => Stream.Stream<ServerLifecycleStreamEvent, EnvironmentAuthorizationError, never>;
}

const pick = <T extends object, const K extends keyof T>(
  source: T,
  keys: ReadonlyArray<K>,
): Pick<T, K> =>
  Object.fromEntries(
    keys.flatMap((key) => (source[key] === undefined ? [] : [[key, source[key]]])),
  ) as Pick<T, K>;

// What the session can do, and what its client reads to connect, list, and show a thread. A flag
// for an RPC outside the closed set stays out, unless its absence makes the client poll, reload,
// or offer a manual server update.
const CAPABILITIES = [
  "repositoryIdentity",
  "connectionProbe",
  "accessTokenRenewal",
  "sessionKeyPairing",
  "wsAckWindow",
  "attachmentUploads",
  "questionAttachments",
  "fileAttachments",
  "inlineMessageContext",
  "serverResolvedCommandContext",
  "freshContext",
  "sideChats",
  "threadStop",
  "threadVisitedTracking",
  "commandOutputStreaming",
  "providerWorkspaceSnapshotsOnDemand",
  "shellThreadFamilies",
  "shellOlderSettled",
  "linkedThreadRefreshes",
  "windowsDrivePaths",
  "serverSelfUpdate",
  "desktopAppUpdate",
  "mentionsFork",
  "collaboratorsFork",
  "colleaguesFork",
  "collaboratorSharesFeedFork",
  "collaboratorLeaveFork",
] as const satisfies ReadonlyArray<keyof ExecutionEnvironmentCapabilities>;

const environmentFor = (
  environment: ExecutionEnvironmentDescriptor,
): ExecutionEnvironmentDescriptor => ({
  ...pick(environment, [
    "environmentId",
    "label",
    "serverVersion",
    "orchestrationProtocolVersion",
    "databaseMigration",
    "alwaysOn",
  ]),
  platform: pick(environment.platform, ["os", "arch", "machine"]),
  capabilities: pick(environment.capabilities, CAPABILITIES),
});

const optionFor = (descriptor: ProviderOptionDescriptor): ProviderOptionDescriptor => {
  const base = pick(descriptor, ["id", "label", "description"]);
  return descriptor.type === "boolean"
    ? { ...base, type: descriptor.type, ...pick(descriptor, ["currentValue", "role"]) }
    : {
        ...base,
        type: descriptor.type,
        ...pick(descriptor, ["currentValue", "promptInjectedValues", "customAgentFork", "role"]),
        options: descriptor.options.map((option) =>
          pick(option, ["id", "label", "description", "isDefault"]),
        ),
      };
};

/**
 * The model picker and composer's view of each provider. Its status text, account, versions, and
 * usage stay with the host: they can name paths, emails, and plans.
 */
const providersFor = (providers: ReadonlyArray<ServerProvider>): ReadonlyArray<ServerProvider> => {
  // The key holds the agent's home folder, and clients only compare it, so the first provider in
  // each group names the group.
  const groups = new Map<string, string>();
  for (const { continuation, instanceId } of providers) {
    if (continuation && !groups.has(continuation.groupKey)) {
      groups.set(continuation.groupKey, instanceId);
    }
  }
  return providers.map((provider) => ({
    ...pick(provider, [
      "instanceId",
      "driver",
      "displayName",
      "accentColor",
      "iconUrl",
      "badgeLabel",
      "showInteractionModeToggle",
      "reportsContextWindow",
      "supportedRuntimeModes",
      "supportsConversationRollback",
      "enabled",
      "installed",
      "status",
      "checkedAt",
      "availability",
      "modelsRetained",
    ]),
    ...(provider.continuation && {
      continuation: { groupKey: groups.get(provider.continuation.groupKey)! },
    }),
    version: null,
    auth: { status: provider.auth.status },
    models: provider.models.map((model) => ({
      ...pick(model, [
        "slug",
        "name",
        "shortName",
        "subProvider",
        "aliases",
        "badge",
        "isCustom",
        "isDefault",
        "isLegacy",
        "supportsAudioInput",
      ]),
      capabilities:
        model.capabilities &&
        (model.capabilities.optionDescriptors === undefined
          ? {}
          : { optionDescriptors: model.capabilities.optionDescriptors.map(optionFor) }),
    })),
    ...(provider.subProviders && {
      subProviders: provider.subProviders.map(({ name, unavailableReason }) => ({
        name,
        // The picker reads whether there is a reason, never the reason.
        ...(unavailableReason === undefined ? {} : { unavailableReason: "Unavailable" }),
      })),
    }),
    slashCommands: provider.slashCommands.map(({ name, description, input }) => ({
      name,
      ...(description === undefined ? {} : { description }),
      ...(input === undefined ? {} : { input: { hint: input.hint } }),
    })),
    skills: provider.skills.map((skill) => ({
      ...pick(skill, [
        "name",
        "description",
        "scope",
        "enabled",
        "displayName",
        "shortDescription",
        "userInvocationOnly",
        "userInvocable",
      ]),
      // A URI marks a skill with no file to open.
      path: `skill://${skill.name}`,
    })),
  }));
};

/**
 * The parts of an instance's config that clients read: its custom models, which pickers list from
 * here alone, and which registry agent's name and icon to show, or that the agent is a local one.
 */
const instanceConfigFor = (driver: string, config: unknown) => {
  if (config === null || typeof config !== "object") return {};
  const { customModels, agentId, registryIconUrl, source } = config as Record<string, unknown>;
  const kept = {
    ...(Array.isArray(customModels) && {
      customModels: readCustomModelEntries(customModels).map(({ slug, name }) => ({ slug, name })),
    }),
    ...(driver === "acpRegistry" && {
      ...(typeof agentId === "string" && { agentId }),
      ...(typeof registryIconUrl === "string" && { registryIconUrl }),
      ...(source === "local" && { source }),
    }),
  };
  return Object.keys(kept).length === 0 ? {} : { config: kept };
};

/**
 * Clients read whether a provider is on from settings, not from its status. One that only a
 * project turns on counts as on, as in the provider list, so no project id is named.
 */
const providerInstancesFor = (settings: ServerSettings): ServerSettings["providerInstances"] => {
  const instances = Object.entries(settings.providerInstances).map(
    ([id, instance]) => [ProviderInstanceId.make(id), instance] as const,
  );
  const inProjects = new Set(
    Object.values(settings.projectSettingsOverrides).flatMap((overrides) =>
      Object.entries(overrides.providerInstances ?? {}).flatMap(([id, { enabled }]) =>
        enabled === true ? [ProviderInstanceId.make(id)] : [],
      ),
    ),
  );
  const configured = new Set(instances.map(([id]) => id));
  return Object.fromEntries([
    // Without settings of its own, an instance is its driver's default and shares its id.
    ...[...inProjects]
      .filter((id) => !configured.has(id))
      .map((id) => [id, { driver: ProviderDriverKind.make(id), enabled: true }]),
    ...instances.map(([id, instance]) => [
      id,
      {
        driver: instance.driver,
        enabled: resolveProviderInstanceEnabled(instance) || inProjects.has(id),
        ...instanceConfigFor(instance.driver, instance.config),
      },
    ]),
  ]);
};

const settingsFor = (settings: ServerSettings): ServerSettings => ({
  ...DEFAULT_SERVER_SETTINGS,
  ...pick(settings, [
    "favorites",
    "providerModelPreferences",
    "displayNameFork",
    "githubLoginFork",
    "environmentIcon",
    "threadGroupsEnabled",
    "hideTaggedThreads",
  ]),
  // Only a client told to hide tagged threads needs the tags.
  hiddenThreadTags: settings.hideTaggedThreads ? settings.hiddenThreadTags : [],
  providerInstances: providerInstancesFor(settings),
  // Its RPC is outside the closed set.
  promptSuggestionsEnabled: false,
});

const configFor = (
  config: ServerConfig,
  keybindings: ServerConfig["keybindings"] = DEFAULT_RESOLVED_KEYBINDINGS,
): ServerConfig => ({
  environment: environmentFor(config.environment),
  auth: pick(config.auth, [
    "policy",
    "bootstrapMethods",
    "sessionMethods",
    "sessionCookieName",
    "serverUpdateScope",
  ]),
  ...pick(config, [
    "displayNameDefaultFork",
    "shellResumeCompletionMarker",
    "shellThreadFamilies",
    "shellOlderSettled",
    "threadLinkMetadata",
    "threadResumeCompletionMarker",
    "threadSnapshotPagination",
    "threadFind",
    "threadFindProgressive",
    "threadFindServerSkills",
    "serverTime",
  ]),
  providers: providersFor(config.providers),
  settings: settingsFor(config.settings),
  cwd: WITHHELD,
  keybindingsConfigPath: WITHHELD,
  keybindings,
  issues: [],
  availableEditors: [],
  observability: {
    logsDirectoryPath: WITHHELD,
    localTracingEnabled: false,
    otlpTracesEnabled: false,
    otlpMetricsEnabled: false,
    otlpLogsEnabled: false,
    browserTraceUpload: { gzip: true, sampleRoutineSpans: true },
    // An absent value reads as allowed, which could overrule the host's opt-out.
    relayTracingAllowed: false,
  },
});

/** Failures and defects can name the host's files; the host's log keeps the defect. */
const withheldCause = (cause: Cause.Cause<ConfigError>) => {
  const error = Cause.findErrorOption(cause);
  if (Option.isSome(error) && error.value._tag === "EnvironmentAuthorizationError") {
    return Effect.fail(error.value);
  }
  if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause);
  return Effect.logWarning("Could not read the config for a collaborator", { cause }).pipe(
    Effect.andThen(
      Effect.fail(new ServerSettingsError({ settingsPath: WITHHELD, operation: "read-file" })),
    ),
  );
};

/** Compares what a client shows: times alone never resend a config. */
const shown = (value: unknown) =>
  JSON.stringify(value, (key, field: unknown) =>
    key === "checkedAt" || key === "serverTime" ? undefined : field,
  );

/** A host event as a collaborator receives it, or nothing when it changes only withheld values. */
const nextEvent = (
  held: ServerConfig | undefined,
  event: ServerConfigStreamEvent,
  keybindings: ServerConfig["keybindings"] | undefined,
): readonly [ServerConfig | undefined, ReadonlyArray<ServerConfigStreamEvent>] => {
  if (event.type === "snapshot") {
    const config = configFor(event.config, keybindings);
    return shown(held) === shown(config) ? [held, []] : [config, [{ ...event, config }]];
  }
  if (held === undefined) return [held, []];
  switch (event.type) {
    case "providerStatuses": {
      const providers = providersFor(event.payload.providers);
      return shown(held.providers) === shown(providers)
        ? [held, []]
        : [{ ...held, providers }, [{ version: 1, type: event.type, payload: { providers } }]];
    }
    case "settingsUpdated": {
      const settings = settingsFor(event.payload.settings);
      return shown(held.settings) === shown(settings)
        ? [held, []]
        : [{ ...held, settings }, [{ version: 1, type: event.type, payload: { settings } }]];
    }
    default:
      return [held, []];
  }
};

export const collaboratorConfigHandlersFork = (
  handlers: CollaboratorConfigHandlersFork,
): CollaboratorConfigHandlersFork => ({
  [CONFIG]: (input, options) =>
    handlers[CONFIG](input, options).pipe(
      Effect.map((config) => configFor(config)),
      Effect.catchCause(withheldCause),
    ),
  // Asks for the plain form only: a full snapshot, then whole provider lists and settings. The
  // compact and delta forms and `knownConfigDigest` are opt-in, so every client reads this one, and
  // a full snapshot replaces a config the client cached before this filter.
  [CONFIG_STREAM]: (input, options) =>
    handlers[CONFIG_STREAM](
      {
        ...pick(input, ["providerCatalogsOnDemand", "providerCatalogDigests"]),
        workspaceSnapshotsOnDemand: true,
        omitKeybindings: true,
        discoveryDeltas: true,
      },
      options,
    ).pipe(
      Stream.mapAccum(
        (): ServerConfig | undefined => undefined,
        (held, event: ServerConfigStreamEvent) =>
          nextEvent(held, event, input.omitKeybindings === true ? [] : undefined),
      ),
      Stream.catchCause((cause) => Stream.fromEffect(withheldCause(cause))),
    ),
  [LIFECYCLE]: (input, options) =>
    handlers[LIFECYCLE](input, options).pipe(
      Stream.map((event): ReadonlyArray<ServerLifecycleStreamEvent> => {
        const { version, sequence } = event;
        switch (event.type) {
          case "welcome":
            return [
              {
                version,
                sequence,
                type: event.type,
                payload: {
                  environment: environmentFor(event.payload.environment),
                  cwd: WITHHELD,
                  projectName: WITHHELD,
                  ...pick(event.payload, ["bootstrapStatus"]),
                },
              },
            ];
          case "ready":
            return [
              {
                version,
                sequence,
                type: event.type,
                payload: {
                  at: event.payload.at,
                  environment: environmentFor(event.payload.environment),
                },
              },
            ];
          default:
            return [];
        }
      }),
      Stream.flattenIterable,
    ),
});
