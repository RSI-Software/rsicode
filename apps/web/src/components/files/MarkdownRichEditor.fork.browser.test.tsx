import { StrictMode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { MarkdownRichEditor } from "./MarkdownRichEditor";

function editor(value: string, onChange: (markdown: string) => void) {
  return (
    <MarkdownRichEditor
      value={value}
      onChange={onChange}
      onSave={() => undefined}
      cwd="/workspace"
      relativePath="README.md"
      onOpenFile={() => undefined}
      theme="dark"
      wordWrap
      imageUrl={async () => null}
    />
  );
}

// RSI-Software/rsicode#1361: the rich editor kept its first document.
describe("rich Markdown editor disk changes", () => {
  it("shows new file contents without saving them back", async () => {
    const onChange = vi.fn();
    await using screen = await render(editor("# Before\n\n- one\n", onChange), {
      router: false,
    });
    const { container } = screen;
    await vi.waitFor(() => expect(container.querySelector(".ProseMirror")).not.toBeNull());
    await vi.waitFor(() => expect(container.textContent).toContain("Before"));

    await screen.rerender(editor("# After disk edit\n\n- one\n- two\n", onChange));
    await vi.waitFor(() => expect(container.querySelector(".ProseMirror")).not.toBeNull());

    await vi.waitFor(() => expect(container.textContent).toContain("After disk edit"));
    expect(container.textContent).toContain("two");
    expect(onChange).not.toHaveBeenCalled();
  });

  // RSI-1709: Ctrl+Z after an agent edit reverted the agent's text.
  it("keeps the cursor and leaves the disk change out of undo", async () => {
    const onChange = vi.fn();
    await using screen = await render(editor("# Title\n\nalpha\n", onChange), {
      router: false,
    });
    const { container } = screen;
    const prose = await vi.waitFor(() => {
      const element = container.querySelector<HTMLElement>(".ProseMirror");
      expect(element?.textContent).toContain("alpha");
      return element!;
    });
    const alpha = [...prose.querySelectorAll("p")].find((p) => p.textContent === "alpha")!;
    prose.focus();
    getSelection()!.collapse(alpha.firstChild, "alpha".length);
    await userEvent.keyboard("1");
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith("# Title\n\nalpha1\n"));

    // The agent edits above the cursor, so the cursor and the undo history must follow the text.
    await screen.rerender(editor("agent line\n\n# Title\n\nalpha1\n", onChange));
    await vi.waitFor(() => expect(prose.textContent).toContain("agent line"));
    await userEvent.keyboard("2");
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith("agent line\n\n# Title\n\nalpha12\n"),
    );

    await userEvent.keyboard("{Control>}z{/Control}");
    await userEvent.keyboard("{Control>}z{/Control}");
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith("agent line\n\n# Title\n\nalpha\n"),
    );
  });
});

// RSI-2178: StrictMode builds two editors, and the first edit rewrote every block after it.
it("an edit under StrictMode changes only its line", async () => {
  const file = "alpha\n\n[ref]: https://example.org\n\nSee [ref].\n";
  const onChange = vi.fn();
  await using screen = await render(<StrictMode>{editor(file, onChange)}</StrictMode>, {
    router: false,
  });
  const prose = await vi.waitFor(() => {
    const element = screen.container.querySelector<HTMLElement>(".ProseMirror");
    expect(element?.textContent).toContain("alpha");
    return element!;
  });
  const paragraph = [...prose.querySelectorAll("p")].find((p) => p.textContent === "alpha")!;
  prose.focus();
  getSelection()!.collapse(paragraph.firstChild, "alpha".length);
  await userEvent.keyboard("X");
  await vi.waitFor(() =>
    expect(onChange).toHaveBeenLastCalledWith(file.replace("alpha", "alphaX")),
  );
});

