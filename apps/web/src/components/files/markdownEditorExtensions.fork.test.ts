import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";

import { markdownManager } from "./markdownEditorExtensions.fork";
import { markdownSource } from "./markdownSource.fork";

const text = (node: JSONContent): string =>
  node.text ?? (node.content ?? []).map(text).join(node.type === "doc" ? "\n" : "");

describe("rich Markdown codec", () => {
  it("writes fences, ampersands, and angle brackets that read back the same", () => {
    const manager = markdownManager();
    for (const markdown of [
      "````md\n```js\nconst basalt = 1;\n```\n````",
      "~~~js `title`\nx\n~~~",
      "```\nconst a = '&amp; &lt;';\n```",
      "Code `&amp; &lt;` stays.",
      "Salt & pepper, a < b, and &lt;b&gt;",
    ]) {
      expect(manager.serialize(manager.parse(markdown))).toBe(markdown);
    }
  });

  it("ends a footnote where GitHub does", () => {
    const doc = markdownManager().parse(
      "[^1]: Yes, a note\nthat wraps.\n\n  \tMore of it.\n- not the note\n",
    );
    const [note, list] = doc.content ?? [];
    expect(note?.type).toBe("footnoteDefinition");
    expect(text(note!)).toBe("Yes, a note\nthat wraps.More of it.");
    expect(list?.type).toBe("bulletList");
  });

  it("resolves a reference link to a definition nested in a list", () => {
    const { content } = markdownSource(
      markdownManager(),
      "- item\n\n  [ref]: https://example.com/a\n\nSee [the docs][ref].\n",
    );
    const link = content.content
      ?.at(-1)
      ?.content?.flatMap((node) => node.marks ?? [])
      .find((mark) => mark.type === "link");
    expect(link?.attrs?.["href"]).toBe("https://example.com/a");
  });
});
