import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ForkThreadEnvMode } from "./environment.fork.ts";

/**
 * Fork: how a GitHub link opens (integrated or external browser) and how a change request link
 * opens, which also offers the native panel. Upstream `settings.ts` only carries the marked hook
 * lines that spread these into the client settings and patch schemas.
 */

export const GitHubLinkOpenMode = Schema.Literals(["integrated", "external"]);
export type GitHubLinkOpenMode = typeof GitHubLinkOpenMode.Type;
export const DEFAULT_GITHUB_LINK_OPEN_MODE: GitHubLinkOpenMode = "external";

export const GitHubChangeRequestOpenMode = Schema.Literals(["native", "integrated", "external"]);
export type GitHubChangeRequestOpenMode = typeof GitHubChangeRequestOpenMode.Type;
export const DEFAULT_GITHUB_CHANGE_REQUEST_OPEN_MODE: GitHubChangeRequestOpenMode = "native";

/** How chat renders a GitHub issue or pull request reference: a titled chip, or a plain link. */
export const GitHubReferenceStyle = Schema.Literals(["chip", "link"]);
export type GitHubReferenceStyle = typeof GitHubReferenceStyle.Type;
export const DEFAULT_GITHUB_REFERENCE_STYLE: GitHubReferenceStyle = "chip";

/** Fork: client-local preference that lists gitignored workspace paths in the file tree. */
export const ignoredFilesClientSettingsFieldsFork = {
  showIgnoredFiles: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
};
export const ignoredFilesClientSettingsPatchFieldsFork = {
  showIgnoredFiles: Schema.optionalKey(Schema.Boolean),
};

/**
 * Fork: the exact stored thread env mode when the upstream `defaultThreadEnvMode` key only stands
 * in for it. A released client ignores this sibling and reads the wire value. Project overrides
 * carry the same pair; the sibling is never a standalone scopable key.
 */
export const threadEnvModeServerSettingsFieldsFork = {
  defaultThreadEnvModeFork: Schema.optional(ForkThreadEnvMode),
};
export const threadEnvModeProjectOverrideFieldsFork = {
  defaultThreadEnvModeFork: Schema.optionalKey(ForkThreadEnvMode),
};
