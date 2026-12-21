// Fork-only (thread-artifacts): the artifact pane shows a linked HTML file as its author meant it,
// in the app's light or dark theme. Agents write standalone pages; this never restyles them.
import {
  HOST_CONTEXT_CHANGED_METHOD,
  OPEN_LINK_METHOD,
  THEME_FRAGMENT_KEY,
} from "./htmlRender/protocol.ts";

/** Posted once the viewer listens, so a theme that changed while the page loaded reaches it. */
const ARTIFACT_HTML_READY_METHOD = "t3/notifications/artifact-ready";

interface ViewerKeys {
  readonly themeKey: string;
  readonly themeMethod: string;
  readonly linkMethod: string;
  readonly readyMethod: string;
}

/**
 * Runs in the page, serialized, so it references nothing outside. It answers the page's
 * `prefers-color-scheme` with the app theme, defines theme variables at zero specificity so a
 * page's own values win, and forwards link clicks to the app.
 */
function artifactHtmlViewer(keys: ViewerKeys) {
  const sheet = document.createElement("style");
  (document.head ?? document.documentElement).prepend(sheet);
  const feature = () => /\(\s*prefers-color-scheme\s*:\s*(light|dark)\s*\)/gi;
  const originals = new WeakMap<MediaList, string>();
  let forcedRoot = false;
  let scheme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  const answer = (query: string) =>
    query.replace(feature(), (_, value: string) =>
      value.toLowerCase() === scheme
        ? "(min-width: 0px)"
        : "((min-width: 1px) and (max-width: 0px))",
    );
  const force = (list: MediaList) => {
    const original = originals.get(list) ?? list.mediaText;
    if (!feature().test(original)) return;
    originals.set(list, original);
    list.mediaText = answer(original);
  };
  const walk = (rules: CSSRuleList) => {
    for (const rule of rules) {
      if ("media" in rule && rule.media instanceof MediaList) force(rule.media);
      if ("cssRules" in rule && rule.cssRules instanceof CSSRuleList) walk(rule.cssRules);
    }
  };
  const apply = () => {
    for (const style of document.styleSheets) {
      force(style.media);
      try {
        walk(style.cssRules);
      } catch {
        // A cross-origin sheet cannot be read; it keeps the reader's system preference.
      }
    }
    // A page that offers both schemes gets the app's. A page that offers only the other one keeps
    // it, without the app's variables, which would not match it.
    const root = document.documentElement;
    sheet.disabled = true;
    const own = getComputedStyle(root).colorScheme;
    const declared =
      own === "normal"
        ? (document.querySelector('meta[name="color-scheme"]')?.getAttribute("content") ?? "")
        : own;
    const light = /light/.test(declared);
    const dark = /dark/.test(declared);
    if (forcedRoot || (light && dark)) {
      forcedRoot = true;
      root.style.colorScheme = scheme;
    }
    sheet.disabled = !forcedRoot && light !== dark && (dark ? "dark" : "light") !== scheme;
  };
  const nativeMatchMedia = window.matchMedia.bind(window);
  // Scheme queries answer live, so page scripts that follow one see a theme switch.
  class SchemeQuery extends EventTarget {
    media: string;
    onchange: ((event: Event) => void) | null = null;
    last: boolean;
    constructor(media: string) {
      super();
      this.media = media;
      this.last = this.matches;
    }
    get matches() {
      return nativeMatchMedia(answer(this.media)).matches;
    }
    addListener(listener: (event: Event) => void) {
      this.addEventListener("change", listener);
    }
    removeListener(listener: (event: Event) => void) {
      this.removeEventListener("change", listener);
    }
  }
  const queries = new Map<string, SchemeQuery>();
  window.matchMedia = (query) => {
    if (!feature().test(query)) return nativeMatchMedia(query);
    const known = queries.get(query) ?? new SchemeQuery(query);
    queries.set(query, known);
    return known as unknown as MediaQueryList;
  };
  const setTheme = (theme: { appearance?: unknown; variables?: unknown }) => {
    if (typeof theme?.variables !== "object" || theme.variables === null) return;
    scheme = theme.appearance === "light" ? "light" : "dark";
    let css = `:where(:root){color-scheme:${scheme};`;
    for (const [name, value] of Object.entries(theme.variables)) {
      if (/^--[a-z0-9-]+$/.test(name)) css += `${name}:${String(value).replace(/[;{}<>]/g, "")};`;
    }
    sheet.textContent = `${css}}`;
    apply();
    for (const query of queries.values()) {
      const matches = query.matches;
      if (matches === query.last) continue;
      query.last = matches;
      const event = new Event("change");
      Object.defineProperties(event, {
        matches: { value: matches },
        media: { value: query.media },
      });
      query.onchange?.(event);
      query.dispatchEvent(event);
    }
  };

  const match = new RegExp(`[#&]${keys.themeKey}=([^&]*)`).exec(location.hash);
  if (match?.[1]) {
    try {
      setTheme(JSON.parse(decodeURIComponent(match[1])));
      history.replaceState(history.state, "", location.pathname + location.search);
    } catch {
      // A malformed fragment or a blocked replaceState leaves the page as written.
    }
  }
  // Only new style sheets need answering; other DOM changes, such as filters, cost nothing.
  new MutationObserver((records) => {
    const added = records.some((record) =>
      [...record.addedNodes].some((node) => node.nodeName === "STYLE" || node.nodeName === "LINK"),
    );
    if (added) apply();
  }).observe(document, { childList: true, subtree: true });
  document.addEventListener(
    "load",
    ({ target }) => target instanceof HTMLLinkElement && apply(),
    true,
  );
  document.addEventListener("DOMContentLoaded", apply);

  const host = window.parent;
  if (host === window) return;
  window.addEventListener("message", ({ source, data }) => {
    if (source === host && data?.jsonrpc === "2.0" && data.method === keys.themeMethod) {
      setTheme({ appearance: data.params?.theme, variables: data.params?.styles?.variables });
    }
  });
  let nextId = 0;
  document.addEventListener(
    "click",
    (event) => {
      const link = event.composedPath().find((node) => node instanceof HTMLAnchorElement);
      if (!event.isTrusted || !(link instanceof HTMLAnchorElement) || !link.href) return;
      const url = new URL(link.href);
      if (!/^https?:$/.test(url.protocol) || url.href.split("#")[0] === location.href.split("#")[0])
        return;
      event.preventDefault();
      const params = { url: url.href, metaKey: event.metaKey, ctrlKey: event.ctrlKey };
      host.postMessage(
        { jsonrpc: "2.0", id: `t3-link-${++nextId}`, method: keys.linkMethod, params },
        "*",
      );
    },
    true,
  );
  host.postMessage({ jsonrpc: "2.0", method: keys.readyMethod }, "*");
}

const VIEWER_SCRIPT = `<script>(${artifactHtmlViewer.toString()})(${JSON.stringify({
  themeKey: THEME_FRAGMENT_KEY,
  themeMethod: HOST_CONTEXT_CHANGED_METHOD,
  linkMethod: OPEN_LINK_METHOD,
  readyMethod: ARTIFACT_HTML_READY_METHOD,
} satisfies ViewerKeys)})</script>`;

/** Runs the viewer before the page's own markup, after any doctype so the mode is unchanged. */
export function injectArtifactHtmlViewer(html: string): string {
  const doctype = /^(?:\s|<!--[\s\S]*?-->)*<!doctype[^>]*>/i.exec(html);
  const at = doctype?.[0].length ?? 0;
  return html.slice(0, at) + VIEWER_SCRIPT + html.slice(at);
}

export function isArtifactHtmlReady(data: unknown): boolean {
  return (
    typeof data === "object" &&
    data !== null &&
    (data as Record<string, unknown>).jsonrpc === "2.0" &&
    (data as Record<string, unknown>).method === ARTIFACT_HTML_READY_METHOD
  );
}
