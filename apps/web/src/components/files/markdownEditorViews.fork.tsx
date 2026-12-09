import { type AnyExtension, Extension, type NodeViewRenderer } from "@tiptap/core";
import type { Mark, Node as ProseNode } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import {
  NodeViewContent,
  NodeViewWrapper,
  type NodeViewProps,
  ReactNodeViewRenderer,
} from "@tiptap/react";
import { useGT } from "gt-react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { ComposerCodeBlockLanguagePicker } from "~/components/chat/ComposerCodeBlockLanguagePicker";
import { MarkdownCodeBlockFrame } from "~/components/chat/MarkdownCodeBlock";
import { extractFenceTitle } from "~/components/chat/MarkdownCodeBlock.logic";
import { resolvePierreIconColor } from "~/components/chat/PierreEntryIcon";
import { composerCodeBlockHighlight } from "~/components/composerCodeBlockHighlight";
import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { languageOfInfoString, withInfoStringLanguage } from "~/composer-code-languages";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { resolveDiffThemeName } from "~/lib/diffRendering";
import { ensurePierreIconSprite, resolvePierreIconForEntry } from "~/pierre-icons";
import { colorSwatchStyle } from "./colorSwatch.fork";
import { markdownSchemaExtensions } from "./markdownEditorExtensions.fork";
import {
  documentDirectory,
  resolveWorkspaceImage,
  type WorkspaceImageUrl,
} from "./markdownImages.fork";
import { renderMermaid } from "./markdownMermaid.fork";
import { resolveRichMarkdownEditorLinkMeta } from "./richMarkdownEditorLinks";

/** The editor's latest props, read when a view draws. */
export type MarkdownEditorPresentation = () => {
  readonly cwd: string;
  readonly relativePath: string;
  readonly onOpenFile: (relativePath: string) => void;
  readonly theme: "light" | "dark";
  readonly imageUrl: WorkspaceImageUrl;
};

/** The file editor's schema with its views: chips, images, code blocks, diagrams, swatches. */
export function markdownEditorExtensions(options: MarkdownEditorPresentation): AnyExtension[] {
  return [
    ...markdownSchemaExtensions({
      codeBlock: ReactNodeViewRenderer(CodeBlockView, {
        // Header clicks would move ProseMirror's selection, as in the chat box.
        stopEvent: ({ event }) =>
          event.target instanceof Element &&
          event.target.closest(
            ".chat-markdown-codeblock-header, .t3-markdown-editor__codeblock-diagram",
          ) !== null,
      }),
      image: imageView(options),
      rich: options,
    }),
    presentationPlugins(options),
    composerCodeBlockHighlight({ resolveTheme: () => resolveDiffThemeName(options().theme) }),
  ];
}

function MermaidPreview({
  source,
  onEdit,
}: {
  readonly source: string;
  readonly onEdit: () => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [invalid, setInvalid] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- draws the diagram into a DOM node Mermaid owns; typing waits for a pause.
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    let cleanup = () => {};
    const timer = window.setTimeout(() => {
      element.replaceChildren();
      cleanup = renderMermaid(element, source.trim(), setInvalid);
    }, 250);
    return () => {
      window.clearTimeout(timer);
      cleanup();
    };
  }, [source]);
  return (
    <div
      ref={ref}
      contentEditable={false}
      // Clicking the diagram edits its source, as the text cursor promises.
      onMouseDown={(event) => {
        event.preventDefault();
        onEdit();
      }}
      className={`t3-markdown-editor__codeblock-diagram${invalid ? " is-invalid" : ""}`}
    />
  );
}

/**
 * The chat box's code block frame, language picker and highlighting, plus what a file shows that
 * a draft does not: its fence title, a Copy button, and a live diagram under Mermaid source.
 */
