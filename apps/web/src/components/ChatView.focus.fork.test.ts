import { describe, expect, it } from "vite-plus/test";
import { shouldAutoFocusComposerOnThreadChange } from "./ChatView.focus.fork";

function element(
  tagName: string,
  { editable = false, within }: { editable?: boolean; within?: string } = {},
) {
  const stub: Pick<
    HTMLElement,
    "tagName" | "shadowRoot" | "isContentEditable" | "getAttribute" | "closest"
  > = {
    tagName,
    shadowRoot: null,
    isContentEditable: editable,
    getAttribute: () => null,
    closest: (selector: string) =>
      within && selector.includes(within) ? (stub as HTMLElement) : null,
  };
  return stub as HTMLElement;
}

describe("shouldAutoFocusComposerOnThreadChange", () => {
  it("folds into upstream's window-focus predicate", () => {
    // The composer owns focus on thread change when nothing deliberate holds it.
    expect(shouldAutoFocusComposerOnThreadChange(null)).toBe(true);
    expect(shouldAutoFocusComposerOnThreadChange(element("BODY"))).toBe(true);
    expect(shouldAutoFocusComposerOnThreadChange(element("BUTTON"))).toBe(true);
  });

  it("yields to typing surfaces, drawer and panel terminals, and overlays", () => {
    expect(shouldAutoFocusComposerOnThreadChange(element("TEXTAREA"))).toBe(false);
    expect(shouldAutoFocusComposerOnThreadChange(element("DIV", { editable: true }))).toBe(false);
    expect(
      shouldAutoFocusComposerOnThreadChange(element("BUTTON", { within: "[data-terminal-owner]" })),
    ).toBe(false);
    expect(
      shouldAutoFocusComposerOnThreadChange(element("BUTTON", { within: '[role="dialog"]' })),
    ).toBe(false);
  });
});
