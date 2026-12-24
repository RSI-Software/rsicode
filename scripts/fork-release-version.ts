#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";

import { FORK_APP_NAME } from "@t3tools/shared/forkIdentity";
import { FORK_NIGHTLY_RELEASE_LABEL, FORK_RELEASE_LABEL } from "@t3tools/shared/forkVersion";

import { SystemGit } from "./lib/fork-git-reader.ts";
import {
  parseNightlyForkTag,
  parseStableForkTag,
  parseUpstreamReleaseTag,
} from "./lib/fork-policy.ts";

const ForkReleaseChannel = Schema.Literals(["stable", "nightly"]);
export type ForkReleaseChannel = typeof ForkReleaseChannel.Type;

export interface ForkReleaseMetadata {
  readonly version: string;
  readonly tag: string;
  readonly name: string;
  readonly shortSha: string;
  readonly isPrerelease: boolean;
  readonly makeLatest: boolean;
}

export class InvalidForkReleaseInputError extends Schema.TaggedError<InvalidForkReleaseInputError>()(
  "InvalidForkReleaseInputError",
  {
    channel: ForkReleaseChannel,
    reason: Schema.Literals(["tag", "date", "run-number", "sha", "version"]),
  },
) {
  override get message(): string {
    if (this.channel === "stable" && this.reason === "tag") {
      return `Stable fork releases require a vX.Y.Z-${FORK_RELEASE_LABEL}.N tag.`;
    }
    return `Invalid ${this.channel} fork release ${this.reason}.`;
  }
}

export class ForkReleaseGitHubOutputConfigError extends Schema.TaggedError<ForkReleaseGitHubOutputConfigError>()(
  "ForkReleaseGitHubOutputConfigError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Failed to resolve GITHUB_OUTPUT for fork release metadata.";
  }
}

