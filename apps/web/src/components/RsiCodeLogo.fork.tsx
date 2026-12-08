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
      // One art pixel per CSS pixel keeps the pixel art crisp; in a baseline-aligned
      // wordmark row the 16 px glyph centres on the line instead of sitting on the baseline.
      className={cn(className, "size-4 [.items-baseline>&]:self-center")}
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

// RSI's wordmark, traced from RSI-Software/rsi-website public/brand/rsi-white.png.
const RSI_WORDMARK_PATH =
  "M12868 3354 c-5 -4 -8 -85 -8 -181 l0 -173 33 0 c17 0 62 -3 100 -7 l67 -6 0 170 0 170 -27 12 c-33 15 -155 26 -165 15z M12733 3326 c-137 -44 -270 -131 -386 -251 l-68 -70 258 -3 c142 -1 263 0 270 3 14 5 20 345 6 345 -5 -1 -40 -11 -80 -24z M10 3185 l0 -145 733 0 c404 0 1681 -3 2838 -6 l2104 -5 -55 51 c-110 103 -250 183 -396 225 l-86 25 -2569 0 -2569 0 0 -145z M6635 3267 c-142 -73 -196 -109 -278 -187 l-61 -58 2289 -6 c1260 -3 2463 -8 2675 -11 l385 -6 -105 106 c-96 98 -115 111 -222 166 l-118 59 -2222 0 -2223 -1 -120 -62z M10 1883 c0 -1248 -5 -1160 71 -1301 153 -287 499 -535 767 -550 74 -4 92 -2 92 9 0 8 0 542 0 1187 l0 1172 1937 0 c1859 0 1939 -1 1966 -18 69 -46 79 -122 23 -178 l-34 -34 -1710 0 -1709 0 -12 -57 c-65 -326 209 -730 579 -852 l65 -22 1553 1 1552 1 126 59 c160 76 242 131 340 228 375 373 444 955 162 1378 l-41 61 -556 7 c-306 3 -1193 8 -1971 11 -778 3 -1817 8 -2307 11 l-893 6 0 -1119z M6210 2913 c-216 -300 -267 -743 -124 -1093 103 -254 319 -464 567 -552 l80 -29 599 -2 599 -2 7 25 c3 14 6 61 6 105 -1 286 -235 580 -611 770 -103 52 -107 58 -74 130 23 51 89 111 138 124 26 8 727 11 2271 11 l2232 0 0 110 0 110 -64 128 c-43 86 -77 139 -101 160 l-36 32 -368 0 c-456 0 -3425 17 -4378 25 l-701 6 -42 -58z M12205 2887 c-13 -24 -35 -70 -47 -103 l-23 -59 -3 -1327 -2 -1328 27 -7 c43 -12 155 -6 230 12 118 29 332 141 384 201 15 17 18 141 28 1254 6 679 11 1272 11 1318 l0 82 -290 0 -289 0 -26 -43z M12856 1853 c-4 -593 -7 -1174 -9 -1291 -1 -116 1 -212 5 -212 33 0 165 214 192 310 20 72 18 -29 17 1193 l-1 1077 -99 0 -99 0 -6 -1077z M8804 2156 c-202 -63 -457 -283 -557 -481 -61 -121 -77 -187 -77 -317 l0 -118 1395 0 1395 0 0 -30 c0 -66 -54 -145 -124 -183 l-41 -22 -2364 -5 -2365 -5 -9 -30 c-15 -51 -11 -205 7 -275 69 -261 287 -481 582 -586 l95 -34 2227 0 c2213 0 2227 0 2280 20 822 313 976 1455 262 1940 -136 92 -221 124 -355 131 -232 14 -2306 9 -2351 -5z M2558 963 c-18 -52 -15 -186 6 -257 81 -274 335 -522 627 -610 l85 -26 1281 0 1280 0 11 68 c47 286 -234 684 -583 825 l-80 32 -1307 3 -1306 2 -14 -37z";

/** Fork: RSI's wordmark before upstream's "Code" completes the RSI Code wordmark, cap-high in the text colour. */
export function RsiWordFork({ className }: { readonly className?: string }) {
  return (
    <svg
      aria-hidden
      className={cn("h-[1cap] w-auto shrink-0", className)}
      fill="currentColor"
      viewBox="0 0 1307 338"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path d={RSI_WORDMARK_PATH} transform="translate(0 338) scale(0.1 -0.1)" />
    </svg>
  );
}

/** Fork: overrides upstream's home-link label; optional so it spreads after it. */
export const rsiCodeHomeLabelFork = (label: string): { "aria-label"?: string } => ({
  "aria-label": label,
});
