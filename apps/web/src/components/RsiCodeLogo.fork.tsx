import type { SVGProps } from "react";

import { APP_STAGE_LABEL } from "../branding";
import { cn } from "../lib/utils";

// Nightly's icon draws its prompt in amber; every other build draws it in green.
const PROMPT = APP_STAGE_LABEL === "Nightly" ? "#ffb955" : "#8fe0a8";
const CURSOR = APP_STAGE_LABEL === "Nightly" ? "#fff0d4" : "#e5ffea";

// The 16 px app icon's hand-drawn pixel art without its tile: [x, y, width, height, fill].
const GLYPH_RECTS = [
  [3, 2, 10, 9, "#525770"],
  [3, 2, 10, 1, "#7d8298"],
  [12, 2, 1, 9, "#2b2f3d"],
  [4, 3, 8, 7, "#020403"],
  [5, 4, 2, 1, PROMPT],
  [6, 5, 2, 1, PROMPT],
  [7, 6, 2, 1, CURSOR],
  [6, 7, 2, 1, PROMPT],
  [5, 8, 2, 1, PROMPT],
  [9, 8, 2, 1, PROMPT],
  [2, 11, 12, 1, "#646a82"],
  [2, 12, 12, 1, "#525770"],
  [2, 13, 12, 1, "#2b2f3d"],
] as const;

/** Fork: RSI Code's monitor glyph stands in for upstream's T3 wordmark. */
export function RsiCodeGlyphFork({
  className,
  "aria-label": _ariaLabel,
  ...props
}: SVGProps<SVGSVGElement>) {
  return (
    <svg
      {...props}
      aria-hidden
      // One art pixel per CSS pixel keeps the pixel art crisp.
      className={cn(className, "size-4")}
      viewBox="0 0 16 16"
      shapeRendering="crispEdges"
      xmlns="http://www.w3.org/2000/svg"
    >
      {GLYPH_RECTS.map(([x, y, width, height, fill]) => (
        <rect key={`${x}-${y}-${fill}`} x={x} y={y} width={width} height={height} fill={fill} />
      ))}
    </svg>
  );
}

/** Fork: overrides the accessible name of upstream's wordmark span; optional so the spread may follow it. */
export const RSI_CODE_NAME_FORK: { readonly "aria-label"?: string } = { "aria-label": "RSI Code" };

/** Fork: "RSI" before upstream's "Code" completes the RSI Code wordmark. */
export function RsiWordFork({ className }: { readonly className?: string }) {
  return <span className={className}>{"RSI"}</span>;
}

/** Fork: overrides upstream's home-link label; optional so it spreads after it. */
export const rsiCodeHomeLabelFork = (label: string): { "aria-label"?: string } => ({
  "aria-label": label,
});
