// Fork-only (colleague-collab): a waiting or queued message's files, drawn as a guest's waiting
// message's are, so the host sees them before sending. `environmentId` is the server storing them.
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

import { useAssetUrls } from "~/assets/assetUrls";
import { isImageAttachment } from "../../types";
import { openExpandedImagePreview } from "../chat/ExpandedImageDialog";
import { buildExpandedImagePreview } from "../chat/ExpandedImagePreview";
import { GuestMessageAttachments } from "../chat/GuestMessageAttachments";

export function WaitingAttachmentsFork({
  environmentId,
  threadRef,
  attachments,
}: {
  readonly environmentId: EnvironmentId;
  /** The thread on screen, whose image viewer opens. */
  readonly threadRef: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };
  readonly attachments: ReadonlyArray<ChatAttachment>;
}) {
  const images = attachments.filter(isImageAttachment);
  const urls = useAssetUrls(
    environmentId,
    images.map((image) => ({ _tag: "attachment" as const, attachmentId: image.id })),
  );
  const urlById = new Map(images.map((image, index) => [image.id, urls[index] ?? undefined]));
  const openImage = (attachment: ChatAttachment) => {
    const preview = buildExpandedImagePreview(
      images.map((image) => ({ ...image, previewUrl: urlById.get(image.id) ?? "" })),
      attachment.id,
    );
    if (preview) {
      openExpandedImagePreview(
        scopedThreadKey(scopeThreadRef(threadRef.environmentId, threadRef.threadId)),
        preview,
      );
    }
  };
  return (
    <GuestMessageAttachments
      attachments={attachments}
      imageUrl={(attachment) => urlById.get(attachment.id)}
      onOpenImage={openImage}
    />
  );
}
