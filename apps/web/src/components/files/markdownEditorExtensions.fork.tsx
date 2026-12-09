import { type AnyExtension, Extension, Node, type NodeViewRenderer } from "@tiptap/core";
import { CodeBlock } from "@tiptap/extension-code-block";
import { Paragraph } from "@tiptap/extension-paragraph";
import { Image } from "@tiptap/extension-image";
import { renderTableToMarkdown, Table, TableKit } from "@tiptap/extension-table";
import { TaskItem } from "@tiptap/extension-task-item";
import { TaskList } from "@tiptap/extension-task-list";
import { MarkdownManager } from "@tiptap/markdown";
import type { Mark, Node as ProseNode } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { type NodeViewProps, ReactNodeViewRenderer } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Marked, type marked } from "marked";
import { useEffect, useRef, useState } from "react";

import { ComposerCodeBlockNodeView } from "~/components/chat/ComposerCodeBlockNodeView";
import { resolvePierreIconColor } from "~/components/chat/PierreEntryIcon";
import { composerCodeBlockHighlight } from "~/components/composerCodeBlockHighlight";
import { languageOfInfoString } from "~/composer-code-languages";
import { resolveDiffThemeName } from "~/lib/diffRendering";
import { ensurePierreIconSprite, resolvePierreIconForEntry } from "~/pierre-icons";
import { colorSwatchStyle } from "./colorSwatch.fork";
import {
  documentDirectory,
  resolveWorkspaceImage,
  type WorkspaceImageUrl,
} from "./markdownImages.fork";
import { richSyntaxExtensions } from "./markdownRichSyntax.fork";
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

// YAML frontmatter has no Markdown syntax of its own; without a node, its fences read as rules.
const Frontmatter = Node.create({
  name: "frontmatter",
  group: "block",
  content: "text*",
  marks: "",
  code: true,
  defining: true,
  parseHTML: () => [{ tag: "pre[data-frontmatter]", preserveWhitespace: "full" }],
  renderHTML: () => [
    "pre",
    { "data-frontmatter": "true", class: "t3-markdown-frontmatter" },
    ["code", {}, 0],
  ],
  markdownTokenizer: {
    name: "frontmatter",
    level: "block",
    start: () => -1,
    tokenize: (src, tokens) => {
      if (tokens.length > 0) return undefined;
      const match = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(src);
      return match ? { type: "frontmatter", raw: match[0], text: match[1] ?? "" } : undefined;
    },
  },
  parseMarkdown: (token, h) =>
    h.createNode("frontmatter", {}, token.text ? [h.createTextNode(token.text)] : []),
  renderMarkdown: (node, h) => `---\n${h.renderChildren(node.content ?? [])}\n---`,
});

// Tiptap unwraps a lone image into a block node, which this inline-image schema cannot hold.
const InlineImageParagraph = Paragraph.extend({
  parseMarkdown: (token, h) =>
    token.tokens?.length === 1 && token.tokens[0]!.type === "image"
      ? h.createNode("paragraph", undefined, h.parseInline(token.tokens))
      : Paragraph.config.parseMarkdown!(token, h),
});

