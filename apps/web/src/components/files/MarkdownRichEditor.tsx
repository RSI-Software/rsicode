import { EditorContent, useEditor } from "@tiptap/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { resolvePierreIconColor } from "~/components/chat/PierreEntryIcon";
import { useFileEditorSaveShortcutFork } from "./fileEditorSaveShortcut.fork";
import { markdownManager } from "./markdownEditorExtensions.fork";
import { markdownEditorExtensions } from "./markdownEditorViews.fork";
import type { WorkspaceImageUrl } from "./markdownImages.fork";
import { markdownSource } from "./markdownSource.fork";
import "./markdown-rich-editor.css";

interface MarkdownRichEditorProps {
  readonly value: string;
  readonly onChange: (markdown: string) => void;
  readonly onSave: () => void;
  readonly cwd: string;
  readonly relativePath: string;
  readonly onOpenFile: (relativePath: string) => void;
  readonly theme: "light" | "dark";
  readonly wordWrap: boolean;
  readonly imageUrl: WorkspaceImageUrl;
}

export function MarkdownRichEditor({
  value,
  onChange,
  onSave,
  cwd,
  relativePath,
  onOpenFile,
  theme,
  wordWrap,
  imageUrl,
}: MarkdownRichEditorProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  useFileEditorSaveShortcutFork(rootRef, onSave);
  const lastMarkdownRef = useRef(value);
  // Built once; the views read `latest` when they draw, so it stays current.
  const [{ source, latest, extensions }] = useState(() => {
    const source = markdownSource(markdownManager(), value);
    const latest = { cwd, relativePath, onOpenFile, theme, imageUrl };
    return {
      source,
      latest,
      extensions: [...markdownEditorExtensions(() => latest), source.extension],
    };
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes the latest props the editor's views read outside React.
  useLayoutEffect(() => {
    Object.assign(latest, { cwd, relativePath, onOpenFile, theme, imageUrl });
  });
  const editor = useEditor({
    extensions,
    content: source.content,
    editorProps: {
      attributes: { class: "t3-markdown-editor__prose", spellcheck: "true" },
    },
    onUpdate: () => {
      const markdown = source.markdown();
      if (markdown === lastMarkdownRef.current) return;
      lastMarkdownRef.current = markdown;
      onChange(markdown);
    },
  });

  // `value` echoes this editor's own changes back through the optimistic file,
  // so only a different value is new content from disk (refresh, reopen,
  // focus, or an agent edit). Unsaved edits stay in the optimistic file, so
  // they arrive here as the echo and are never replaced.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes disk changes of `value` into the editor instance.
  useEffect(() => {
    if (!editor?.isInitialized || value === lastMarkdownRef.current) return;
    lastMarkdownRef.current = value;
    source.load(value, editor.view);
  }, [editor, source, value]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- recolors file icons drawn into the editor DOM outside React.
  useEffect(() => {
    if (!editor?.isInitialized) return;
    editor.view.dom.querySelectorAll<SVGSVGElement>("svg[data-icon-token]").forEach((icon) => {
      icon.style.color = resolvePierreIconColor(icon.dataset["iconToken"], theme);
    });
  }, [editor, theme]);

  return (
    <div
      ref={rootRef}
      className="group/markdown-editor min-h-0 flex-1 overflow-y-auto bg-background"
      data-word-wrap={wordWrap ? "true" : "false"}
    >
      <EditorContent className="min-h-full" editor={editor} />
    </div>
  );
}
