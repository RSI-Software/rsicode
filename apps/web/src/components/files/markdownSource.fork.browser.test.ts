import { defaultValueCtx, Editor, editorViewCtx, rootCtx } from "@milkdown/core";
import type { Transaction } from "@milkdown/prose/state";
import { describe, expect, it } from "vite-plus/test";

import { markdownEditorPresentation } from "./markdownEditorPresentation";
import { markdownPipeline } from "./markdownPipeline";
import { markdownSource } from "./markdownSource.fork";

// Each construct holds the one word its case edits. The edit must change only
// that word, so the rest of the file, every other construct, stays byte-identical.
const constructs = [
  ["frontmatter", "---\ntitle: Alpha doc\n---", "Alpha"],
  ["star bullets", "* alpha\n* bravo item", "bravo"],
  ["plus bullets", "+ charlie\n+ delta item", "delta"],
  ["paren ordered list", "1) echo\n2) foxtrot item", "foxtrot"],
  ["star rule", "***\n\nAfter rule", "After"],
  ["setext heading", "Golf heading\n============", "Golf"],
  ["setext heading's first letter", "mango heading\n-------------", "mango"],
  ["underscore and star emphasis", "Lima _hotel_ *india* __juliet__ **kilo**", "hotel"],
  [
    "reference links and definitions",
    "Oscar [mike][m] and [november].\n\n[m]: https://m.example\n[november]: https://n.example 'N'",
    "Oscar",
  ],
  ["footnotes", "Papa note[^1].\n\n[^1]: Quebec footnote.", "Quebec"],
  ["indented code", "    romeo code\n    more code", "romeo"],
  ["hard breaks", "Sierra line  \ntango line\\\nend", "tango"],
  ["tilde fence", "~~~\nyankee code\n~~~", "yankee"],
  ["closed ATX heading", "## Zulu ##", "Zulu"],
  ["autolinks", "Xray <https://x.example> and https://w.example", "Xray"],
  ["lazy quote", "> Uniform quote\nlazy line", "Uniform"],
  ["nested star list", "* outer\n  * victor inner", "victor"],
  ["unpadded table", "| Whiskey | b |\n|---|:-:|\n| 1 | 2 |", "Whiskey"],
  ["GitHub alert", "> [!NOTE]\n> Amber alert.", "Amber"],
  ["HTML block", "<details>\n<summary>More</summary>\n\nBeryl inside\n\n</details>", "Beryl"],
  ["inline math and highlight", "Coral $x^2$ ==marked== :rocket:", "Coral"],
  ["task list", "- [ ] Dune task\n- [x] done", "Dune"],
] as const;

interface EditOptions {
  readonly reload?: string;
  readonly change?: (tr: Transaction, from: number) => Transaction;
}

async function editWord(
  markdown: string,
  word: string,
  {
    reload,
    change = (tr, from) => tr.insertText(word.toUpperCase(), from, from + word.length),
  }: EditOptions = {},
): Promise<string> {
  const root = document.createElement("div");
  let saved = markdown;
  const source = markdownSource((next) => (saved = next));
  const editor = await markdownPipeline(
    Editor.make().config((ctx) => {
      ctx.set(rootCtx, root);
      ctx.set(defaultValueCtx, markdown);
    }),
  )
    .use(
      markdownEditorPresentation({
        cwd: { current: "/workspace" },
        sourcePath: { current: "README.md" },
        onOpenFile: { current: () => undefined },
        theme: { current: "dark" },
        imageUrl: { current: async () => null },
      }),
    )
    .use(source.plugins)
    .create();
  try {
    if (reload !== undefined) editor.action(source.load(reload));
    const view = editor.action((ctx) => ctx.get(editorViewCtx));
    let from = -1;
    view.state.doc.descendants((node, position) => {
      const index = node.isText ? (node.text ?? "").indexOf(word) : -1;
      if (from < 0 && index >= 0) from = position + index;
    });
    view.dispatch(change(view.state.tr, from));
    return saved;
  } finally {
    await editor.destroy();
  }
}

describe("rich Markdown source preservation", () => {
  const lf = `${constructs.map(([, markdown]) => markdown).join("\n\n")}\n`;
  const cases = constructs.flatMap(([construct, , word]) =>
    (["\n", "\r\n"] as const).map((eol) => ({
      name: `${construct} (${eol === "\n" ? "LF" : "CRLF"})`,
      document: lf.replaceAll("\n", eol),
      word,
    })),
  );
  it.each(cases)("a one-word edit in $name changes only that word", async ({ document, word }) => {
    expect(await editWord(document, word)).toBe(document.replace(word, word.toUpperCase()));
  });
  it("an edit after a formatting-only reload keeps the reloaded formatting", async () => {
    const reloaded = "- alpha\n- bravo\n\nEcho line\n";
    expect(await editWord("* alpha\n* bravo\n\nEcho line\n", "line", { reload: reloaded })).toBe(
      reloaded.replace("line", "LINE"),
    );
  });
  it.each([
    ["above", "# Golf\nEcho line\n", "Golf\n\nEcho line\n"],
    ["below", "Echo line\n# Golf\n", "Echo line\n\nGolf\n"],
    ["above, past a spaces-only line", "# Golf\n  \t\nEcho line\n", "Golf\n  \t\nEcho line\n"],
    ["below, past a spaces-only line", "Echo line\n  \t\n# Golf\n", "Echo line\n  \t\nGolf\n"],
  ])("a heading turned paragraph %s a paragraph stays its own paragraph", async (_, doc, saved) => {
    const toParagraph = (tr: Transaction, from: number) =>
      tr.setBlockType(from, from, tr.doc.type.schema.nodes.paragraph!);
    expect(await editWord(doc, "Golf", { change: toParagraph })).toBe(saved);
  });
});
