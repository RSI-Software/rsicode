// Fork-only (colleague-collab): a collaborator's grant carries no file read, so the files an agent
// linked to a thread they read, and the images and videos its replies show, are the only host
// files they open. The link or the reply is the permission.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- the payload guard is pure, before any service.
import * as NodePath from "node:path";

import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  classifyMarkdownImageSource,
  normalizeMarkdownLinkDestination,
  safeDecodeURIComponent,
} from "@t3tools/shared/markdownLinks";
import { chatMarkdownImageSources } from "@t3tools/shared/markdownPipeline";
import { mediaMimeTypeFromExtension } from "@t3tools/shared/mediaPreview";
import { createOrchestrationV2TurnItemVisibility } from "@t3tools/shared/orchestrationV2Timeline";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";

import { openMediaFile } from "../assets/MediaFile.ts";
import {
  GUEST_UPLOAD_HEADER_BYTES,
  guestHostImageType,
  matchesImageSignature,
} from "../guest/guestAttachments.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";

// The reader follows `link/..` and `~/` as written, so only a path in its literal form matches a link.
const literalPath = (value: unknown): value is string =>
  typeof value === "string" && !value.startsWith("~") && !value.split(/[\\/]/).includes("..");

// The reader parses a URL and drops a query or fragment, either of which can hide a `..`, so a
// reply source authorizes only as a plain path. The parser percent-encodes spaces and non-ASCII,
// so this is the decoded path; it must still name the canonical file exactly.
const plainPath = (source: string) => {
  const written = normalizeMarkdownLinkDestination(source);
  return /[#?]|^[a-z][a-z\d+.-]*:/i.test(written) ? undefined : safeDecodeURIComponent(written);
};

/**
 * The host file a read names, when a linked artifact could answer it: a text read, or an asset
 * URL that grants that file alone. An HTML page's workspace grant also serves the files beside it.
 * `media`: an image or video a reply in the thread may show instead.
 */
const artifactRead = (
  method: string,
  payload: unknown,
): { readonly threadId?: string; readonly path: string; readonly media?: true } | undefined => {
  if (!Predicate.isObject(payload)) return undefined;
  if (method === WS_METHODS.projectsReadFile) {
    const { cwd, relativePath } = payload as { cwd?: unknown; relativePath?: unknown };
    return literalPath(cwd) && literalPath(relativePath)
      ? { path: NodePath.resolve(cwd, relativePath) }
      : undefined;
  }
  if (method !== WS_METHODS.assetsCreateUrl) return undefined;
  const resource = (
    payload as { resource?: { _tag?: unknown; threadId?: unknown; path?: unknown } }
  ).resource;
  const exact =
    resource?._tag === "media-file" ||
    (resource?._tag === "workspace-file" &&
      typeof resource.path === "string" &&
      !/\.html?$/i.test(resource.path));
  if (
    !exact ||
    typeof resource.threadId !== "string" ||
    !literalPath(resource.path) ||
    !NodePath.isAbsolute(resource.path)
  ) {
    return undefined;
  }
  const path = NodePath.resolve(resource.path);
  return {
    threadId: resource.threadId,
    path,
    // Only a canonical path is media: normalizing would turn a network path's `//` into `/`.
    ...(resource._tag === "media-file" && path === resource.path && isShownMedia(path)
      ? { media: true }
      : {}),
  };
};

// The asset route types a file by its literal extension, never as a URL.
const isShownMedia = (path: string) => mediaMimeTypeFromExtension(NodePath.extname(path)) !== null;

const linksPath = (thread: OrchestrationV2ThreadShell, path: string) =>
  (thread.artifacts ?? []).some((link) => link.path === path);

/**
 * Answers whether a linked artifact authorizes a collaborator's RPC: `undefined` when the RPC
 * reads no host file, else whether a thread they read links that file, or shows that image or
 * video in a reply. Fails closed.
 * Untraced: it runs once, at session construction; each check traces in `readsArtifact`.
 */
export const makeCollaboratorArtifacts = Effect.fnUntraced(function* (access: {
  readonly sharedThreadIds: (subject: string) => Iterable<string>;
  readonly teamProjects: (subject: string) => Effect.Effect<ReadonlySet<string>>;
  readonly canRead: (subject: string, threadId: string) => Effect.Effect<boolean>;
}) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const fileSystem = yield* FileSystem.FileSystem;

  // The asset route serves the file a symlink names, so that file must be an image or video too.
  // An image takes the guest route's check: a type it serves, with bytes that match.
  const servesMedia = Effect.fn("CollaboratorSharesFork.servesMedia")(
    function* (path: string) {
      const real = yield* fileSystem.realPath(path);
      const type = mediaMimeTypeFromExtension(NodePath.extname(real));
      if (type === null || !type.startsWith("image/")) return type !== null;
      const imageType = guestHostImageType(real);
      if (imageType === null) return false;
      // A regular file only, opened without blocking, so a named pipe cannot hang the request.
      const file = yield* openMediaFile(real);
      if (file === null) return false;
      const header = new Uint8Array(GUEST_UPLOAD_HEADER_BYTES);
      const bytesRead = yield* Effect.promise(() =>
        file.handle.read(header, 0, header.length, 0).then(
          (result) => result.bytesRead,
          () => 0,
        ),
      );
      return matchesImageSignature(imageType, header.subarray(0, bytesRead));
    },
    Effect.scoped,
    Effect.orElseSucceed(() => false),
  );

  /**
   * Whether an agent reply the thread's timeline shows has the image or video at `path`, read as
   * the chat reads it. A collaborator's own message never counts, nor a rewound reply.
   * Untraced: inside `readsArtifact`'s span.
   */
  const repliesShow = Effect.fnUntraced(function* (
    shell: OrchestrationV2ThreadShell,
    path: string,
  ) {
    const { messages, runs } = yield* threads.getThreadRecords(shell.id, ["messages", "runs"], {
      messageRoles: ["assistant"],
      runStatuses: ["rolled_back"],
    });
    const isVisible = createOrchestrationV2TurnItemVisibility({ runs, attempts: [], items: [] });
    const root =
      shell.worktreePath ??
      Option.getOrUndefined(yield* projects.getShell(shell.projectId))?.workspaceRoot;
    // Parsing is the slow part; a reply with no image syntax shows no media.
    return messages.some(
      (message) =>
        isVisible({ type: "assistant_message", runId: message.runId, nodeId: null }) &&
        (message.text.includes("![") || /<img/i.test(message.text)) &&
        chatMarkdownImageSources(message.text).some((source) => {
          const written = plainPath(source);
          if (written === undefined) return false;
          const shown = classifyMarkdownImageSource(source, root);
          // `path` is canonical, so it must be named exactly: whole, or relative to the root.
          return (
            shown._tag === "WorkspaceFile" &&
            shown.path === path &&
            (path === written || (root !== undefined && NodePath.relative(root, path) === written))
          );
        }),
    );
  });

  /**
   * The threads a subject reads that a text read, naming no thread, may be an artifact of.
   * Untraced: only `readsArtifact` calls it, inside its span.
   */
  const readableShells = Effect.fnUntraced(function* (subject: string) {
    const shared = [...access.sharedThreadIds(subject)].map((id) => ThreadId.make(id));
    const team = [...(yield* access.teamProjects(subject))].map((id) => ProjectId.make(id));
    const snapshots = yield* Effect.forEach(
      [
        ...(shared.length === 0 ? [] : [{ threadIds: shared }]),
        ...team.map((projectId) => ({ projectId })),
      ],
      (options) => threads.getShellSnapshot(options),
      { concurrency: "unbounded" },
    );
    return snapshots.flatMap((snapshot) => snapshot.threads);
  });

  const readsArtifact = Effect.fn("CollaboratorSharesFork.readsArtifact")(
    function* (subject: string, read: NonNullable<ReturnType<typeof artifactRead>>) {
      // On Windows a local-looking link or drive can reach a share, so no reply's media resolves
      // there; a linked artifact keeps its grant.
      const resolvable = read.media === true && (yield* HostProcess.Platform) !== "win32";
      const shells =
        read.threadId === undefined
          ? yield* readableShells(subject)
          : [yield* threads.getThreadShell(ThreadId.make(read.threadId))];
      for (const shell of shells) {
        if (shell === null || shell.deletedAt !== null) continue;
        const linked = linksPath(shell, read.path);
        if (!linked && !resolvable) continue;
        if (!(yield* access.canRead(subject, shell.id))) continue;
        if (linked) return true;
        // The file is touched only once the reply authorizes it.
        if ((yield* repliesShow(shell, read.path)) && (yield* servesMedia(read.path))) return true;
      }
      return false;
    },
    Effect.orElseSucceed(() => false),
  );

  return (subject: string, method: string, payload: unknown) => {
    const read = artifactRead(method, payload);
    return read === undefined ? Effect.undefined : readsArtifact(subject, read);
  };
});