export class ForkReleaseGitHubOutputAppendError extends Schema.TaggedError<ForkReleaseGitHubOutputAppendError>()(
  "ForkReleaseGitHubOutputAppendError",
  {
    outputPath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to append fork release metadata to ${this.outputPath}.`;
  }
}

const compareNumberFields = <T extends object>(
  left: T,
  right: T,
  fields: ReadonlyArray<keyof T>,
): number => {
  for (const field of fields) {
    const comparison = Number(left[field]) - Number(right[field]);
    if (comparison !== 0) return comparison;
  }
  return 0;
};

export const resolvePreviousForkReleaseTag = (
  channel: ForkReleaseChannel,
  currentTag: string,
  tags: ReadonlyArray<string>,
): string | undefined => {
  if (channel === "stable") {
    const current = parseStableForkTag(currentTag);
    if (current === null) return undefined;
    return tags
      .map((tag) => ({ tag, parsed: parseStableForkTag(tag) }))
      .filter(
        (entry): entry is { tag: string; parsed: NonNullable<typeof entry.parsed> } =>
          entry.parsed !== null,
      )
      .filter(
        ({ parsed }) =>
          compareNumberFields(parsed, current, ["major", "minor", "patch", "revision"]) < 0,
      )
      .toSorted((left, right) =>
        compareNumberFields(right.parsed, left.parsed, ["major", "minor", "patch", "revision"]),
      )[0]?.tag;
  }

  const current = parseNightlyForkTag(currentTag);
  if (current === null) return undefined;
  return tags
    .map((tag) => ({ tag, parsed: parseNightlyForkTag(tag) }))
    .filter(
      (entry): entry is { tag: string; parsed: NonNullable<typeof entry.parsed> } =>
        entry.parsed !== null,
    )
    .filter(
      ({ parsed }) =>
        compareNumberFields(parsed, current, ["major", "minor", "patch", "date", "runNumber"]) < 0,
    )
    .toSorted((left, right) =>
      compareNumberFields(right.parsed, left.parsed, [
        "major",
        "minor",
        "patch",
        "date",
        "runNumber",
      ]),
    )[0]?.tag;
};

const decodeDesktopPackageJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ version: Schema.String })),
);

/** The next patch after the desktop package's version, as upstream's release-version.cjs previews it. */
const readDesktopBaseVersion = Effect.fn("readDesktopBaseVersion")(function* (
  root: string | undefined,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspaceRoot = root ?? (yield* path.fromFileUrl(new URL("..", import.meta.url)));
  const { version } = yield* fs
    .readFileString(path.join(workspaceRoot, "apps/desktop/package.json"))
    .pipe(Effect.flatMap(decodeDesktopPackageJson));
  const core = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version);
  if (core === null) {
    return yield* new InvalidForkReleaseInputError({ channel: "nightly", reason: "version" });
  }
  return `${core[1]}.${core[2]}.${Number(core[3]) + 1}`;
});

export const resolveForkNightlyReleaseMetadata = (
  baseVersion: string,
  date: string,
  runNumber: number,
  sha: string,
): ForkReleaseMetadata => {
  const shortSha = sha.slice(0, 12);
  const version = `${baseVersion}-${FORK_NIGHTLY_RELEASE_LABEL}.${date}.${runNumber}`;
  return {
    version,
    tag: `v${version}`,
    name: `${FORK_APP_NAME} Nightly ${version} (${shortSha})`,
    shortSha,
    isPrerelease: true,
    makeLatest: false,
  };
};

export const resolveForkStableReleaseMetadata = (tag: string) => {
  const parsed = parseStableForkTag(tag);
  if (parsed === null) {
    return Effect.fail(new InvalidForkReleaseInputError({ channel: "stable", reason: "tag" }));
  }
  const version = tag.slice(1);
  return Effect.succeed({
    version,
    tag,
    name: `${FORK_APP_NAME} v${version}`,
    shortSha: "",
    isPrerelease: false,
    makeLatest: true,
  } satisfies ForkReleaseMetadata);
};

export const writeForkReleaseOutput = Effect.fn("writeForkReleaseOutput")(function* (
  metadata: ForkReleaseMetadata,
  previousTag: string | undefined,
  writeGithubOutput: boolean,
) {
  const entries = [
    ["version", metadata.version],
    ["tag", metadata.tag],
    ["name", metadata.name],
    ["short_sha", metadata.shortSha],
    ["previous_tag", previousTag ?? ""],
    ["is_prerelease", String(metadata.isPrerelease)],
    ["make_latest", String(metadata.makeLatest)],
  ] as const;
  const serialized = entries.map(([key, value]) => `${key}=${value}\n`).join("");

  if (writeGithubOutput) {
    const fs = yield* FileSystem.FileSystem;
    const outputPath = yield* Config.NonEmptyString("GITHUB_OUTPUT").pipe(
      Effect.mapError((cause) => new ForkReleaseGitHubOutputConfigError({ cause })),
    );
    yield* fs
      .writeFileString(outputPath, serialized, { flag: "a" })
      .pipe(
        Effect.mapError((cause) => new ForkReleaseGitHubOutputAppendError({ outputPath, cause })),
      );
    return;
  }

  yield* Console.log(serialized.trimEnd());
});

const requireNightlyInput = <A>(value: A | undefined, reason: "date" | "run-number" | "sha") =>
  value === undefined
    ? Effect.fail(new InvalidForkReleaseInputError({ channel: "nightly", reason }))
    : Effect.succeed(value);

export const forkReleaseVersionCommand = Command.make(
  "fork-release-version",
  {
    channel: Flag.Literals("channel", ForkReleaseChannel.literals).pipe(
      Flag.withDescription("Fork release channel."),
    ),
    tag: Flag.String("tag").pipe(Flag.withDescription("Stable fork release tag."), Flag.optional),
    date: Flag.String("date").pipe(
      Flag.withDescription("Nightly build date in YYYYMMDD."),
      Flag.optional,
    ),
    runNumber: Flag.Int("run-number").pipe(
      Flag.withDescription("GitHub Actions run number for a nightly."),
      Flag.optional,
    ),
    sha: Flag.String("sha").pipe(
      Flag.withDescription("Commit sha for the nightly build."),
      Flag.optional,
    ),
    root: Flag.String("root").pipe(
      Flag.withDescription("Workspace root used to read desktop package metadata."),
      Flag.optional,
    ),
    githubOutput: Flag.Boolean("github-output").pipe(
      Flag.withDescription("Write values to GITHUB_OUTPUT instead of stdout."),
      Flag.withDefault(false),
    ),
  },
  ({ channel, tag, date, runNumber, sha, root, githubOutput }) =>
    Effect.gen(function* () {
      const tags = yield* Effect.sync(() =>
        new SystemGit(process.cwd()).run(["tag", "--list"]).split("\n"),
      );
      const metadata =
        channel === "stable"
          ? resolveForkStableReleaseMetadata(Option.getOrElse(tag, () => ""))
          : Effect.gen(function* () {
              const nightlyDate = yield* requireNightlyInput(Option.getOrUndefined(date), "date");
              if (parseUpstreamReleaseTag(`v0.0.0-nightly.${nightlyDate}.1`) === null) {
                return yield* new InvalidForkReleaseInputError({
                  channel: "nightly",
                  reason: "date",
                });
              }
              const nightlyRunNumber = yield* requireNightlyInput(
                Option.getOrUndefined(runNumber),
                "run-number",
              );
              if (!Number.isInteger(nightlyRunNumber) || nightlyRunNumber < 1) {
                return yield* new InvalidForkReleaseInputError({
                  channel: "nightly",
                  reason: "run-number",
                });
              }
              const nightlySha = yield* requireNightlyInput(Option.getOrUndefined(sha), "sha");
              if (!/^[0-9a-f]{7,40}$/i.test(nightlySha)) {
                return yield* new InvalidForkReleaseInputError({
                  channel: "nightly",
                  reason: "sha",
                });
              }
              const baseVersion = yield* readDesktopBaseVersion(Option.getOrUndefined(root));
              return resolveForkNightlyReleaseMetadata(
                baseVersion,
                nightlyDate,
                nightlyRunNumber,
                nightlySha,
              );
            });

      const resolvedMetadata = yield* metadata;
      const previousTag = resolvePreviousForkReleaseTag(channel, resolvedMetadata.tag, tags);
      yield* writeForkReleaseOutput(resolvedMetadata, previousTag, githubOutput);
    }),
).pipe(Command.withDescription("Resolve stable or nightly fork release metadata."));

if (import.meta.main) {
  Command.run(forkReleaseVersionCommand, { version: "0.0.0" }).pipe(
    Effect.scoped,
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
