import {
  type AnyExtension,
  type JSONContent,
  Mark,
  type MarkdownRendererHelpers,
  Node,
  type NodeViewRenderer,
  InputRule,
  textblockTypeInputRule,
} from "@tiptap/core";
import type { Node as ProseNode } from "@tiptap/pm/model";
import { NodeSelection, Plugin, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { scopeMarkdownCss } from "@t3tools/shared/markdownStyledHtml.fork";
import DOMPurify from "dompurify";
import { nameToEmoji } from "gemoji";
import {
  createElement,
  type IconNode,
  Info,
  Lightbulb,
  MessageSquareWarning,
  OctagonAlert,
  TriangleAlert,
} from "lucide";
import { Tokenizer, TokenizerMode } from "parse5";

import {
  documentDirectory,
  resolveWorkspaceImage,
  type WorkspaceImageUrl,
} from "./markdownImages.fork";

/** The editor's latest props, read when a view draws. */
export type RichSyntaxPresentation = () => {
  readonly cwd: string;
  readonly relativePath: string;
  readonly imageUrl: WorkspaceImageUrl;
};

// `==text==`; a lone `==` between spaces stays text, as on GitHub.
const Highlight = Mark.create({
  name: "highlight",
  parseHTML: () => [{ tag: "mark" }],
  renderHTML: () => ["mark", 0],
  markdownTokenizer: {
    name: "highlight",
    level: "inline",
    start: (src) => src.indexOf("=="),
    tokenize: (src, _tokens, lexer) => {
      const match = /^==(?=[^\s=])([^=]*?[^\s=])==(?!=)/.exec(src);
      return match
        ? { type: "highlight", raw: match[0], tokens: lexer.inlineTokens(match[1]!) }
        : undefined;
    },
  },
  parseMarkdown: (token, h) => h.applyMark("highlight", h.parseInline(token.tokens ?? [])),
  renderMarkdown: (node, h) => `==${h.renderChildren(node)}==`,
});

// `:rocket:` for GitHub's shortcodes only, so a time such as 10:30:00 stays text.
const Emoji = Node.create({
  name: "emoji",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes: () => ({ name: { default: "" } }),
  parseHTML: () => [
    { tag: "span[data-emoji]", getAttrs: (dom) => ({ name: dom.dataset["emoji"] }) },
  ],
  renderHTML: ({ node }) => [
    "span",
    { "data-emoji": node.attrs["name"], title: `:${node.attrs["name"]}:` },
    nameToEmoji[String(node.attrs["name"])] ?? `:${node.attrs["name"]}:`,
  ],
  markdownTokenizer: {
    name: "emoji",
    level: "inline",
    start: (src) => src.indexOf(":"),
    tokenize: (src) => {
      const match = /^:([\w+-]+):/.exec(src);
      return match && Object.hasOwn(nameToEmoji, match[1]!)
        ? { type: "emoji", raw: match[0], name: match[1] }
        : undefined;
    },
  },
  parseMarkdown: (token, h) => h.createNode("emoji", { name: token["name"] }),
  renderMarkdown: (node) => `:${node.attrs?.["name"]}:`,
  addInputRules() {
    return [
      new InputRule({
        find: /:([\w+-]+):$/,
        handler: ({ state, range, match }) => {
          if (!Object.hasOwn(nameToEmoji, match[1]!)) return null;
          state.tr.replaceWith(range.from, range.to, this.type.create({ name: match[1] }));
        },
      }),
    ];
  },
});

// GitHub math: `$…$` needs text right inside both dollars and no digit after, so prices stay text.
const InlineMath = Node.create({
  name: "inlineMath",
  group: "inline",
  inline: true,
  content: "text*",
  marks: "",
  code: true,
  parseHTML: () => [{ tag: "span[data-type=inlineMath]" }],
  renderHTML: () => ["span", { "data-type": "inlineMath" }, 0],
  markdownTokenizer: {
    name: "inlineMath",
    level: "inline",
    start: (src) => src.indexOf("$"),
    tokenize: (src) => {
      const match = /^\$(?!\$)([^\s$](?:[^$\n]*[^\s$\\])?)\$(?![\d$])/.exec(src);
      return match ? { type: "inlineMath", raw: match[0], text: match[1] ?? "" } : undefined;
    },
  },
  parseMarkdown: (token, h) =>
    h.createNode("inlineMath", {}, token.text ? [h.createTextNode(token.text)] : []),
  renderMarkdown: (node, h) => `$${h.renderChildren(node.content ?? [])}$`,
  addInputRules() {
    return [
      new InputRule({
        find: /(?:^|[^$\\])\$([^\s$](?:[^$]*[^\s$])?)\$$/,
        handler: ({ state, range, match }) => {
          const tex = match[1]!;
          // The range holds the match minus the closing `$` being typed; keep its leading character.
          const from = range.from + match[0].length - tex.length - 2;
          state.tr.replaceWith(from, range.to, this.type.create(null, state.schema.text(tex)));
        },
      }),
    ];
  },
});

const BlockMath = Node.create({
  name: "blockMath",
  group: "block",
  content: "text*",
  marks: "",
  code: true,
  defining: true,
  parseHTML: () => [{ tag: "div[data-type=blockMath]", preserveWhitespace: "full" }],
  renderHTML: () => ["div", { "data-type": "blockMath" }, ["pre", {}, ["code", {}, 0]]],
  markdownTokenizer: {
    name: "blockMath",
    level: "block",
    start: (src) => src.indexOf("$$"),
    tokenize: (src) => {
      const match = /^ {0,3}\$\$[ \t]*\n([\s\S]*?)\n? {0,3}\$\$[ \t]*(?:\n|$)/.exec(src);
      return match ? { type: "blockMath", raw: match[0], text: match[1] ?? "" } : undefined;
    },
  },
  parseMarkdown: (token, h) =>
    h.createNode("blockMath", {}, token.text ? [h.createTextNode(token.text)] : []),
  renderMarkdown: (node, h) => `$$\n${h.renderChildren(node.content ?? [])}\n$$`,
  addInputRules() {
    return [textblockTypeInputRule({ find: /^\$\$\s$/, type: this.type })];
  },
});

// GitHub footnotes: `[^1]` and `[^1]: text`. Without them Marked reads a note as a link definition.
const FootnoteReference = Node.create({
  name: "footnoteReference",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes: () => ({ label: dataAttribute("label") }),
  parseHTML: () => [{ tag: "sup[data-type=footnoteReference]" }],
  renderHTML: ({ node, HTMLAttributes }) => [
    "sup",
    { ...HTMLAttributes, "data-type": "footnoteReference" },
    String(node.attrs["label"]),
  ],
  markdownTokenizer: {
    name: "footnoteReference",
    level: "inline",
    start: (src) => src.indexOf("[^"),
    tokenize: (src) => {
      const match = /^\[\^([^\]\s]+)\](?!:)/.exec(src);
      return match ? { type: "footnoteReference", raw: match[0], label: match[1] } : undefined;
    },
  },
  parseMarkdown: (token, h) => h.createNode("footnoteReference", { label: token["label"] }),
  renderMarkdown: (node) => `[^${node.attrs?.["label"]}]`,
});

