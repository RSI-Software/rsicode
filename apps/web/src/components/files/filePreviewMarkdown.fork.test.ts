import { expect, it } from "vite-plus/test";

import { markdownPieces } from "./markdownPieces";

it("renders emoji shortcodes and math in file previews with the math setting off", () => {
  const [piece] = markdownPieces("Launch :rocket: at $x^2$.", false);
  const tree = JSON.stringify(piece?.tree);
  expect(tree).toContain("🚀");
  expect(tree).toContain('"tagName":"svg"');
});
