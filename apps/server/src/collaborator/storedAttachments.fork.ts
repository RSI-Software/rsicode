// Fork-only (colleague-collab): a waiting message's files, stored as its thread's own so they
// outlive the day the pending-upload sweep allows, as a guest's waiting message's are. Sending
// the message hands them to the thread; dropping it deletes them.
import { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as AttachmentClaims from "../orchestration-v2/AttachmentClaims.ts";
import type * as DocumentText from "../provider/DocumentText.ts";

const AttachmentsJson = Schema.fromJsonString(Schema.Array(ChatAttachment));
const decodeAttachments = Schema.decodeUnknownOption(AttachmentsJson);
const encodeAttachments = Schema.encodeSync(AttachmentsJson);

/** A row's `attachments_json`, to spread into the message it reads as. */
export const attachmentsFromColumnFork = (json: string | null) =>
  Option.match(decodeAttachments(json), {
    onNone: () => ({}),
    onSome: (attachments) => (attachments.length === 0 ? {} : { attachments }),
  });

export const attachmentsColumnFork = (attachments: ReadonlyArray<ChatAttachment>) =>
  attachments.length === 0 ? null : encodeAttachments(attachments);

const notUploaded = new AttachmentClaims.AttachmentClaimError({
  message: "Attach files by uploading them.",
});

export const makeStoredAttachmentsFork = Effect.gen(function* () {
  const context = yield* Effect.context<
    FileSystem.FileSystem | ServerConfig.ServerConfig | DocumentText.DocumentText
  >();
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;

  /** Only fresh uploads: naming a stored file would later delete or send another thread's. */
  const store = (threadId: string, attachments: ReadonlyArray<ChatAttachment> = []) =>
    attachments.length === 0
      ? Effect.succeed({ attachments: [], claimedPaths: [] })
      : attachments.every(AttachmentClaims.attachmentIsPendingUpload)
        ? AttachmentClaims.claimPendingAttachments({ threadId, attachments }).pipe(
            Effect.provide(context),
          )
        : Effect.fail(notUploaded);

  const removePaths = (paths: ReadonlyArray<string>) =>
    AttachmentClaims.releaseClaimedAttachments(paths).pipe(Effect.provide(context));

  const remove = (attachments: ReadonlyArray<ChatAttachment> = []) =>
    removePaths(
      attachments.flatMap(
        (attachment) => resolveAttachmentPath({ attachmentsDir, attachment }) ?? [],
      ),
    );

  return { store, remove, removePaths };
});
