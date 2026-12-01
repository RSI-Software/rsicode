/**
 * Visible messages clear only their recipient's mentions, including rows mounted by virtualization.
 * A hidden or unfocused window reads nothing; regaining focus re-checks the rows still in view.
 */
export function observeVisibleMentionsFork({
  viewport,
  messageIds,
  onRead,
}: {
  viewport: HTMLElement;
  messageIds: readonly string[];
  onRead: (messageId: string) => void;
}): () => void {
  const remaining = new Set(messageIds);
  const seeing = () => document.visibilityState === "visible" && document.hasFocus();
  const observer = new IntersectionObserver(
    (entries) => {
      if (!seeing()) return;
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset.messageId;
        if (!id || !remaining.has(id) || !entry.isIntersecting) continue;
        remaining.delete(id);
        onRead(id);
      }
    },
    { root: viewport, threshold: 0, rootMargin: "-1px 0px" },
  );
  const observeRows = () => {
    for (const row of viewport.querySelectorAll<HTMLElement>("[data-message-id]")) {
      if (row.dataset.messageId && remaining.has(row.dataset.messageId)) observer.observe(row);
    }
  };
  const mutations = new MutationObserver(observeRows);
  mutations.observe(viewport, { childList: true, subtree: true });
  observeRows();
  const onVisible = () => {
    if (!seeing()) return;
    observer.disconnect();
    observeRows();
  };
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("focus", onVisible);
  return () => {
    observer.disconnect();
    mutations.disconnect();
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("focus", onVisible);
  };
}