// GFM note bodies: lines right after continue lazily until a new block starts; after a blank
// line, only text indented four columns continues the note.
const OPENS_BLOCK =
  /^ {0,3}(?:\[\^[^\]]+\]:|#{1,6}\s|>|```|~~~|[-*+]\s|\d{1,9}[.)]\s|(?:[-*_][ \t]*){3,}$)/;

function noteContinuation(src: string): string {
  const lines = src.split(/(?<=\n)/);
  let end = 0;
  let pending = 0;
  for (const line of lines) {
    if (!line.trim()) {
      pending += line.length;
      continue;
    }
    const indented = /^(?: {4}| {0,3}\t)/.test(line);
    if (pending ? !indented : !indented && OPENS_BLOCK.test(line)) {
      break;
    }
    end += pending + line.length;
    pending = 0;
  }
  return src.slice(0, end);
}

const FootnoteDefinition = Node.create({
  name: "footnoteDefinition",
  group: "block",
  content: "block+",
  defining: true,
  addAttributes: () => ({ label: dataAttribute("label") }),
  parseHTML: () => [
    {
      tag: "div[data-type=footnoteDefinition]",
      contentElement: (dom) =>
        dom.querySelector<HTMLElement>(":scope > .t3-markdown-editor__footnote-body") ?? dom,
    },
  ],
  renderHTML: ({ node, HTMLAttributes }) => [
    "div",
    { ...HTMLAttributes, "data-type": "footnoteDefinition" },
    [
      "span",
      { class: "t3-markdown-editor__footnote-label", contenteditable: "false" },
      String(node.attrs["label"]),
    ],
    ["div", { class: "t3-markdown-editor__footnote-body" }, 0],
  ],
  markdownTokenizer: {
    name: "footnoteDefinition",
    level: "block",
    start: (src) => src.search(/^ {0,3}\[\^/m),
    tokenize: (src, _tokens, lexer) => {
      const head = /^ {0,3}\[\^([^\]\s]+)\]:[ \t]?(.*)(?:\n|$)/.exec(src);
      if (!head) return undefined;
      const rest = noteContinuation(src.slice(head[0].length));
      const body = [head[2], rest.replace(/^(?: {1,4}|\t)/gm, "")].join("\n");
      return {
        type: "footnoteDefinition",
        raw: head[0] + rest,
        label: head[1],
        tokens: lexer.blockTokens(body),
      };
    },
  },
  parseMarkdown: (token, h) => {
    const content = h.parseChildren(token.tokens ?? []);
    return h.createNode(
      "footnoteDefinition",
      { label: token["label"] },
      content.length ? content : [{ type: "paragraph" }],
    );
  },
  renderMarkdown: (node, h) =>
    `[^${node.attrs?.["label"]}]: ${renderBlocks(node, h).replaceAll("\n", "\n    ").replaceAll("\n    \n", "\n\n")}`,
});

