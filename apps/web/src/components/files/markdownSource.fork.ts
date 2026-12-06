import { editorViewCtx, parserCtx, schemaCtx, serializerCtx } from "@milkdown/core";
import type { Ctx } from "@milkdown/ctx";
import type { Node } from "@milkdown/prose/model";
import { Plugin } from "@milkdown/prose/state";
import { $prose, $remark } from "@milkdown/utils";

// One top-level stretch of the file. `nodes` is empty for source the editor
// never shows (link definitions), so it survives every edit around it.
interface Block {
  readonly nodes: readonly Node[];
  readonly text: string;
  gap: string;
}

interface ParsedTree {
  readonly children: ReadonlyArray<{
    readonly position?: { start: { offset?: number }; end: { offset?: number } };
  }>;
}

const space = /^(\s*)([\s\S]*?)(\s*)$/;

// An edit rewrites only the top-level blocks it touched, keeping their untouched
// lines; the rest of the file stays byte-identical. A candidate that does not
// parse back to the edited nodes falls back to the serializer's form.
export function markdownSource(publish: (markdown: string) => void) {
  let parsed: { tree: ParsedTree; markdown: string } | undefined;
  let blocks: Block[] = [];
  let eol = "\n";
  let loading = false;

  // Registered after every other remark plugin, so it sees the tree the
  // ProseMirror doc is built from. Serializing never runs transformers.
  const capture = $remark("markdownSourceCapture", () => () => (tree, file) => {
    parsed = { tree: tree as unknown as ParsedTree, markdown: String(file.value) };
  });

  const serialize = (ctx: Ctx, nodes: readonly Node[]) =>
    ctx
      .get(serializerCtx)(ctx.get(schemaCtx).topNodeType.create(null, nodes))
      .replace(/\n$/, "")
      .replace(/\r?\n/g, eol);

  function anchor(ctx: Ctx, doc: Node) {
    const markdown = parsed?.markdown ?? serialize(ctx, doc.content.content);
    eol = markdown.includes("\r\n") ? "\r\n" : "\n";
    blocks = split(markdown, doc.content.content);
  }

  // One block per top-level node, when the last parse of `markdown` lines up with `nodes`.
  function split(markdown: string, nodes: readonly Node[]): Block[] {
    const children = parsed?.markdown === markdown ? parsed.tree.children : [];
    const ranges = children.map((child) => [
      child.position?.start.offset ?? Number.NaN,
      child.position?.end.offset ?? Number.NaN,
    ]);
    const aligned =
      children.length === nodes.length &&
      ranges.every(
        ([start = Number.NaN, end = Number.NaN], index) =>
          start <= end &&
          start >= (ranges[index - 1]?.[1] ?? 0) &&
          nodes[index]!.type.spec.parseMarkdown?.match(children[index] as never),
      );
    if (!aligned) {
      const [, body = "", gap = ""] = /^([\s\S]*?)(\s*)$/.exec(markdown) ?? [];
      return [{ nodes, text: body, gap: markdown ? gap : eol }];
    }
    const result: Block[] = [];
    // Whitespace between blocks is their gap; anything else is source-only.
    const between = (from: number, to: number, gap: (lead: string) => void) => {
      const [, lead = "", source = "", trail = ""] = space.exec(markdown.slice(from, to)) ?? [];
      gap(source ? lead : lead + trail);
      if (source) result.push({ nodes: [], text: source, gap: trail });
    };
    between(0, ranges[0]?.[0] ?? 0, (lead) => {
      if (lead) result.push({ nodes: [], text: lead, gap: "" });
    });
    ranges.forEach(([start = 0, end = 0], index) => {
      const block: Block = { nodes: [nodes[index]!], text: markdown.slice(start, end), gap: "" };
      result.push(block);
      between(end, ranges[index + 1]?.[0] ?? markdown.length, (lead) => (block.gap = lead));
    });
    return result;
  }

  const holds = (block: Block, nodes: readonly Node[], at: number) =>
    at >= 0 && block.nodes.every((node, offset) => nodes[at + offset] === node);

  function edit(ctx: Ctx, doc: Node) {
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
      const text = rewrite(ctx, touched, added);
      // Split a multi-node change (Enter, paste) so a later keystroke rewrites one node.
      if (added.length > 1) ctx.get(parserCtx)(text);
      const parts = added.length > 1 ? split(text, added) : [{ nodes: added, text, gap: "" }];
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
    const blank = (gap: string) => (gap.split(eol).length > 2 ? gap : eol + eol);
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
    return blocks.map((block) => block.text + block.gap).join("");
  }

  function rewrite(ctx: Ctx, touched: readonly Block[], added: readonly Node[]) {
    const normal = serialize(ctx, added);
    const removed = touched.filter((block) => block.nodes.length > 0);
    if (removed.length === 0) return normal;
    const original = removed.map((block, index) =>
      index < removed.length - 1 ? block.text + block.gap : block.text,
    );
    const candidate = keepSource(
      original.join(""),
      serialize(
        ctx,
        removed.flatMap((block) => block.nodes),
      ),
      normal,
    );
    if (candidate === normal) return normal;
    // Definitions live in source-only blocks; the candidate needs them to parse.
    const definitions = blocks.flatMap((block) => (block.nodes.length ? [] : [block.text]));
    const reparsed = ctx.get(parserCtx)([candidate, ...definitions].join(eol + eol));
    return reparsed && serialize(ctx, reparsed.content.content) === normal ? candidate : normal;
  }

  const track = $prose(
    (ctx) =>
      new Plugin({
        view: (view) => {
          anchor(ctx, view.state.doc);
          return {
            update(view, previousState) {
              if (loading) anchor(ctx, view.state.doc);
              else if (!view.state.doc.eq(previousState.doc)) publish(edit(ctx, view.state.doc));
            },
          };
        },
      }),
  );

  return {
    plugins: [capture, track].flat(),
    /** Shows new file contents without treating them as an edit. */
    load: (markdown: string) => (ctx: Ctx) => {
      const view = ctx.get(editorViewCtx);
      const { doc, tr } = view.state;
      const next = ctx.get(parserCtx)(markdown);
      // Replace only the changed range, so the cursor and earlier undo steps map
      // through it; out of history, so Ctrl+Z never reverts the disk change.
      const start = doc.content.findDiffStart(next.content);
      if (start !== null) {
        let { a: endA, b: endB } = doc.content.findDiffEnd(next.content)!;
        const overlap = Math.max(0, start - Math.min(endA, endB));
        endA += overlap;
        endB += overlap;
        tr.replace(start, endA, next.slice(start, endB));
      }
      loading = true;
      view.dispatch(tr.setMeta("addToHistory", false));
      loading = false;
    },
  };
}

// Replays the edit of the serialized block onto its source: the changed span,
// located by the shortest context around it that occurs once in the source.
// Right-only context finds a span after syntax the source writes another way.
function keepSource(source: string, normal: string, next: string): string {
  if (source === normal) return next;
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
  for (let context = 1; context <= normal.length; context++) {
    let found = false;
    for (const from of [Math.max(0, prefix - context), prefix]) {
      const probe = normal.slice(from, Math.min(normal.length, end + context));
      const at = source.indexOf(probe);
      if (at < 0) continue;
      found = true;
      if (source.indexOf(probe, at + 1) < 0) {
        const start = at + prefix - from;
        return (
          source.slice(0, start) +
          next.slice(prefix, next.length - suffix) +
          source.slice(start + end - prefix)
        );
      }
    }
    if (!found) return next;
  }
  return next;
}
