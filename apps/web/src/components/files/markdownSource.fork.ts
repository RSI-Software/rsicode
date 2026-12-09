import { Extension, type JSONContent } from "@tiptap/core";
import type { Links as MarkedLinks } from "marked";
import type { MarkdownManager } from "@tiptap/markdown";
import type { Node } from "@tiptap/pm/model";
import { Slice } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

// One top-level stretch of the file. `nodes` is empty for source the editor
// never shows (link definitions), so it survives every edit around it.
interface Block {
  readonly nodes: readonly Node[];
  readonly text: string;
  gap: string;
}

interface Parsed {
  readonly text: string;
  readonly gap: string;
  readonly content: readonly JSONContent[];
}

const space = /^([\s\S]*?)(\s*)$/;

type Links = MarkedLinks;

interface Stretches {
  readonly blocks: readonly Parsed[];
  /** Every reference definition in the file, nested ones too. */
  readonly links: Links;
}

// The manager's token converter (`parseTokens`, @tiptap/markdown MarkdownManager.ts:367) is
// private; calling it on tokens from one document-wide lex resolves every reference link and
// lexes the file once, where parsing each stretch alone would lex it once per stretch.
interface TokenConverter {
  parseTokens(tokens: readonly unknown[]): JSONContent[];
  activeParseLexer: unknown;
}

/** Nodes for already-lexed tokens; blank lines are spacing, not empty paragraphs. */
function toNodes(manager: MarkdownManager, lexer: unknown, tokens: readonly unknown[]) {
  const converter = manager as unknown as TokenConverter;
  const previous = converter.activeParseLexer;
  converter.activeParseLexer = lexer;
  try {
    return converter
      .parseTokens(tokens)
      .filter((node) => node.type !== "paragraph" || (node.content?.length ?? 0) > 0);
  } finally {
    converter.activeParseLexer = previous;
  }
}

/**
 * Lexes `markdown` with the file's reference map already known, so no definition is re-read.
 * The lexer reads `\r\n` as `\n`; `lf` is the text its token spans cover.
 */
function lex(manager: MarkdownManager, markdown: string, links: Links = {}) {
  const lexer = new manager.instance.Lexer(manager.instance.defaults);
  Object.assign(lexer.tokens.links, links);
  const lf = markdown.replaceAll("\r\n", "\n");
  return { lexer, lf, tokens: lexer.lex(lf) };
}

/**
 * Splits Markdown into its top-level stretches, each holding the nodes its own tokens make, so
 * nodes line up with their source. Every edit then rewrites only the stretches it touched; the
 * rest of the file stays byte-identical, line endings included.
 */
function parseMarkdownBlocks(manager: MarkdownManager, markdown: string): Stretches {
  // Slices come from `markdown`, not `lf`, so mixed line endings survive.
  const { lexer, lf, tokens } = lex(manager, markdown);
  const links = { ...tokens.links };
  const nodes = (list: readonly unknown[]) => toNodes(manager, lexer, list);
  if (tokens.map((token) => token.raw).join("") !== lf) {
    const [, text = "", gap = ""] = space.exec(markdown) ?? [];
    return { blocks: [{ text, gap, content: nodes(tokens) }], links };
  }
  let source = 0;
  const original = (raw: string) => {
    let end = source;
    for (let index = 0; index < raw.length; index++, end++) {
      if (raw[index] === "\n" && markdown[end] === "\r") end++;
    }
    const slice = markdown.slice(source, end);
    source = end;
    return slice;
  };
  const blocks: Parsed[] = [];
  let lead = "";
  for (const token of tokens) {
    const [, text = "", gap = ""] = space.exec(original(token.raw)) ?? [];
    if (!text) {
      if (blocks.length)
        blocks[blocks.length - 1] = { ...blocks.at(-1)!, gap: blocks.at(-1)!.gap + gap };
      else lead += gap;
      continue;
    }
    blocks.push({ text, gap, content: token.type === "def" ? [] : nodes([token]) });
  }
  if (lead) blocks.unshift({ text: "", gap: lead, content: [] });
  return { blocks, links };
}

// The tree of node types, without text or attributes.
const shape = (node: JSONContent): string =>
  `${node.type}(${(node.content ?? []).map(shape).join(",")})`;

