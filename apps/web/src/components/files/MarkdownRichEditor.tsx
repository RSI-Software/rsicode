import {
  defaultValueCtx,
  Editor,
  editorViewCtx,
  editorViewOptionsCtx,
  parserCtx,
  rootCtx,
  serializerCtx,
} from "@milkdown/core";
import { Plugin } from "@milkdown/prose/state";
import { $prose } from "@milkdown/utils";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useFileEditorSaveShortcutFork } from "./fileEditorSaveShortcut.fork";
import {
  markdownEditorPresentation,
  refreshMarkdownEditorPresentation,
} from "./markdownEditorPresentation";
import type { WorkspaceImageUrl } from "./markdownImages.fork";
import { markdownPipeline } from "./markdownPipeline";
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

/**
 * Replaces `@milkdown/react`, whose closure drags a Vue runtime and CodeMirror in. Unlike it,
 * `editorRef` is set synchronously while `ready` gates every action (the context is populated
 * only after creation), and `ready` stays false when `create()` rejects, so a failed editor
 * never runs a post-creation action.
 */
function useMilkdownEditor(
  rootRef: React.RefObject<HTMLDivElement | null>,
  build: (root: HTMLElement) => Editor,
) {
  // Only the first factory is ever used, which is what `useEditor(factory, [])`
  // did: every value it closes over is a ref, so the first closure stays current.
  // A future capture that is not a ref would go stale here.
  const buildRef = useRef(build);
  const editorRef = useRef<Editor | null>(null);
  const [ready, setReady] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mounts and tears down the Milkdown/ProseMirror editor on the DOM root.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const editor = buildRef.current(root);
    editorRef.current = editor;
    let disposed = false;
    const created = editor
      .create()
      .then(() => {
        if (!disposed) setReady(true);
      })
      .catch((error: unknown) => {
        console.error("failed to create the Markdown editor", error);
      });

    return () => {
      disposed = true;
      setReady(false);
      editorRef.current = null;
      // `created` already reported its own failure; a teardown that fails after a
      // successful create is a leaked ProseMirror view and must not be silent.
      void created
        .then(() => editor.destroy())
        .catch((error: unknown) => {
          console.error("failed to destroy the Markdown editor", error);
        });
    };
  }, [rootRef]);

  return { editor: editorRef, ready };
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
  const initialValueRef = useRef(value);
  const onChangeRef = useRef(onChange);
  const lastMarkdownRef = useRef(value);
  const syncingValueRef = useRef(false);
  const cwdRef = useRef(cwd);
  const sourcePathRef = useRef(relativePath);
  const onOpenFileRef = useRef(onOpenFile);
  const themeRef = useRef(theme);
  const imageUrlRef = useRef(imageUrl);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes the latest-prop refs the Milkdown plugins read outside React.
  useLayoutEffect(() => {
    onChangeRef.current = onChange;
    cwdRef.current = cwd;
    sourcePathRef.current = relativePath;
    onOpenFileRef.current = onOpenFile;
    themeRef.current = theme;
    imageUrlRef.current = imageUrl;
  });

  const { editor, ready } = useMilkdownEditor(rootRef, (root) => {
    const publishChanges = $prose(
      (ctx) =>
        new Plugin({
          view: () => ({
            update(view, previousState) {
              if (view.state.doc.eq(previousState.doc)) return;
              const markdown = ctx.get(serializerCtx)(view.state.doc);
              // A disk change loaded below is not an edit: saving its serialized
              // form would rewrite the file the user never touched.
              if (syncingValueRef.current) {
                lastMarkdownRef.current = markdown;
                return;
              }
              if (markdown === lastMarkdownRef.current) return;
              lastMarkdownRef.current = markdown;
              onChangeRef.current(markdown);
            },
          }),
        }),
    );

    return markdownPipeline(
      Editor.make().config((ctx) => {
        ctx.set(rootCtx, root);
        ctx.set(defaultValueCtx, initialValueRef.current);
        ctx.update(editorViewOptionsCtx, (previous) => ({
          ...previous,
          attributes: {
            class: "t3-markdown-editor__prose",
            spellcheck: "true",
          },
        }));
      }),
    )
      .use(
        markdownEditorPresentation({
          cwd: cwdRef,
          sourcePath: sourcePathRef,
          onOpenFile: onOpenFileRef,
          theme: themeRef,
          imageUrl: imageUrlRef,
        }),
      )
      .use(publishChanges);
  });

  // `value` echoes this editor's own changes back through the optimistic file,
  // so only a different value is new content from disk (refresh, reopen,
  // focus, or an agent edit). Unsaved edits stay in the optimistic file, so
  // they arrive here as the echo and are never replaced.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes disk changes of `value` into the Milkdown editor instance.
  useEffect(() => {
    if (!ready || value === lastMarkdownRef.current) return;
    // No try/finally: the React Compiler skips a hook that uses one.
    syncingValueRef.current = true;
    editor.current?.action((ctx) => {
      const view = ctx.get(editorViewCtx);
      const { doc, tr } = view.state;
      const next = ctx.get(parserCtx)(value);
      // Replace only the changed range, so the caret and undo steps map through it;
      // the disk change stays out of undo so Ctrl+Z never reverts it.
      const start = doc.content.findDiffStart(next.content);
      if (start !== null) {
        let { a: endA, b: endB } = doc.content.findDiffEnd(next.content)!;
        const overlap = Math.max(0, start - Math.min(endA, endB));
        endA += overlap;
        endB += overlap;
        tr.replace(start, endA, next.slice(start, endB));
      }
      view.dispatch(tr.setMeta("addToHistory", false));
    });
    syncingValueRef.current = false;
  }, [editor, ready, value]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes the theme into the Milkdown editor view's presentation.
  useEffect(() => {
    if (!ready) return;
    editor.current?.action((ctx) =>
      refreshMarkdownEditorPresentation(ctx.get(editorViewCtx), theme),
    );
  }, [editor, ready, theme]);

  return (
    <div
      className="t3-markdown-editor min-h-0 flex-1 overflow-y-auto bg-background"
      data-word-wrap={wordWrap ? "true" : "false"}
    >
      <div data-milkdown-root ref={rootRef} />
    </div>
  );
}