const ALERTS: Readonly<Record<string, readonly [string, IconNode]>> = {
  note: ["Note", Info],
  tip: ["Tip", Lightbulb],
  important: ["Important", MessageSquareWarning],
  warning: ["Warning", TriangleAlert],
  caution: ["Caution", OctagonAlert],
};

const quoted = (body: string) =>
  body
    .split("\n")
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n");

// `> [!NOTE]` quotes; the marker line is chrome, the rest stays editable Markdown.
const Alert = Node.create({
  name: "alert",
  group: "block",
  content: "block+",
  defining: true,
  addAttributes: () => ({ kind: { default: "note" } }),
  parseHTML: () => [
    {
      tag: "blockquote[data-alert]",
      getAttrs: (dom) => ({ kind: dom.dataset["alert"] }),
      contentElement: (dom) =>
        dom.querySelector<HTMLElement>(":scope > .t3-markdown-editor__alert-body") ?? dom,
    },
  ],
  renderHTML: ({ node }) => {
    const kind = String(node.attrs["kind"]);
    const [label, icon] = ALERTS[kind] ?? ALERTS["note"]!;
    return [
      "blockquote",
      { "data-alert": kind },
      [
        "div",
        { class: "t3-markdown-editor__alert-title", contenteditable: "false" },
        createElement(icon, { "aria-hidden": "true" }),
        label,
      ],
      ["div", { class: "t3-markdown-editor__alert-body" }, 0],
    ];
  },
  markdownTokenizer: {
    name: "alert",
    level: "block",
    start: (src) => src.search(/^ {0,3}> ?\[!/m),
    tokenize: (src, _tokens, lexer) => {
      const marker = /^ {0,3}> ?\[!(note|tip|important|warning|caution)\][ \t]*(?:\n|$)/i.exec(src);
      if (!marker) return undefined;
      const rest = /^(?: {0,3}>.*(?:\n|$))*/.exec(src.slice(marker[0].length))![0];
      const body = rest.replace(/^ {0,3}> ?/gm, "");
      return {
        type: "alert",
        raw: marker[0] + rest,
        kind: marker[1]!.toLowerCase(),
        tokens: lexer.blockTokens(body),
      };
    },
  },
  parseMarkdown: (token, h) => {
    const content = h.parseChildren(token.tokens ?? []);
    return h.createNode(
      "alert",
      { kind: token["kind"] },
      content.length ? content : [{ type: "paragraph" }],
    );
  },
  renderMarkdown: (node, h) =>
    `> [!${String(node.attrs?.["kind"]).toUpperCase()}]\n${quoted(renderBlocks(node, h))}`,
  addInputRules() {
    return [
      // `[!TIP] ` typed at the start of a quote turns the quote into that alert.
      new InputRule({
        find: /^\[!(note|tip|important|warning|caution)\]\s$/i,
        handler: ({ state, range, match }) => {
          const $from = state.doc.resolve(range.from);
          const depth = $from.depth - 1;
          if (depth < 1 || $from.node(depth).type.name !== "blockquote" || $from.index(depth) !== 0)
            return null;
          state.tr
            .delete(range.from, range.to)
            .setNodeMarkup($from.before(depth), this.type, { kind: match[1]!.toLowerCase() });
        },
      }),
    ];
  },
  addKeyboardShortcuts() {
    return {
      // Backspace at the start of an alert leaves a plain quote, the way back from the rule above.
      Backspace: ({ editor }) => {
        const { $from, empty } = editor.state.selection;
        const depth = $from.depth - 1;
        if (!empty || $from.parentOffset !== 0 || depth < 1) return false;
        if ($from.node(depth).type !== this.type || $from.index(depth) !== 0) return false;
        const blockquote = editor.schema.nodes["blockquote"]!;
        editor.view.dispatch(editor.state.tr.setNodeMarkup($from.before(depth), blockquote));
        return true;
      },
    };
  },
});

const renderBlocks = (node: JSONContent, h: MarkdownRendererHelpers) =>
  (node.content ?? []).map((child) => h.renderChildren([child])).join("\n\n");

const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr",
]);
const OPTIONAL_END_TAGS = new Set([
  "p",
  "li",
  "dt",
  "dd",
  "option",
  "optgroup",
  "tr",
  "td",
  "th",
  "thead",
  "tbody",
  "tfoot",
  "colgroup",
  "caption",
  "rt",
  "rp",
]);
// The tree builder, not the tokenizer, switches into raw-text states, so the scanner must too.
const RAW_TEXT_MODES: ReadonlyMap<string, Tokenizer["state"]> = new Map([
  ["iframe", TokenizerMode.RAWTEXT],
  ["noembed", TokenizerMode.RAWTEXT],
  ["noframes", TokenizerMode.RAWTEXT],
  ["noscript", TokenizerMode.RAWTEXT],
  ["plaintext", TokenizerMode.PLAINTEXT],
  ["script", TokenizerMode.SCRIPT_DATA],
  ["style", TokenizerMode.RAWTEXT],
  ["textarea", TokenizerMode.RCDATA],
  ["title", TokenizerMode.RCDATA],
  ["xmp", TokenizerMode.RAWTEXT],
]);
const EOF_ERRORS = new Set(["eof-in-tag", "eof-in-comment", "eof-in-doctype", "eof-in-cdata"]);

