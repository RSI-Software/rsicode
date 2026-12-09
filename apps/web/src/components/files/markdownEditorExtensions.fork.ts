import { type AnyExtension, Node, type NodeViewRenderer } from "@tiptap/core";
import { CodeBlock } from "@tiptap/extension-code-block";
import { Image } from "@tiptap/extension-image";
import { Paragraph } from "@tiptap/extension-paragraph";
import { renderTableToMarkdown, Table, TableKit } from "@tiptap/extension-table";
import { TaskItem } from "@tiptap/extension-task-item";
import { TaskList } from "@tiptap/extension-task-list";
import { MarkdownManager } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { Marked, type marked } from "marked";

import { type RichSyntaxPresentation, richSyntaxExtensions } from "./markdownRichSyntax.fork";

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

// Text that starts a line the way a block does (`1. `, `- `, `# `, `> `, a fence or a rule)
// would read back as that block, so its first character is escaped.
const BLOCK_OPENER =
  /^( {0,3})(?:(\d{1,9})([.)])(?=\s|$)|[-+*>](?=\s|$)|#{1,6}(?=\s|$)|([`~])(?=\4{2})|([=_*-])(?=(?:[ \t]*\5)*[ \t]*$))/gm;

const FileParagraph = Paragraph.extend({
  // Tiptap unwraps a lone image into a block node, which this inline-image schema cannot hold.
  parseMarkdown: (token, h) =>
    token.tokens?.length === 1 && token.tokens[0]!.type === "image"
      ? h.createNode("paragraph", undefined, h.parseInline(token.tokens))
      : Paragraph.config.parseMarkdown!(token, h),
  renderMarkdown: (node, h, context) =>
    Paragraph.config.renderMarkdown!(node, h, context).replace(
      BLOCK_OPENER,
      (line, indent: string, digits?: string, dot?: string) =>
        digits ? `${indent}${digits}\\${dot}` : `${indent}\\${line.slice(indent.length)}`,
    ),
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

// Stand in for a space inside a cell while Tiptap's table writer collapses whitespace; a real
// KEPT character in the text travels as KEPT + LITERAL so it survives the swap back.
const KEPT = "\uE001";
const LITERAL = "\uE002";

// Tiptap's table writer leaves `|` in a cell bare, which splits the cell on the next read, and
// collapses every run of spaces in a cell, so `two  words` or a code span's spacing never saves.
const FileTable = Table.extend({
  renderMarkdown: (node, h) =>
    renderTableToMarkdown(node, {
      ...h,
      renderChildren: (...args) =>
        h
          .renderChildren(...args)
          // A pipe after an odd run of backslashes is already escaped.
          .replace(/(\\*)\|/g, (pipe, slashes: string) =>
            slashes.length % 2 ? pipe : `${slashes}\\|`,
          )
          .replaceAll(KEPT, KEPT + LITERAL)
          .replace(/(?<=\S) {2,}(?=\S)/g, (run) => ` ${KEPT.repeat(run.length - 1)}`),
    }).replace(/\uE001(\uE002)?/g, (_, literal?: string) => (literal ? KEPT : " ")),
});

/** Views the editor mounts; without them the schema parses and writes Markdown headlessly. */
export interface MarkdownViews {
  readonly codeBlock: NodeViewRenderer;
  readonly image: NodeViewRenderer;
  readonly rich: RichSyntaxPresentation;
}

/** The file editor's schema: the chat box's Tiptap engine plus file-only syntax. */
export function markdownSchemaExtensions(views?: MarkdownViews): AnyExtension[] {
  return [
    StarterKit.configure({
      // Markdown has no underline; an empty trailing paragraph would be an edit on open.
      underline: false,
      trailingNode: false,
      link: { openOnClick: false },
      codeBlock: false,
      paragraph: false,
    }),
    FileParagraph,
    views ? FileCodeBlock.extend({ addNodeView: () => views.codeBlock }) : FileCodeBlock,
    Frontmatter,
    ...richSyntaxExtensions(views?.rich),
    TableKit.configure({ table: false }),
    FileTable.configure({ resizable: false }),
    TaskList,
    TaskItem.configure({ nested: true }),
    views
      ? Image.configure({ inline: true }).extend({ addNodeView: () => views.image })
      : Image.configure({ inline: true }),
  ];
}

/** Parses and writes Markdown with the editor's schema, outside any editor. */
export function markdownManager(): MarkdownManager {
  const manager = new MarkdownManager({
    // Extensions register their tokenizers on this instance; the shared `marked` would collect them.
    marked: new Marked({ gfm: true }) as unknown as typeof marked,
    extensions: markdownSchemaExtensions(),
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
