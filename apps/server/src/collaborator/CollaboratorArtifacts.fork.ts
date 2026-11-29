// Fork-only (colleague-collab): a collaborator's grant carries no file read, so the files an agent
// linked to a thread they read are the only host files they open. The link is the permission.
// @effect-diagnostics-next-line nodeBuiltinImport:off -- the payload guard is pure, before any service.
import * as NodePath from "node:path";

import {
  type OrchestrationV2ThreadShell,
  ProjectId,
  ThreadId,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";

// The reader follows `link/..` and `~/` as written, so only a path in its literal form matches a link.
const literalPath = (value: unknown): value is string =>
  typeof value === "string" && !value.startsWith("~") && !value.split(/[\\/]/).includes("..");

/**
 * The host file a read names, when a linked artifact could answer it: a text read, or an asset
 * URL that grants that file alone. An HTML page's workspace grant also serves the files beside it.
 */
const artifactRead = (
  method: string,
  payload: unknown,
): { readonly threadId?: string; readonly path: string } | undefined => {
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
  return exact &&
    typeof resource.threadId === "string" &&
    literalPath(resource.path) &&
    NodePath.isAbsolute(resource.path)
    ? { threadId: resource.threadId, path: NodePath.resolve(resource.path) }
    : undefined;
};

const linksPath = (thread: OrchestrationV2ThreadShell, path: string) =>
  (thread.artifacts ?? []).some((link) => link.path === path);

/**
 * Answers whether a linked artifact authorizes a collaborator's RPC: `undefined` when the RPC
 * reads no host file, else whether a thread they read links that file. Fails closed.
 * Untraced: it runs once, at session construction; each check traces in `readsArtifact`.
 */
export const makeCollaboratorArtifacts = Effect.fnUntraced(function* (access: {
  readonly sharedThreadIds: (subject: string) => Iterable<string>;
  readonly teamProjects: (subject: string) => Effect.Effect<ReadonlySet<string>>;
  readonly canRead: (subject: string, threadId: string) => Effect.Effect<boolean>;
}) {
  const threads = yield* ThreadManagement.ThreadManagementService;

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
      const shells =
        read.threadId === undefined
          ? yield* readableShells(subject)
          : [yield* threads.getThreadShell(ThreadId.make(read.threadId))];
      for (const shell of shells) {
        if (shell === null || shell.deletedAt !== null || !linksPath(shell, read.path)) continue;
        if (yield* access.canRead(subject, shell.id)) return true;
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
