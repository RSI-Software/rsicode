// Fork-only (thread-artifacts): a linked HTML artifact shows in the file panel in the app's theme.
// Its URL asks the server for the artifact viewer; this file gives the frame the app theme, live
// theme changes and link opens, and leaves its revision swaps alone.
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { THREAD_ARTIFACT_HTML_THEME_PARAM } from "@t3tools/contracts/threadArtifacts.fork";
import {
  type HtmlRenderTheme,
  htmlRenderResult,
  htmlRenderThemeFragment,
  htmlRenderThemeMessage,
  readHtmlRenderLinkRequest,
} from "@t3tools/shared/htmlRender";
import { isArtifactHtmlReady } from "@t3tools/shared/artifactHtml.fork";
import { type RefObject, useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";

import { useOpenLink } from "~/browser/useOpenLink";
import { useHtmlRenderTheme } from "~/hooks/useHtmlRenderTheme";
import { useOpenIssueLink } from "~/lib/openIssueLink";
import { useOpenChangeRequestLink } from "~/lib/openPullRequestLink";
import { readLocalApi } from "~/localApi";
import { useQuietThreadShell } from "../../state/entities";

/** The thread whose linked artifact this preview shows, or null for any other file. */
export function useThreadArtifactHtmlFork(
  threadRef: ScopedThreadRef,
  absolutePath: string,
): ScopedThreadRef | null {
  const thread = useQuietThreadShell(threadRef);
  return thread?.artifacts?.some((link) => link.path === absolutePath) === true ? threadRef : null;
}

const MAX_THEMED_SOURCES = 8;

/**
 * Frame props for a file document: a linked artifact's revision URL gains the viewer flag and
 * the theme it first loaded with. The fragment stays fixed per URL; later themes arrive by message.
 */
export function useArtifactFrameFork(
  threadRef: ScopedThreadRef | null | undefined,
  view: Window,
  ...frames: ReadonlyArray<RefObject<HTMLIFrameElement | null>>
): (src: string) => { readonly src?: string } {
  const theme = useHtmlRenderTheme();
  const themedSources = useRef(new Map<string, string>());
  // Pages that reported ready, with the theme they last got; a loading page would drop a post.
  const readyPages = useRef(new WeakMap<Window, HtmlRenderTheme>());
  const openChangeRequestLink = useOpenChangeRequestLink(threadRef ?? undefined);
  const openIssueLink = useOpenIssueLink(threadRef ?? undefined);
  const openLink = useOpenLink(threadRef);

  const syncTheme = (page: Window) => {
    if (readyPages.current.get(page) === theme) return;
    readyPages.current.set(page, theme);
    page.postMessage(htmlRenderThemeMessage(theme), "*");
  };
  const open = (url: string, modifiers: { metaKey: boolean; ctrlKey: boolean }) => {
    if (modifiers.metaKey || modifiers.ctrlKey) {
      void readLocalApi()
        ?.shell.openExternal(url)
        .catch((cause: unknown) => console.error(cause));
      return;
    }
    const event = {
      ...modifiers,
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
    };
    if (
      threadRef &&
      (openChangeRequestLink(event, url, undefined, threadRef.environmentId) ||
        openIssueLink(event, url, threadRef.environmentId))
    ) {
      return;
    }
    void openLink(url, { event: modifiers }).catch((cause: unknown) => console.error(cause));
  };
  // A page reports ready once its viewer listens, so a theme that changed after its URL was themed
  // reaches it. Links need frame focus and reader activity, as in `HtmlRenderDocument`.
  const onMessage = useEffectEvent((event: MessageEvent) => {
    const frame = frames.find((ref) => ref.current?.contentWindow === event.source)?.current;
    const page = frame?.contentWindow;
    if (!threadRef || !frame || !page) return;
    if (isArtifactHtmlReady(event.data)) {
      syncTheme(page);
      return;
    }
    const link = readHtmlRenderLinkRequest(event.data);
    if (link === undefined || frame.ownerDocument.activeElement !== frame) return;
    if (view.navigator.userActivation?.isActive === false) return;
    open(link.url, link);
    page.postMessage(htmlRenderResult(link.id), "*");
  });
  // Attach at commit: a fast page may report ready before passive effects run.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for the sandboxed frames' viewer messages from commit
  useLayoutEffect(() => {
    const listener = (event: MessageEvent) => onMessage(event);
    view.addEventListener("message", listener);
    return () => view.removeEventListener("message", listener);
  }, [view]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- posts the current theme to the sandboxed frames' windows
  useEffect(() => {
    for (const ref of frames) {
      const page = ref.current?.contentWindow;
      if (page && readyPages.current.has(page)) syncTheme(page);
    }
  });

  return (src) => {
    if (!threadRef) return {};
    let themed = themedSources.current.get(src);
    if (themed === undefined) {
      const url = src.split("#", 1)[0] ?? src;
      themed = `${url}${url.includes("?") ? "&" : "?"}${THREAD_ARTIFACT_HTML_THEME_PARAM}${htmlRenderThemeFragment(theme)}`;
      themedSources.current.set(src, themed);
      if (themedSources.current.size > MAX_THEMED_SOURCES) {
        themedSources.current.delete(themedSources.current.keys().next().value!);
      }
    }
    return { src: themed };
  };
}
