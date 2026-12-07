import type { SVGProps } from "react";
import { RsiCodeGlyphFork } from "./RsiCodeLogo.fork"; // fork-hook: distribution/rsi-code-glyph-import

export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return <RsiCodeGlyphFork {...props} />; // fork-hook: distribution/rsi-code-glyph
}