/** The elements an HTML fragment leaves open, or null when it closes one it never opened. */
function unclosedTags(value: string): string[] | null {
  const open: string[] = [];
  let valid = true;
  const ignore = () => {};
  const tokenizer: Tokenizer = new Tokenizer(
    {},
    {
      onStartTag({ tagName, selfClosing }) {
        const mode = RAW_TEXT_MODES.get(tagName);
        if (mode !== undefined) tokenizer.state = mode;
        if (!selfClosing && !VOID_TAGS.has(tagName)) open.push(tagName);
      },
      onEndTag({ tagName }) {
        while (open.length > 0 && open.at(-1) !== tagName && OPTIONAL_END_TAGS.has(open.at(-1)!)) {
          open.pop();
        }
        if (open.pop() !== tagName) valid = false;
      },
      onParseError({ code }) {
        if (EOF_ERRORS.has(code)) valid = false;
      },
      onComment: ignore,
      onDoctype: ignore,
      onEof: ignore,
      onCharacter: ignore,
      onNullCharacter: ignore,
      onWhitespaceCharacter: ignore,
    },
  );
  tokenizer.write(value, true);
  return valid ? open.filter((tag) => !OPTIONAL_END_TAGS.has(tag)) : null;
}

const isBalancedHtml = (value: string) => unclosedTags(value)?.length === 0;

/** Where the element `tag` opened at the start of `src` closes: the end of its close tag. */
function closingEnd(src: string, tag: string, from: number, lineOnly: boolean): number {
  const pattern = new RegExp(
    lineOnly ? `^ {0,3}<(/?)${tag}(?=[\\s/>])[^\\n]*$` : `<(/?)${tag}(?=[\\s/>])[^>]*>`,
    lineOnly ? "gim" : "gi",
  );
  pattern.lastIndex = from;
  let depth = 1;
  for (let match = pattern.exec(src); match; match = pattern.exec(src)) {
    depth += match[1] ? -1 : 1;
    if (depth === 0) return match.index + match[0].length;
  }
  return -1;
}

const INLINE_TAG = /^<(\/?)([a-zA-Z][\w-]*)(?:\s[^<>]*)?\/?>|^<!--[\s\S]*?-->/;

