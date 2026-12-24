// Fork-only (colleague-collab): copies one image or file between two servers as a pending upload:
// a colleague's thread's onto this machine for "Fork to my machine", and a message queued here
// for an offline colleague onto theirs once they are back. The source mints a signed URL for it,
// as it does to show it, and whoever receives the upload claims it.
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import {
  deletePendingAttachmentUpload,
  runAttachmentUploadCycle,
} from "@t3tools/client-runtime/state/attachments";
import { awaitAtomResult } from "@t3tools/client-runtime/state/runtime";
import type { AttachmentCreateUploadUrlInput } from "@t3tools/contracts/assets";
import {
  type ChatAttachment,
  ChatAttachmentId,
  PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES,
} from "@t3tools/contracts/chatAttachment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { assetEnvironment } from "~/state/assets";
import { attachmentEnvironment } from "~/state/attachments";
import { readPreparedConnection } from "~/state/session";

// The dialog cannot close while it forks, so a stalled transfer counts as not copied.
const COPY_TIMEOUT = "1 minute";

/** The upload slot `attachment` needs here, or null for a kind this server takes no upload of. */
const uploadOf = (attachment: ChatAttachment): AttachmentCreateUploadUrlInput | null => {
  const { name, sizeBytes } = attachment;
  if (attachment.type === "file") {
    return { type: "file", name, mimeType: attachment.mimeType, sizeBytes };
  }
  const mimeType = PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES.find(
    (supported) => supported === attachment.mimeType.toLowerCase(),
  );
  return attachment.type === "image" && mimeType !== undefined
    ? { name, mimeType, sizeBytes }
    : null;
};

/**
 * Uploads `bytes` to `to` as a pending copy of `attachment`. Yields the copy, or null when `to`
 * takes no upload of its kind or the upload fails.
 */
export const uploadColleagueAttachmentFork = (
  registry: AtomRegistry.AtomRegistry,
  to: EnvironmentId,
) =>
  Effect.fn("ColleagueFork.uploadAttachment")(function* (
    attachment: ChatAttachment,
    bytes: Uint8Array,
  ) {
    const upload = uploadOf(attachment);
    if (upload === null || bytes.byteLength !== attachment.sizeBytes) return null;
    const http = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);
    const result = yield* runAttachmentUploadCycle({
      registry,
      createUploadUrl: attachmentEnvironment.createUploadUrl,
      remove: attachmentEnvironment.remove,
      environmentId: to,
      upload,
      resolveUploadUrl: (relativeUrl) => {
        const local = readPreparedConnection(to);
        return local === null ? null : resolveAssetUrl(local.httpBaseUrl, relativeUrl);
      },
      transport: (uploadUrl) =>
        http
          .execute(
            HttpClientRequest.post(uploadUrl).pipe(
              HttpClientRequest.bodyUint8Array(bytes, upload.mimeType),
            ),
          )
          .pipe(Effect.asVoid),
    });
    if (result.status === "uploaded") {
      return { ...attachment, id: ChatAttachmentId.make(result.attachmentId) };
    }
    if (result.attachmentId !== null) {
      deletePendingAttachmentUpload({
        registry,
        remove: attachmentEnvironment.remove,
        environmentId: to,
        attachmentId: result.attachmentId,
      });
    }
    return null;
  });

/**
 * Copies `attachment` from the server `from` to the server `to`. Yields the pending copy, or null
 * when it cannot be read there or stored here.
 */
export const copyColleagueAttachmentFork = (
  registry: AtomRegistry.AtomRegistry,
  from: EnvironmentId,
  to: EnvironmentId,
) =>
  Effect.fn("ColleagueFork.copyAttachment")(function* (attachment: ChatAttachment) {
    const host = readPreparedConnection(from);
    if (uploadOf(attachment) === null || host === null) return null;
    const http = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);
    const minted = yield* awaitAtomResult(
      registry,
      assetEnvironment.createUrl({
        environmentId: from,
        input: { resource: { _tag: "attachment", attachmentId: attachment.id } },
      }),
    );
    const url = resolveAssetUrl(host.httpBaseUrl, minted.relativeUrl);
    if (url === null) return null;
    const bytes = new Uint8Array(yield* (yield* http.get(url)).arrayBuffer);
    return yield* uploadColleagueAttachmentFork(registry, to)(attachment, bytes);
  }, Effect.timeout(COPY_TIMEOUT));