describe("rich Markdown editor raw HTML", () => {
  it("renders a styled HTML block as a scoped, sanitized island", async () => {
    const onChange = vi.fn();
    const html = [
      "<style>",
      "#poster .chip{color:rgb(1, 2, 3)}",
      "@property --t3-probe{syntax:'*';inherits:false;initial-value:7px}",
      "} body{color:rgb(4, 5, 6)} @scope{",
      "</style>",
      '<div id="poster"><span class="chip" onclick="alert(1)">Chip</span><b popover>Pop</b><script>alert(1)</script></div>',
    ].join("\n");
    const bar = '<div id="bar" style="height:6px;background:rgb(7, 8, 9)"></div>';
    const list = '<ul id="list" title="<b>"><li>One<li>Two</ul>';
    const form =
      '<form id="form" action="/elsewhere"><textarea id="note"><div></textarea><button id="go">Go</button></form>';
    const quoted = '<div id="quoted" title="<textarea>"><textarea></textarea></div>';
    const inherited = '<div id="inherited"><constructor>x</constructor></div>';
    await using screen = await render(
      editor(
        `# Doc\n\n${html}\n\n${bar}\n\n${list}\n\n${form}\n\n${quoted}\n\n${inherited}\n\nPress <kbd style="position:fixed">K</kbd>\n`,
        onChange,
      ),
      {
        router: false,
      },
    );
    const { container } = screen;
    const chip = await vi.waitFor(() => {
      const element = container.querySelector<HTMLElement>("#poster .chip");
      expect(element).not.toBeNull();
      return element!;
    });

    expect(getComputedStyle(chip).color).toBe("rgb(1, 2, 3)");
    expect(getComputedStyle(document.body).color).not.toBe("rgb(4, 5, 6)");
    expect(chip.hasAttribute("onclick")).toBe(false);
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("[popover]")).toBeNull();
    expect(getComputedStyle(document.body).getPropertyValue("--t3-probe")).toBe("");
    expect(container.querySelector("#bar")).not.toBeNull();
    expect(container.querySelectorAll("#list li")).toHaveLength(2);
    expect(container.querySelector<HTMLTextAreaElement>("#note")?.value).toBe("<div>");
    expect(container.querySelector("#quoted textarea")).not.toBeNull();
    expect(container.querySelector("#inherited")?.textContent).toBe("x");
    let submitPrevented = false;
    const onSubmit = (event: Event) => {
      submitPrevented = event.defaultPrevented;
      event.preventDefault();
    };
    document.addEventListener("submit", onSubmit, { once: true });
    container.querySelector<HTMLButtonElement>("#go")!.click();
    expect(submitPrevented).toBe(true);
    const key = container.querySelector(".t3-markdown-editor__html--inline > kbd");
    expect(key?.textContent).toBe("K");
    expect(key?.hasAttribute("style")).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("rich Markdown editor GitHub syntax", () => {
  it("renders alerts, math, emoji, highlights, chips, and HTML containers", async () => {
    const onChange = vi.fn();
    const onOpenFile = vi.fn();
    await using screen = await render(
      <MarkdownRichEditor
        value={[
          "> [!WARNING]",
          "> Read **this**.",
          "",
          "[README](../README.md) $x^2$ costs $5 and \\$6, ==marked== a == b :rocket: at 10:30:00",
          "",
          "$$",
          "\\frac{",
          "$$",
          "",
          "<details open>\n<summary>More</summary>\n\n**Inside**\n\n</details>",
          "",
          '<form action="/away">\n<a href="/away">Away</a>\n\nInside form\n\n</form>',
          "",
          "<kbd>Ctrl</kbd> <kbd>",
          "",
        ].join("\n")}
        onChange={onChange}
        onSave={() => undefined}
        cwd="/workspace"
        relativePath="docs/GUIDE.md"
        onOpenFile={onOpenFile}
        theme="dark"
        wordWrap
        imageUrl={async () => null}
      />,
      { router: false },
    );
    const { container } = screen;
    const alert = await vi.waitFor(() => {
      const element = container.querySelector('blockquote[data-alert="warning"]');
      expect(element).not.toBeNull();
      return element!;
    });
    expect(alert.querySelector('[contenteditable="false"]')?.textContent).toBe("Warning");
    expect(alert.querySelector("svg")).not.toBeNull();
    expect(alert.querySelector("strong")?.textContent).toBe("this");

    const paragraph = container.querySelector(".ProseMirror > p")!;
    expect(paragraph.querySelectorAll(".t3-markdown-editor__math--inline")).toHaveLength(1);
    expect(paragraph.textContent).toContain("costs $5 and $6");
    expect(paragraph.querySelector("mark")?.textContent).toBe("marked");
    expect(paragraph.textContent).toContain("a == b");
    expect(paragraph.querySelector('[data-emoji="rocket"]')?.textContent).toBe("🚀");
    expect(paragraph.textContent).toContain("10:30:00");

    const chip = paragraph.querySelector<HTMLAnchorElement>('a[data-file-path="README.md"]');
    chip?.click();
    expect(onOpenFile).toHaveBeenCalledWith("README.md");

    const details = container.querySelector(".t3-markdown-editor__html details[open]");
    expect(details?.querySelector('summary[contenteditable="false"]')?.textContent).toBe("More");
    expect(details?.querySelector("strong")?.textContent).toBe("Inside");

    const form = container.querySelector(".t3-markdown-editor__html form");
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    const submit = new SubmitEvent("submit", { bubbles: true, cancelable: true });
    form?.querySelector("a")?.dispatchEvent(click);
    form?.dispatchEvent(submit);
    expect([click.defaultPrevented, submit.defaultPrevented]).toEqual([true, true]);

    const inline = [...container.querySelectorAll('[data-type="htmlInline"]')];
    expect(
      inline.map((island) => island.querySelector("kbd")?.textContent ?? island.textContent),
    ).toEqual(["Ctrl", "<kbd>"]);

    // KaTeX is a lazy chunk; a loaded test runner can take seconds to fetch it.
    await vi.waitFor(
      () => {
        expect(container.querySelector(".t3-markdown-editor__math--inline .katex")).not.toBeNull();
        expect(
          container.querySelector(".t3-markdown-editor__math--block .is-invalid"),
        ).not.toBeNull();
      },
      { timeout: 10_000 },
    );
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("rich Markdown editor diagrams", () => {
  it("clicking a Mermaid diagram puts the caret at the end of its source", async () => {
    await using screen = await render(
      editor("```mermaid\nflowchart LR\n  A --> B\n```\n\nAfter\n", vi.fn()),
      { router: false },
    );
    const diagram = await vi.waitFor(() => {
      const element = screen.container.querySelector(".t3-markdown-editor__codeblock-diagram");
      expect(element).not.toBeNull();
      return element!;
    });
    diagram.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => {
      const selection = window.getSelection();
      const code = screen.container.querySelector(".chat-markdown-codeblock code");
      expect(code?.contains(selection?.anchorNode ?? null)).toBe(true);
      expect(selection?.anchorOffset).toBe(selection?.anchorNode?.textContent?.length);
    });
  });
});