function CodeBlockView({ node, editor, getPos, updateAttributes }: NodeViewProps) {
  const gt = useGT();
  const theme = useRenderedAppearance();
  const { copyToClipboard, isCopied } = useCopyToClipboard({ timeout: 1200 });
  const info = typeof node.attrs["language"] === "string" ? node.attrs["language"] : "";
  const language = languageOfInfoString(info);
  const fenceTitle = extractFenceTitle(info.trim().slice(language.length).trim());
  const copyLabel = isCopied ? gt`Copied` : gt`Copy code`;

  const focusEnd = () => {
    const position = getPos();
    if (typeof position === "number") {
      editor
        .chain()
        .focus(position + 1 + node.content.size)
        .run();
    }
  };
  const changeLanguage = (next: string) => {
    updateAttributes({ language: withInfoStringLanguage(info, next) });
    focusEnd();
  };

  return (
    <MarkdownCodeBlockFrame
      as={NodeViewWrapper}
      language={language || "text"}
      fenceTitle={fenceTitle}
      theme={theme}
      headerProps={{ contentEditable: false }}
      {...(fenceTitle
        ? {}
        : {
            title: (
              <ComposerCodeBlockLanguagePicker
                language={language}
                theme={theme}
                disabled={!editor.isEditable}
                onChange={changeLanguage}
              />
            ),
          })}
      actions={
        <SharedTooltipTrigger
          label={copyLabel}
          render={
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              onClick={() => copyToClipboard(node.textContent)}
              aria-label={copyLabel}
            />
          }
        >
          {isCopied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
        </SharedTooltipTrigger>
      }
    >
      <div className="chat-markdown-shiki">
        <pre className="max-w-full overflow-x-auto px-3 pt-1 pb-2">
          <NodeViewContent<"code">
            as="code"
            className="block min-h-[1lh] font-mono whitespace-pre-wrap text-inherit [overflow-wrap:anywhere] group-data-[word-wrap=false]/markdown-editor:whitespace-pre group-data-[word-wrap=false]/markdown-editor:[overflow-wrap:normal]"
          />
        </pre>
      </div>
      {language === "mermaid" ? (
        <MermaidPreview source={node.textContent} onEdit={focusEnd} />
      ) : null}
    </MarkdownCodeBlockFrame>
  );
}

function iconElement(path: string, theme: "light" | "dark"): SVGSVGElement | null {
  const icon = resolvePierreIconForEntry(path, "file");
  if (!icon) return null;
  ensurePierreIconSprite();
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.dataset["pierreIcon"] = icon.name;
  svg.dataset["iconToken"] = icon.token ?? "default";
  svg.style.color = resolvePierreIconColor(icon.token, theme);
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#${icon.name}`);
  svg.append(use);
  return svg;
}

// The chat file-mention chip look, owned here because the editor decorates raw DOM and
// cannot render the React chip component.
const FILE_LINK_CHIP_CLASS_NAME =
  "inline-flex h-[1.41em] max-w-full items-center gap-[0.33em] rounded-[0.5em] px-[0.5em] font-medium leading-none align-middle border border-border/70 bg-accent/40 text-foreground text-[12px] border-[color-mix(in_oklab,var(--context-chip-accent)_34%,var(--contrast-border))] bg-[color-mix(in_oklab,var(--context-chip-accent)_11%,transparent)] text-[color-mix(in_oklab,var(--context-chip-accent)_22%,var(--contrast-foreground))] [--context-chip-accent:oklch(0.62_0.11_215)]";

/** Workspace file links render as the chat's file chips and open in the file panel. */
function linkView(options: MarkdownEditorPresentation) {
  return (mark: Mark) => {
    const href = String(mark.attrs["href"] ?? "");
    const dom = document.createElement("a");
    const contentDOM = document.createElement("span");
    dom.setAttribute("href", href);
    const title = mark.attrs["title"];
    if (typeof title === "string") dom.setAttribute("title", title);
    const file = resolveRichMarkdownEditorLinkMeta(
      href,
      options().cwd,
      documentDirectory(options().cwd, options().relativePath),
    );
    if (file?.workspaceRelativePath) {
      const iconSlot = document.createElement("span");
      iconSlot.className = "t3-markdown-editor__file-icon";
      const icon = iconElement(file.filePath, options().theme);
      if (icon) iconSlot.append(icon);
      dom.className = `${FILE_LINK_CHIP_CLASS_NAME} t3-markdown-editor__file-link`;
      // The label truncates to the chip, as the chat chip's label does.
      contentDOM.className = "min-w-0 truncate";
      dom.dataset["filePath"] = file.workspaceRelativePath;
      dom.title = file.displayPath;
      dom.append(iconSlot);
      const relativePath = file.workspaceRelativePath;
      dom.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        options().onOpenFile(relativePath);
      });
    } else {
      // A plain link would navigate the app window.
      dom.addEventListener("click", (event) => event.preventDefault());
    }
    dom.append(contentDOM);
    return { dom, contentDOM };
  };
}

function swatchDecorations(doc: ProseNode): DecorationSet {
  const decorations: Decoration[] = [];
  doc.descendants((node, position) => {
    if (!node.isText || !node.marks.some((mark) => mark.type.name === "code")) return;
    const style = colorSwatchStyle(node.text ?? "");
    if (!style) return;
    decorations.push(
      Decoration.widget(
        position + node.nodeSize,
        () => Object.assign(document.createElement("span"), { style: style }),
        { key: style, side: -1, marks: node.marks },
      ),
    );
  });
  return DecorationSet.create(doc, decorations);
}

const presentationPlugins = (options: MarkdownEditorPresentation) =>
  Extension.create({
    name: "markdownPresentation",
    addProseMirrorPlugins: () => [
      new Plugin({ props: { markViews: { link: linkView(options) } } }),
      new Plugin<DecorationSet>({
        state: {
          init: (_config, state) => swatchDecorations(state.doc),
          apply: (tr, previous) => (tr.docChanged ? swatchDecorations(tr.doc) : previous),
        },
        props: {
          decorations(state) {
            return this.getState(state);
          },
        },
      }),
    ],
  });

function imageView(options: MarkdownEditorPresentation): NodeViewRenderer {
  return ({ node }) => {
    const dom = document.createElement("img");
    dom.alt = String(node.attrs["alt"] ?? "");
    const title = String(node.attrs["title"] ?? "");
    if (title) dom.title = title;
    dom.setAttribute("src", String(node.attrs["src"] ?? ""));
    resolveWorkspaceImage(
      dom,
      documentDirectory(options().cwd, options().relativePath),
      options().imageUrl,
    );
    return { dom, ignoreMutation: () => true };
  };
}