// Inline HTML: a balanced element such as `<kbd>K</kbd>` is one island; a lone tag stays source.
// Clipboard HTML carries each attribute, so a copied island or container pastes back whole.
const dataAttribute = (name: string) => ({
  default: "",
  parseHTML: (element: HTMLElement) => element.dataset[name] ?? "",
  renderHTML: (attributes: Record<string, unknown>) => ({
    [`data-${name}`]: String(attributes[name] ?? ""),
  }),
});

const HtmlInline = Node.create({
  name: "htmlInline",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes: () => ({ value: dataAttribute("value") }),
  parseHTML: () => [{ tag: "span[data-type=htmlInline]" }],
  renderHTML: ({ node, HTMLAttributes }) => [
    "span",
    { ...HTMLAttributes, "data-type": "htmlInline" },
    String(node.attrs["value"]),
  ],
  markdownTokenizer: {
    name: "htmlInline",
    level: "inline",
    start: (src) => src.indexOf("<"),
    tokenize: (src) => {
      const tag = INLINE_TAG.exec(src);
      if (!tag) return undefined;
      let raw = tag[0];
      const name = tag[2]?.toLowerCase();
      if (name && !tag[1] && !raw.endsWith("/>") && !VOID_TAGS.has(name)) {
        const end = closingEnd(src, name, raw.length, false);
        const element = end < 0 ? "" : src.slice(0, end);
        if (element && !element.includes("\n") && isBalancedHtml(element)) raw = element;
      }
      return { type: "htmlInline", raw, text: raw };
    },
  },
  parseMarkdown: (token, h) => h.createNode("htmlInline", { value: token.raw }),
  renderMarkdown: (node) => String(node.attrs?.["value"] ?? ""),
});

// Block HTML with no Markdown inside: one island, kept byte for byte.
const HtmlBlock = Node.create({
  name: "htmlBlock",
  group: "block",
  atom: true,
  markdownTokenName: "html",
  addAttributes: () => ({ value: dataAttribute("value") }),
  parseHTML: () => [{ tag: "div[data-type=htmlBlock]" }],
  renderHTML: ({ node, HTMLAttributes }) => [
    "div",
    { ...HTMLAttributes, "data-type": "htmlBlock" },
    String(node.attrs["value"]),
  ],
  parseMarkdown: (token, h) =>
    token.block ? h.createNode("htmlBlock", { value: (token.raw ?? "").trimEnd() }) : [],
  renderMarkdown: (node) => String(node.attrs?.["value"] ?? ""),
});

// An element whose blank lines hold Markdown, such as `<details>`: its tags are chrome around
// editable blocks.
const HtmlContainer = Node.create({
  name: "htmlContainer",
  group: "block",
  content: "block+",
  defining: true,
  addAttributes: () => ({ open: dataAttribute("open"), close: dataAttribute("close") }),
  parseHTML: () => [{ tag: "div[data-type=htmlContainer]" }],
  renderHTML: ({ HTMLAttributes }) => [
    "div",
    { ...HTMLAttributes, "data-type": "htmlContainer" },
    0,
  ],
  markdownTokenizer: {
    name: "htmlContainer",
    level: "block",
    start: () => -1,
    tokenize: (src, _tokens, lexer) => {
      if (!/^ {0,3}<[a-zA-Z]/.test(src)) return undefined;
      const blank = /\n[ \t]*\n/.exec(src);
      if (!blank) return undefined;
      const open = src.slice(0, blank.index);
      const tags = unclosedTags(open);
      if (tags?.length !== 1) return undefined;
      const end = closingEnd(src, tags[0]!, blank.index, true);
      if (end < 0) return undefined;
      const element = src.slice(0, end);
      const close = /\n[ \t]*\n([^\n]*)$/.exec(element);
      if (!close) return undefined;
      const inner = element.slice(open.length, close.index);
      if (!inner.trim()) return undefined;
      const raw = src.slice(0, end + (src[end] === "\n" ? 1 : 0));
      return {
        type: "htmlContainer",
        raw,
        open,
        close: close[1]!,
        tokens: lexer.blockTokens(inner.replace(/^\n+/, "")),
      };
    },
  },
  parseMarkdown: (token, h) => {
    const content = h.parseChildren(token.tokens ?? []);
    return h.createNode(
      "htmlContainer",
      { open: token["open"], close: token["close"] },
      content.length ? content : [{ type: "paragraph" }],
    );
  },
  renderMarkdown: (node, h) =>
    `${node.attrs?.["open"]}\n\n${renderBlocks(node, h)}\n\n${node.attrs?.["close"]}`,
});

