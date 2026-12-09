import { Editor } from "@tiptap/core";
import { DOMParser, DOMSerializer } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { describe, expect, it } from "vite-plus/test";

import { markdownEditorExtensions, markdownManager } from "./markdownEditorExtensions.fork";
import { markdownSource } from "./markdownSource.fork";

function open(markdown: string) {
  const source = markdownSource(markdownManager(), markdown);
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [...markdownEditorExtensions(), source.extension],
    content: source.content,
  });
  return { editor, source, [Symbol.dispose]: () => editor.destroy() };
}

function caretAfter(editor: Editor, text: string) {
  editor.state.doc.descendants((node, position) => {
    const index = node.isText ? (node.text ?? "").indexOf(text) : -1;
    if (index >= 0) {
      const at = position + index + text.length;
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at)),
      );
    }
  });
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
  it("keeps footnotes as a reference and an editable note", () => {
    using doc = open(
      "Ref[^1] here.\n\n[^1]: Yes, a note\nthat wraps.\n\n  \tMore of it.\n- not the note\n",
    );
    const types: string[] = [];
    doc.editor.state.doc.descendants((node) => void types.push(node.type.name));
    expect(types).toContain("footnoteReference");
    expect(types).toContain("footnoteDefinition");
    const note = doc.editor.state.doc.child(1);
    expect(note.type.name).toBe("footnoteDefinition");
    expect(note.textContent).toBe("Yes, a note\nthat wraps.More of it.");
    expect(doc.editor.state.doc.child(2).type.name).toBe("bulletList");
  });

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

  it("turns a typed marker into an alert, Backspace back into a quote, and $$ into math", () => {
    using doc = open("> Plain\n\nText\n");
    doc.editor.view.dispatch(
      doc.editor.state.tr.setSelection(TextSelection.create(doc.editor.state.doc, 2)),
    );
    type(doc.editor, "[!TIP] ");
    expect(doc.source.markdown()).toBe("> [!TIP]\n> Plain\n\nText\n");
    doc.editor.commands.keyboardShortcut("Backspace");
    expect(doc.source.markdown()).toBe("> Plain\n\nText\n");
    caretAfter(doc.editor, "Text");
    doc.editor.commands.enter();
    type(doc.editor, "$$ ");
    expect(doc.editor.state.selection.$from.parent.type.name).toBe("blockMath");
  });
});
