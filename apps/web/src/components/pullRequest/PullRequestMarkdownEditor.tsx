import { T, useGT } from "gt-react";
import { useState } from "react";
import { AuthSourceControlWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  PullRequestAttachmentBarFork,
  usePullRequestAttachmentFork,
  type PullRequestAttachmentTarget,
} from "./PullRequestMarkdownEditor.fork"; // fork-hook: upstream-fixes/pr-editor-attachment-import

import { cn } from "~/lib/utils";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";

import { Button } from "../ui/button";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { PullRequestMarkdown } from "./PullRequestMarkdown";
import {
  PullRequestMarkdownTextarea,
  type PullRequestCompletionScope,
} from "./PullRequestMarkdownTextarea";

export function PullRequestMarkdownEditor({
  value,
  cwd,
  environmentId,
  completionScope,
  threadRef = null,
  placeholder,
  label,
  saving,
  allowEmpty = false,
  attachment,
  className,
  onSave,
  onCancel,
  onDraftChange,
}: {
  readonly value: string;
  readonly cwd: string;
  readonly environmentId: EnvironmentId;
  readonly completionScope: PullRequestCompletionScope | null;
  readonly threadRef?: ScopedThreadRef | null;
  readonly placeholder?: string | undefined;
  readonly label: string;
  readonly saving: boolean;
  readonly allowEmpty?: boolean;
  /** fork-owned: present only for a connected, host-backed PR description. (upstream-shape debt) */
  readonly attachment?: PullRequestAttachmentTarget | undefined;
  readonly className?: string | undefined;
  readonly onSave: (next: string) => void;
  readonly onCancel: () => void;
  readonly onDraftChange?: (next: string) => void;
}) {
  const gt = useGT();
  const canWriteSourceControl = useEnvironmentScope(environmentId, AuthSourceControlWriteScope);
  const [draft, setDraft] = useState(value);
  const [preview, setPreview] = useState(false);
  const [seed, setSeed] = useState(value);
  const attachmentFork = usePullRequestAttachmentFork({
    attachment,
    environmentId,
    value,
    draft,
    setDraft,
  }); // fork-hook: upstream-fixes/pr-editor-attachment
  if (seed !== value) {
    setSeed(value);
    setDraft(value);
  }
  const empty = draft.trim().length === 0;
  const saveDisabled = !canWriteSourceControl || attachmentFork.busy || (empty && !allowEmpty);

  return (
    <div
      className={cn("space-y-2", className)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (
          event.key === "Enter" &&
          (event.metaKey || event.ctrlKey) &&
          !event.shiftKey &&
          !event.altKey
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (
            !saveDisabled &&
            !event.repeat &&
            readEnvironmentScope(environmentId, AuthSourceControlWriteScope)
          )
            onSave(draft);
          return;
        }
        if (event.key !== "Escape" || attachmentFork.busy) return;
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }}
    >
      <ToggleGroup
        aria-label={gt`Markdown editor mode`}
        variant="segmented"
        value={[preview ? "preview" : "write"]}
        disabled={attachmentFork.busy}
        onValueChange={(next) => {
          const mode = next[0];
          if (mode === "write" || mode === "preview") setPreview(mode === "preview");
        }}
      >
        <Toggle value="write">
          <T context="verb, markdown editor mode">Write</T>
        </Toggle>
        <Toggle value="preview">
          <T context="markdown editor mode">Preview</T>
        </Toggle>
      </ToggleGroup>
      {preview ? (
        <div className="rounded-lg border border-border/60 px-3 py-2">
          {empty ? (
            <p className="text-xs text-muted-foreground">
              <T>Nothing to preview.</T>
            </p>
          ) : (
            <PullRequestMarkdown
              text={draft}
              cwd={cwd}
              environmentId={environmentId}
              threadRef={threadRef}
            />
          )}
        </div>
      ) : (
        <PullRequestMarkdownTextarea
          autoFocus
          disabled={attachmentFork.busy}
          completionScope={completionScope}
          value={draft}
          rows={6}
          placeholder={placeholder}
          aria-label={label}
          onValueChange={(next) => {
            setDraft(next);
            onDraftChange?.(next);
          }}
          {...attachmentFork.textareaProps} // fork-hook: upstream-fixes/pr-editor-attachment-textarea
        />
      )}
      {/* fork-hook: upstream-fixes/pr-editor-attachment-bar */}
      <PullRequestAttachmentBarFork
        fork={attachmentFork}
        attachment={attachment}
        busy={attachmentFork.busy}
        preview={preview}
      />
      {/* fork-hook-end */}
      <div className="flex justify-end gap-2">
        <Button size="xs" variant="ghost" disabled={attachmentFork.busy} onClick={onCancel}>
          <T>Cancel</T>
        </Button>
        <Button
          size="xs"
          variant="outline"
          disabled={
            !canWriteSourceControl || saving || attachmentFork.busy || (empty && !allowEmpty)
          } // fork-hook: upstream-fixes/split-session-permissions
          onClick={() => {
            if (
              !readEnvironmentScope(environmentId, AuthSourceControlWriteScope) ||
              saving ||
              attachmentFork.busy || // fork-hook: upstream-fixes/split-session-permissions
              (empty && !allowEmpty)
            )
              return;
            onSave(draft);
          }}
        >
          {saving ? gt`Saving...` : gt`Save`}
        </Button>
      </div>
    </div>
  );
}