const HTML_SCOPE_CLASS_NAME = "t3-markdown-editor__html-content";
// Top-layer attributes would let an island escape `contain: paint` and cover the app.
const TOP_LAYER_ATTRIBUTES = [
  "popover",
  "popovertarget",
  "popovertargetaction",
  "command",
  "commandfor",
  "interestfor",
];
// `contain: paint` needs a block box, so inline islands drop every hook styles could position.
const INLINE_FORBIDDEN_ATTRIBUTES = [...TOP_LAYER_ATTRIBUTES, "class", "id", "style"];

function renderedHtml(
  value: string,
  inline: boolean,
  options: RichSyntaxPresentation,
): DocumentFragment | null {
  if (!isBalancedHtml(value)) return null;
  const fragment = DOMPurify.sanitize(value, {
    RETURN_DOM_FRAGMENT: true,
    FORCE_BODY: true,
    FORBID_ATTR: inline ? INLINE_FORBIDDEN_ATTRIBUTES : TOP_LAYER_ATTRIBUTES,
    FORBID_TAGS: inline ? ["style"] : [],
  });
  if (!fragment.hasChildNodes()) return null;
  fragment.querySelectorAll("style").forEach((style) => {
    style.textContent = scopeMarkdownCss(style.textContent ?? "", `.${HTML_SCOPE_CLASS_NAME}`);
  });
  const { cwd, relativePath, imageUrl } = options();
  fragment.querySelectorAll("img").forEach((image) => {
    resolveWorkspaceImage(image, documentDirectory(cwd, relativePath), imageUrl);
  });
  return fragment;
}

/** Anchors and forms in non-editable HTML would navigate the app window. */
function blockNavigation(dom: HTMLElement, editable?: HTMLElement) {
  dom.addEventListener("click", (event) => {
    const anchor = event.target instanceof Element ? event.target.closest("a") : null;
    if (anchor && !editable?.contains(anchor)) event.preventDefault();
  });
  dom.addEventListener("submit", (event) => event.preventDefault());
}

/**
 * Balanced raw HTML renders as a sanitized island; a lone tag stays source text. Every island's
 * content is an `@scope` root for every island's styles, so a `<style>` block reaches markup in
 * later blocks. The outer element is outside every scope, so its `contain: paint` keeps
 * fixed-position content from covering the app.
 */
function htmlView(options: RichSyntaxPresentation, inline: boolean): NodeViewRenderer {
  return ({ node }) => {
    const value = String(node.attrs["value"] ?? "");
    const fragment = renderedHtml(value, inline, options);
    const dom = document.createElement(inline ? "span" : "div");
    dom.dataset["type"] = node.type.name;
    if (fragment && inline) {
      dom.className = "t3-markdown-editor__html--inline";
      dom.append(fragment);
    } else if (fragment) {
      const content = document.createElement("div");
      content.className = HTML_SCOPE_CLASS_NAME;
      content.append(fragment);
      dom.className = "t3-markdown-editor__html";
      dom.style.contain = "paint";
      dom.append(content);
    }
    if (fragment) blockNavigation(dom);
    else dom.textContent = value;
    return {
      dom,
      update: (next) => next.type === node.type && next.attrs["value"] === value,
      ignoreMutation: () => true,
    };
  };
}

/** Renders a container's tags around its editable Markdown, e.g. a `<details>` summary. */
function htmlContainerView(options: RichSyntaxPresentation): NodeViewRenderer {
  return ({ node }) => {
    const dom = document.createElement("div");
    dom.className = "t3-markdown-editor__html";
    dom.style.contain = "paint";
    const contentDOM = document.createElement("div");
    const open = String(node.attrs["open"]);
    const close = String(node.attrs["close"]);
    const fragment = renderedHtml(open + close, false, options);
    const element = fragment?.childElementCount === 1 ? fragment.firstElementChild : null;
    if (fragment && element) {
      for (const child of Array.from(element.childNodes)) {
        const chrome = child instanceof HTMLElement ? child : document.createElement("span");
        if (chrome !== child) {
          child.replaceWith(chrome);
          chrome.append(child);
        }
        chrome.contentEditable = "false";
      }
      element.append(contentDOM);
      const content = document.createElement("div");
      content.className = HTML_SCOPE_CLASS_NAME;
      content.append(fragment);
      dom.append(content);
      blockNavigation(dom, contentDOM);
    } else {
      const source = (value: string) =>
        Object.assign(document.createElement("div"), {
          textContent: value,
          contentEditable: "false",
        });
      dom.append(source(open), contentDOM, source(close));
    }
    return {
      dom,
      contentDOM,
      update: (next) =>
        next.type === node.type && next.attrs["open"] === open && next.attrs["close"] === close,
      // Toggling a `<details>` changes its attributes, outside the editable content.
      ignoreMutation: (mutation) =>
        mutation.type !== "selection" && !contentDOM.contains(mutation.target),
    };
  };
}