// Tiptap's fence reader drops indented fences, and its writer always fences with three
// backticks, so code holding a fence would split on the next read.
const FileCodeBlock = CodeBlock.extend({
  parseMarkdown: (token, h) =>
    h.createNode(
      "codeBlock",
      { language: token.lang || null },
      token.text ? [h.createTextNode(token.text)] : [],
    ),
  renderMarkdown: (node, h) => {
    const code = h.renderChildren(node.content ?? []);
    const info = String(node.attrs?.["language"] ?? "");
    // A backtick fence cannot carry backticks in its info string.
    const mark = info.includes("`") ? "~" : "`";
    const runs = code.match(mark === "`" ? /`+/g : /~+/g) ?? [];
    const fence = mark.repeat(Math.max(2, ...runs.map((run) => run.length)) + 1);
    // An info string led by the fence character would lengthen the fence.
    return `${fence}${info.startsWith(mark) ? " " : ""}${info}\n${code}\n${fence}`;
  },
});

// Tiptap's table writer leaves `|` in a cell bare, which splits the cell on the next read.
const PipeSafeTable = Table.extend({
  renderMarkdown: (node, h) =>
    renderTableToMarkdown(node, {
      ...h,
      renderChildren: (...args) =>
        // A pipe after an odd run of backslashes is already escaped.
        h
          .renderChildren(...args)
          .replace(/(\\*)\|/g, (pipe, slashes: string) =>
            slashes.length % 2 ? pipe : `${slashes}\\|`,
          ),
    }),
});

/** Parses and writes Markdown with the editor's schema, outside any editor. */
export function markdownManager(): MarkdownManager {
  const manager = new MarkdownManager({
    // Extensions register their tokenizers on this instance; the shared `marked` would collect them.
    marked: new Marked({ gfm: true }) as unknown as typeof marked,
    extensions: markdownEditorExtensions(),
  });
  // The text writer (`encodeTextForMarkdown`) turns every `&` and `<` into an entity, so typing
  // `A & B` saves `A &amp; B`; keep only those that would read back as an entity or a tag.
  const writer = manager as unknown as { encodeTextForMarkdown: (...args: unknown[]) => string };
  const encode = writer.encodeTextForMarkdown.bind(manager);
  writer.encodeTextForMarkdown = (text, ...rest) => {
    const encoded = encode(text, ...rest);
    // Code comes back unchanged; its `&amp;` is literal text.
    if (encoded === text) return encoded;
    return encoded.replace(/&amp;(?!#?\w+;)/g, "&").replace(/&lt;(?![A-Za-z/!?])/g, "<");
  };
  return manager;
}

/** The file editor's schema, and its views when given props: the chat box's Tiptap engine plus file-only syntax. */
export function markdownEditorExtensions(options?: MarkdownEditorPresentation): AnyExtension[] {
  return [
    StarterKit.configure({
      // Markdown has no underline; an empty trailing paragraph would be an edit on open.
      underline: false,
      trailingNode: false,
      link: { openOnClick: false },
      codeBlock: false,
      paragraph: false,
    }),
    InlineImageParagraph,
    options
      ? FileCodeBlock.extend({
          addNodeView: () =>
            ReactNodeViewRenderer(CodeBlockView, {
              stopEvent: ({ event }) =>
                event.target instanceof Element &&
                (event.target.closest(".chat-markdown-codeblock-header") !== null ||
                  event.target.closest(".t3-markdown-editor__codeblock-diagram") !== null),
            }),
        })
      : FileCodeBlock,
    Frontmatter,
    ...richSyntaxExtensions(options),
    TableKit.configure({ table: false }),
    PipeSafeTable.configure({ resizable: false }),
    TaskList,
    TaskItem.configure({ nested: true }),
    options
      ? Image.configure({ inline: true }).extend({ addNodeView: () => imageView(options) })
      : Image.configure({ inline: true }),
    ...(options
      ? [
          presentationPlugins(options),
          composerCodeBlockHighlight({
            resolveTheme: () => resolveDiffThemeName(options().theme),
          }),
        ]
      : []),
  ];
}

function MermaidPreview({ source }: { readonly source: string }) {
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
      className={`t3-markdown-editor__codeblock-diagram${invalid ? " is-invalid" : ""}`}
    />
  );
}

/** The chat box's code block, with a live diagram under Mermaid source. */
function CodeBlockView(props: NodeViewProps) {
  const language = languageOfInfoString(String(props.node.attrs["language"] ?? ""));
  return (
    <>
      <ComposerCodeBlockNodeView {...props} />
      {language === "mermaid" ? <MermaidPreview source={props.node.textContent} /> : null}
    </>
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