// Text whose line starts, or whose pipes, would read back as another block: each opener escaped.
const escapeOpeners = (text: string) =>
  text
    .replace(/^([ \t]*)(?:(\d{1,9})([.)])|([!-/:-@[-`{-~]))/gm, (_, indent, digits, dot, mark) =>
      digits ? `${indent}${digits}\\${dot}` : `${indent}\\${mark}`,
    )
    .replace(/(?<!\\)\|/g, "\\|");

const markdownDocument = (blocks: readonly Parsed[]): JSONContent => ({
  type: "doc",
  content: blocks.flatMap((block) => block.content),
});

// An edit rewrites only the top-level blocks it touched, keeping their untouched
// lines. A candidate that does not parse back to the edited nodes falls back to
// the serializer's form.
export function markdownSource(manager: MarkdownManager, initial: string) {
  let { blocks: parsed, links } = parseMarkdownBlocks(manager, initial);
  let markdown = initial;
  let blocks: Block[] = [];
  let eol = "\n";

  const toEol = (text: string) => text.replaceAll("\n", eol);
  const serialize = (nodes: readonly Node[]) =>
    manager
      .serialize({ type: "doc", content: nodes.map((node) => node.toJSON() as JSONContent) })
      .replace(/^\n+|\n+$/g, "");

  // Hands the parsed stretches their nodes; any mismatch keeps the file as one stretch.
  function assign(stretches: readonly Parsed[], nodes: readonly Node[]): Block[] {
    let at = 0;
    const assigned = stretches.map((block) => {
      const own = nodes.slice(at, at + block.content.length);
      at += block.content.length;
      return { nodes: own, text: block.text, gap: block.gap };
    });
    const aligned =
      at === nodes.length &&
      assigned.every((block, index) =>
        block.nodes.every(
          (node, offset) => node.type.name === stretches[index]!.content[offset]!.type,
        ),
      );
    if (aligned) return assigned;
    const text = stretches.map((block) => block.text + block.gap).join("");
    const [, body = "", gap = ""] = space.exec(text) ?? [];
    return [{ nodes, text: body, gap: text ? gap : "\n" }];
  }

  // The document `blocks` hold nodes of. Every editor built with this extension
  // anchors on creation (StrictMode builds two), so an edit re-anchors to its own.
  let anchored: Node | undefined;
  const anchor = (doc: Node) => {
    eol = markdown.includes("\r\n") ? "\r\n" : "\n";
    blocks = assign(parsed, doc.content.content);
    anchored = doc;
  };

  const holds = (block: Block, nodes: readonly Node[], at: number) =>
    at >= 0 && block.nodes.every((node, offset) => nodes[at + offset] === node);

  function edit(doc: Node) {
    const nodes = doc.content.content;
    let start = 0;
    let cursor = 0;
    while (start < blocks.length && holds(blocks[start]!, nodes, cursor)) {
      cursor += blocks[start]!.nodes.length;
      start++;
    }
    let end = blocks.length;
    let tail = nodes.length;
    while (end > start) {
      const block = blocks[end - 1]!;
      if (tail - block.nodes.length < cursor || !holds(block, nodes, tail - block.nodes.length)) {
        break;
      }
      tail -= block.nodes.length;
      end--;
    }
    const touched = blocks.slice(start, end);
    const added = nodes.slice(cursor, tail);
    const replacement = touched.filter((block) => block.nodes.length === 0);
    if (added.length > 0) {
      const text = rewrite(touched, added);
      // Split a multi-node change (Enter, paste) so a later keystroke rewrites one node.
      const parts =
        added.length > 1
          ? assign(parseMarkdownBlocks(manager, text).blocks, added)
          : [{ nodes: added, text, gap: "" }];
      parts[parts.length - 1]!.gap = eol + eol;
      replacement.unshift(...parts);
    }
    const next = blocks.slice(0, start);
    // The last block's gap is the file's final newline; it moves with whichever block ends the file.
    let tailGap = touched.at(-1)?.gap;
    const previous = next.at(-1);
    if (end === blocks.length && previous && (touched.length === 0 || replacement.length === 0)) {
      tailGap ??= previous.gap;
      next[next.length - 1] = { ...previous, gap: replacement.length ? eol + eol : tailGap };
    }
    // A one-newline gap holds only while its blocks keep their types:
    // `# A\nB` turned into `A\nB` is one paragraph.
    const removed = touched.flatMap((block) => block.nodes);
    const retyped = (from?: Node, to?: Node) => !!from && !!to && from.type !== to.type;
    // Gaps are whitespace, so two line breaks hold a blank line, spaces and all.
    const blank = (gap: string) => (gap.split("\n").length > 2 ? gap : eol + eol);
    const before = next.at(-1);
    if (before && retyped(removed[0], added[0])) {
      next[next.length - 1] = { ...before, gap: blank(before.gap) };
    }
    if (tailGap !== undefined && end < blocks.length && retyped(removed.at(-1), added.at(-1))) {
      tailGap = blank(tailGap);
    }
    const last = replacement.at(-1);
    if (last && tailGap !== undefined)
      replacement[replacement.length - 1] = { ...last, gap: tailGap };
    blocks = [...next, ...replacement, ...blocks.slice(end)];
    anchored = doc;
    return blocks.map((block) => block.text + block.gap).join("");
  }

  function rewrite(touched: readonly Block[], added: readonly Node[]) {
    const normal = serialize(added);
    const expected = added.map((node) => shape(node.toJSON() as JSONContent)).join();
    // Any text saved must read back as the edited nodes: same tree, same Markdown.
    const fits = (text: string) => {
      const { lexer, tokens } = lex(manager, text, links);
      const nodes = toNodes(manager, lexer, tokens);
      const written = manager.serialize({ type: "doc", content: nodes }).replace(/^\n+|\n+$/g, "");
      return nodes.map(shape).join() === expected && written === normal;
    };
    const removed = touched.filter((block) => block.nodes.length > 0);
    const previous = removed.flatMap((block) => block.nodes);
    const table = [...previous, ...added].every((node) => node.type.name === "table");
    const candidates = removed.length
      ? (table ? keepTable : keepSource)(
          removed
            .map((block, index) =>
              index < removed.length - 1 ? block.text + block.gap : block.text,
            )
            .join(""),
          toEol(serialize(previous)),
          toEol(normal),
        )
      : [];
    const plain = added.every((node) => node.type.name === "paragraph");
    const fallbacks = plain ? [normal, escapeOpeners(normal)] : [normal];
    return [...candidates, ...fallbacks.map(toEol)].find(fits) ?? toEol(normal);
  }

  let loading = false;
  const extension = Extension.create({
    name: "markdownSource",
    addProseMirrorPlugins() {
      return [
        new Plugin({
          props: {
            // Plain-text clipboard data is Markdown both ways, except inside code.
            clipboardTextParser: (text, _context, _plain, view) => {
              const doc = view.state.schema.nodeFromJSON(manager.parse(text));
              return Slice.maxOpen(doc.content);
            },
            clipboardTextSerializer: (slice, view) => {
              // Unstyled text from inside one block copies as the text the user sees.
              let content = slice.content;
              let depth = 0;
              while (
                content.childCount === 1 &&
                !content.firstChild!.isTextblock &&
                depth < slice.openStart
              ) {
                content = content.firstChild!.content;
                depth++;
              }
              const block = content.childCount === 1 ? content.firstChild! : null;
              let plain = !!block?.isTextblock && depth < slice.openStart && depth < slice.openEnd;
              block?.forEach((node) => {
                if (!node.isText || node.marks.length > 0) plain = false;
              });
              if (plain) return block!.textContent;
              const first = slice.content.firstChild;
              const doc = view.state.schema.topNodeType.createAndFill(
                null,
                first?.isInline
                  ? view.state.schema.nodes["paragraph"]!.create(null, slice.content)
                  : slice.content,
              );
              return doc
                ? serialize(doc.content.content)
                : slice.content.textBetween(0, slice.content.size, "\n");
            },
          },
          view: (view) => {
            anchor(view.state.doc);
            return {
              update(view, previousState) {
                if (loading || view.state.doc.eq(previousState.doc)) return;
                if (previousState.doc !== anchored) {
                  ({ blocks: parsed, links } = parseMarkdownBlocks(manager, markdown));
                  anchor(previousState.doc);
                }
                markdown = edit(view.state.doc);
              },
            };
          },
        }),
      ];
    },
  });

  return {
    extension,
    /** The file as of the last edit or load. */
    markdown: () => markdown,
    /** The document the editor opens with. */
    content: markdownDocument(parsed),
    /** Shows new file contents without treating them as an edit. */
    load(file: string, view: EditorView) {
      markdown = file;
      ({ blocks: parsed, links } = parseMarkdownBlocks(manager, file));
      const { tr } = view.state;
      const next = tr.doc.type.schema.nodeFromJSON(markdownDocument(parsed));
      // Replace only the changed range, so the cursor and earlier undo steps map
      // through it; out of history, so Ctrl+Z never reverts the disk change.
      const start = tr.doc.content.findDiffStart(next.content);
      if (start !== null) {
        let { a: endA, b: endB } = tr.doc.content.findDiffEnd(next.content)!;
        const overlap = Math.max(0, start - Math.min(endA, endB));
        endA += overlap;
        endB += overlap;
        tr.replace(start, endA, next.slice(start, endB));
      }
      loading = true;
      try {
        view.dispatch(tr.setMeta("addToHistory", false));
      } finally {
        loading = false;
      }
      anchor(view.state.doc);
    },
  };
}

// The serializer pads every column to its widest cell, so one longer cell
// rewrites every row; compare rows without padding and keep untouched ones.
function keepTable(source: string, normal: string, next: string): string[] {
  // Only padding differs between writes: trim each cell, keep the spaces inside it.
  const squash = (row: string) =>
    row
      .trim()
      .split(/(?<!\\)\|/)
      .map((cell) => cell.trim().replace(/^(:?)-{3,}(:?)$/, "$1---$2"))
      .join(" | ")
      .trim();
  const [rows, before, after] = [source, normal, next].map((text) => text.split("\n"));
  if (rows!.length !== before!.length || before!.length !== after!.length) {
    return keepSource(source, normal, next);
  }
  const options = rows!.map((row, index) => {
    const [was, now] = [squash(before![index]!), squash(after![index]!)];
    if (was === now) return [row];
    const candidates = keepSource(row, was, now, false);
    return candidates.length ? candidates : [now];
  });
  // Each variant takes every changed row's k-th candidate; the caller verifies them.
  // An extra left-only candidate in one row would shift that pairing, so rows skip it.
  const variants = Math.max(...options.map((row) => row.length));
  return Array.from({ length: variants }, (_, k) =>
    options.map((row) => row[Math.min(k, row.length - 1)]).join("\n"),
  );
}

// Replays the edit of the serialized block onto its source: the changed span,
// located by the shortest context around it that occurs once in the source.
// One-sided context finds a span next to syntax the source writes another way.
// The caller verifies each candidate; a repeated span adds each place, nearest first.
function keepSource(source: string, normal: string, next: string, leftOnly = true): string[] {
  if (source === normal) return [next];
  let prefix = 0;
  while (prefix < normal.length && normal[prefix] === next[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < normal.length - prefix &&
    suffix < next.length - prefix &&
    normal[normal.length - 1 - suffix] === next[next.length - 1 - suffix]
  ) {
    suffix++;
  }
  const end = normal.length - suffix;
  const replay = (start: number) =>
    source.slice(0, start) +
    next.slice(prefix, next.length - suffix) +
    source.slice(start + end - prefix);
  // The shortest context, from these sides, that occurs once in the source.
  const unique = (sides: readonly (readonly [left: boolean, right: boolean])[]) => {
    for (let context = 0; context <= normal.length; context++) {
      let found = false;
      for (const [left, right] of sides) {
        const from = left ? Math.max(0, prefix - context) : prefix;
        const probe = normal.slice(from, right ? Math.min(normal.length, end + context) : end);
        const at = source.indexOf(probe);
        if (at < 0) continue;
        found = true;
        if (source.indexOf(probe, at + 1) < 0) return [replay(at + prefix - from)];
      }
      if (!found) return [];
    }
    return [];
  };
  // A unique context can still land on the wrong copy of a repeated span.
  const span = normal.slice(prefix, end);
  const places: number[] = [];
  for (let at = span ? source.indexOf(span) : -1; at >= 0; at = source.indexOf(span, at + 1)) {
    places.push(at);
  }
  const nearest = places
    .toSorted((a, b) => Math.abs(a - prefix) - Math.abs(b - prefix))
    .slice(0, 3)
    .map(replay);
  return [
    ...new Set([
      ...unique([
        [true, true],
        [false, true],
      ]),
      ...nearest,
      ...(leftOnly ? unique([[true, false]]) : []),
    ]),
  ];
}