let typesetModule: Promise<typeof import("./mathTypeset.fork")> | null = null;

/** The formula drawn by KaTeX; its source shows while the caret is inside (see `mathEditing`). */
function mathView(display: boolean): NodeViewRenderer {
  return ({ node: initialNode, view, getPos }) => {
    let node: ProseNode = initialNode;
    let tex: string | null = null;
    const dom = document.createElement(display ? "div" : "span");
    dom.className = `t3-markdown-editor__math t3-markdown-editor__math--${display ? "block" : "inline"}`;
    const source = document.createElement(display ? "pre" : "code");
    source.className = "t3-markdown-editor__math-source";
    const rendered = document.createElement(display ? "div" : "span");
    rendered.className = "t3-markdown-editor__math-rendered";
    rendered.contentEditable = "false";
    dom.append(source, rendered);

    const render = () => {
      const next = node.textContent.trim();
      if (next === tex) return;
      tex = next;
      typesetModule ??= import("./mathTypeset.fork");
      void typesetModule.then(({ typeset }) => {
        if (tex !== next) return;
        const html = next ? typeset(next, display) : "";
        // KaTeX escapes the TeX it renders, and `trust: false` keeps it from emitting links.
        if (html) rendered.innerHTML = html;
        else rendered.textContent = next || "Empty equation";
        rendered.classList.toggle("is-invalid", !html);
      });
    };
    render();

    rendered.addEventListener("mousedown", (event) => {
      event.preventDefault();
      const position = getPos();
      if (typeof position !== "number") return;
      const end = position + 1 + node.content.size;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, end)));
      view.focus();
    });

    return {
      dom,
      contentDOM: source,
      update(next) {
        if (next.type !== node.type) return false;
        node = next;
        render();
        return true;
      },
      stopEvent: (event) => event.target instanceof Element && rendered.contains(event.target),
      ignoreMutation: (mutation) => rendered.contains(mutation.target),
    };
  };
}

// Shows a formula's source while the selection is inside it, and the render otherwise.
const mathEditing = new Plugin({
  props: {
    decorations(state) {
      const { selection } = state;
      const selected = selection instanceof NodeSelection ? selection.node : null;
      const node = selected ?? selection.$from.parent;
      if (node.type.name !== "inlineMath" && node.type.name !== "blockMath") return null;
      const position = selected ? selection.from : selection.$from.before();
      return DecorationSet.create(state.doc, [
        Decoration.node(position, position + node.nodeSize, { class: "is-editing" }),
      ]);
    },
  },
});

/** GitHub syntax the chat box has no node for: math, alerts, footnotes, raw HTML, highlights, emoji. */
export function richSyntaxExtensions(options?: RichSyntaxPresentation): AnyExtension[] {
  if (!options) {
    return [
      Highlight,
      Emoji,
      InlineMath,
      BlockMath,
      Alert,
      FootnoteReference,
      FootnoteDefinition,
      HtmlInline,
      HtmlBlock,
      HtmlContainer,
    ];
  }
  return [
    Highlight,
    Emoji,
    InlineMath.extend({
      addNodeView: () => mathView(false),
      addProseMirrorPlugins: () => [mathEditing],
    }),
    BlockMath.extend({ addNodeView: () => mathView(true) }),
    Alert,
    FootnoteReference,
    FootnoteDefinition,
    HtmlInline.extend({ addNodeView: () => htmlView(options, true) }),
    HtmlBlock.extend({ addNodeView: () => htmlView(options, false) }),
    HtmlContainer.extend({ addNodeView: () => htmlContainerView(options) }),
  ];
}
