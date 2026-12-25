import { expect, vi } from "vite-plus/test";

const ACK = "test/cite-chord-ready:";

/** Appended to a previewed page: reports whether the page now forwards the `u` cite chord. */
export const CITE_CHORD_ACK_SCRIPT = `<script>window.addEventListener("message", ({ data }) => {
  const shortcuts = data?.params?.shortcuts;
  if (Array.isArray(shortcuts))
    parent.postMessage("${ACK}" + shortcuts.some(({ key }) => key === "u"), "*");
})</script>`;

let ready = false;
window.addEventListener("message", ({ data }) => {
  if (typeof data === "string" && data.startsWith(ACK)) ready = data === `${ACK}true`;
});

/**
 * The toolbar shows before the page receives the cite chord, and the page drops a key it does not
 * yet forward, so a test waits for the page before it presses the chord.
 */
export const citeChordReadyFork = () => vi.waitFor(() => expect(ready).toBe(true));
