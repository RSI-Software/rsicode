import { Editor } from "@tiptap/core";
import { Slice } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { describe, expect, it } from "vite-plus/test";

import { markdownManager, markdownSchemaExtensions } from "./markdownEditorExtensions.fork";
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
  ["nested task list", "* [x] parent\n  * [ ] Opal child", "Opal"],
  ["indented fence", "  ```js\n  const quartz = 1;\n  ```", "quartz"],
  ["fenced code with a title", '```ts title="app.ts"\nconst jasper = 1;\n```', "jasper"],
] as const;

interface EditOptions {
  readonly reload?: string;
  readonly change?: (tr: Transaction, from: number) => Transaction;
}

function editWord(
  markdown: string,
  word: string,
  {
    reload,
    change = (tr, from) => tr.insertText(word.toUpperCase(), from, from + word.length),
  }: EditOptions = {},
): string {
  const source = markdownSource(markdownManager(), markdown);
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [...markdownSchemaExtensions(), source.extension],
    content: source.content,
  });
  try {
    if (reload !== undefined) source.load(reload, editor.view);
    const { view } = editor;
    let from = -1;
    view.state.doc.descendants((node, position) => {
      const index = node.isText ? (node.text ?? "").indexOf(word) : -1;
      if (from < 0 && index >= 0) from = position + index;
    });
    view.dispatch(change(view.state.tr, from));
    return source.markdown();
  } finally {
    editor.destroy();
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
  it.each(cases)("a one-word edit in $name changes only that word", ({ document, word }) => {
    expect(editWord(document, word)).toBe(document.replace(word, word.toUpperCase()));
  });
  it("a longer table cell changes only its row", () => {
    const table = "| Left | Right |\n| :--- | ----: |\n| Garnet | 2 |\n| Onyx | 3 |\n";
    expect(
      editWord(table, "Garnet", {
        change: (tr, from) => tr.insertText("Garnet stone", from, from + "Garnet".length),
      }),
    ).toBe(table.replace("Garnet", "Garnet stone"));
  });
  // The first row's place is found only by its left side; the second's only by its right.
  it.each([
    ["- apple\n\n- grape\n\n- lime\n", "grape", "grape".length, "grapes"],
    ["- *a*foo and _a_ bar bag\n\n- end\n", " bar", 0, "! bar"],
  ])("a letter typed in loose list %j keeps it loose", (list, word, offset, typed) => {
    const type = (tr: Transaction, from: number) =>
      tr.insert(from + offset, tr.doc.type.schema.text(typed.replace(word, "")));
    expect(editWord(list, word, { change: type })).toBe(list.replace(word, typed));
  });
  it("a two-row table edit keeps the table's padding", () => {
    const table =
      "| Head   | Other |\n| ------ | ----- |\n| a_a_   | x     |\n| _a_*a* | y     |\n";
    const paste = (tr: Transaction) => {
      const { schema } = tr.doc.type;
      const cells: Record<string, [number, number]> = {};
      tr.doc.descendants((node, at) => {
        if (node.type.name === "paragraph")
          cells[node.textContent] = [at + 1, at + node.nodeSize - 1];
      });
      return tr
        .replaceWith(...cells["aa"]!, schema.text("Za", [schema.marks.italic!.create()]))
        .replaceWith(...cells["a_a_"]!, schema.text("Z_a_"));
    };
    expect(editWord(table, "Head", { change: paste })).toBe(
      table.replace("a_a_", "Z_a_").replace("_a_*a*", "_Z_*a*"),
    );
  });
  it("a pipe typed into a table cell stays in that cell", () => {
    const table = "| Left | Right |\n| --- | --- |\n| Garnet | beta |\n";
    const saved = editWord(table, "Garnet", {
      change: (tr, from) => tr.insertText("a|b", from, from + "Garnet".length),
    });
    expect(saved).toBe(table.replace("Garnet", "a\\|b"));
    expect(editWord(saved, "beta")).toBe(saved.replace("beta", "BETA"));
    const slashed = editWord(table, "Garnet", {
      change: (tr, from) => tr.insertText("a\\|b", from, from + "Garnet".length),
    });
    expect(editWord(slashed, "beta")).toBe(slashed.replace("beta", "BETA"));
  });
  it("a second space inside a table cell saves", () => {
    const table = "| Left | Right |\n| --- | --- |\n| two words | `a b` |\n";
    const doubled = editWord(table, "two words", {
      change: (tr, from) => tr.insertText("two  words", from, from + "two words".length),
    });
    expect(doubled).toBe(table.replace("two words", "two  words"));
  });
  it("text left reading as another block is escaped to stay a paragraph", () => {
    const saved = editWord("a | b\n--x | ---\n", "x", {
      change: (tr, from) => tr.delete(from, from + 1),
    });
    expect(markdownManager().parse(saved).content?.[0]?.type).toBe("paragraph");
    expect(saved).toBe("a \\| b\n\\-- \\| ---\n");
  });
  it("a repeated word in a table row changes only that word", () => {
    const table = "| Left | Right |\n| --- | --- |\n| _alpha_ and *alpha* | beta |\n";
    expect(editWord(table, "alpha")).toBe(table.replace("alpha", "ALPHA"));
  });
  it("an edit keeps the file's other line endings and a repeated word's markers", () => {
    const mixed = "First line\r\n\r\nBefore _alpha_ and *alpha* after.\n\nLast line\n";
    expect(editWord(mixed, "alpha")).toBe(mixed.replace("alpha", "ALPHA"));
  });
  it("a lone image stays in its paragraph, so a reload still reaches the heading", () => {
    const doc = "# Title\n\n![Logo](logo.png)\n";
    expect(editWord(doc, "Title", { reload: doc.replace("# ", "## ") })).toBe(
      "## TITLE\n\n![Logo](logo.png)\n",
    );
  });
  it("plain-text clipboard data is Markdown both ways", () => {
    const source = markdownSource(markdownManager(), "## Hello\n");
    const editor = new Editor({
      element: document.createElement("div"),
      extensions: [...markdownSchemaExtensions(), source.extension],
      content: source.content,
    });
    try {
      const { view } = editor;
      const pasted = view.someProp("clipboardTextParser", (parse) =>
        parse("**bold** and `code`", view.state.doc.resolve(1), true, view),
      )!;
      expect(source.markdown()).toBe("## Hello\n");
      const copy = (slice: Slice) =>
        view.someProp("clipboardTextSerializer", (write) => write(slice, view));
      expect(copy(new Slice(pasted.content, 0, 0))).toBe("**bold** and `code`");
      expect(copy(view.state.doc.slice(1, 6))).toBe("Hello");
      expect(copy(view.state.doc.slice(0, view.state.doc.content.size))).toBe("## Hello");
    } finally {
      editor.destroy();
    }
  });
  it("an edit after a formatting-only reload keeps the reloaded formatting", () => {
    const reloaded = "- alpha\n- bravo\n\nEcho line\n";
    expect(editWord("* alpha\n* bravo\n\nEcho line\n", "line", { reload: reloaded })).toBe(
      reloaded.replace("line", "LINE"),
    );
  });
  it.each([
    ["above", "# Golf\nEcho line\n", "Golf\n\nEcho line\n"],
    ["below", "Echo line\n# Golf\n", "Echo line\n\nGolf\n"],
    ["above, past a spaces-only line", "# Golf\n  \t\nEcho line\n", "Golf\n  \t\nEcho line\n"],
    ["below, past a spaces-only line", "Echo line\n  \t\n# Golf\n", "Echo line\n  \t\nGolf\n"],
  ])("a heading turned paragraph %s a paragraph stays its own paragraph", (_, doc, saved) => {
    const toParagraph = (tr: Transaction, from: number) =>
      tr.setBlockType(from, from, tr.doc.type.schema.nodes.paragraph!);
    expect(editWord(doc, "Golf", { change: toParagraph })).toBe(saved);
  });
});
