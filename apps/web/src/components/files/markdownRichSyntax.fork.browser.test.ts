import { Editor } from "@tiptap/core";
import { DOMParser, DOMSerializer } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { describe, expect, it } from "vite-plus/test";

import { markdownManager, markdownSchemaExtensions } from "./markdownEditorExtensions.fork";
import { markdownSource } from "./markdownSource.fork";

function open(markdown: string) {
  const source = markdownSource(markdownManager(), markdown);
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [...markdownSchemaExtensions(), source.extension],
    content: source.content,
  });
  return { editor, source, [Symbol.dispose]: () => editor.destroy() };
}

const type = (editor: Editor, text: string) => {
  for (const char of text) {
    const { from, to } = editor.state.selection;
    const handled = editor.view.someProp("handleTextInput", (handle) =>
      handle(editor.view, from, to, char, () => editor.state.tr.insertText(char, from, to)),
    );
    if (!handled) editor.view.dispatch(editor.state.tr.insertText(char, from, to));
  }
};

describe("rich Markdown GitHub syntax", () => {
  it("copies raw HTML islands and containers with their markup", () => {
    using doc = open(
      "<details>\n<summary>More</summary>\n\nInside\n\n</details>\n\n<div>x</div>\n",
    );
    const { schema, doc: content } = doc.editor.state;
    const dom = DOMSerializer.fromSchema(schema).serializeFragment(content.content);
    const holder = document.createElement("div");
    holder.append(dom);
    const pasted = DOMParser.fromSchema(schema).parse(holder);
    const container = pasted.firstChild!;
    expect(container.type.name).toBe("htmlContainer");
    expect(container.attrs).toEqual({
      open: "<details>\n<summary>More</summary>",
      close: "</details>",
    });
    expect(pasted.lastChild!.attrs["value"]).toBe("<div>x</div>");
  });

  it("turns a typed marker into an alert, and Backspace back into a quote", () => {
    using doc = open("> Plain\n\nText\n");
    doc.editor.view.dispatch(
      doc.editor.state.tr.setSelection(TextSelection.create(doc.editor.state.doc, 2)),
    );
    type(doc.editor, "[!TIP] ");
    expect(doc.source.markdown()).toBe("> [!TIP]\n> Plain\n\nText\n");
    doc.editor.commands.keyboardShortcut("Backspace");
    expect(doc.source.markdown()).toBe("> Plain\n\nText\n");
  });

  it("typing inline math keeps the character before it", () => {
    using doc = open("Distance\n");
    doc.editor.view.dispatch(
      doc.editor.state.tr.setSelection(TextSelection.atEnd(doc.editor.state.doc)),
    );
    type(doc.editor, " ($x$");
    expect(doc.source.markdown()).toBe("Distance ($x$\n");
  });
});
