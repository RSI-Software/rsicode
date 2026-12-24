import { THREAD_ARTIFACT_HTML_THEME_PARAM } from "@t3tools/contracts/threadArtifacts.fork";
import { injectArtifactHtmlViewer } from "@t3tools/shared/artifactHtml.fork";
import { FILE_PREVIEW_SCROLL_SCRIPT } from "@t3tools/shared/htmlRender";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Stream from "effect/Stream";

import { readMcpAppHtml, type ResolvedAsset } from "../assets/AssetAccess.ts";
import { assetResponseHeaders } from "../http.ts";

/**
 * Serves a linked HTML artifact with the artifact viewer, which shows the page in the app's theme,
 * plus the file preview's scroll script. Undefined leaves the request to the stock asset response.
 */
export const artifactHtmlThemeResponseFork = Effect.fn("artifactHtmlThemeResponseFork")(function* (
  url: URL,
  asset: ResolvedAsset,
  method: string,
) {
  if (!url.searchParams.has(THREAD_ARTIFACT_HTML_THEME_PARAM)) return undefined;
  if (asset.kind !== "file" || asset.download || asset.renderIntent === "mcp-app") return undefined;
  const headers = assetResponseHeaders(asset.path, asset);
  if (headers["Content-Type"] !== "text/html; charset=utf-8") return undefined;
  const bytes = yield* readMcpAppHtml(asset.path).pipe(Effect.orElseSucceed(() => null));
  if (bytes === null) return undefined;
  headers["Cache-Control"] = "private, no-cache";
  const body = new TextEncoder().encode(
    injectArtifactHtmlViewer(new TextDecoder().decode(bytes)) + FILE_PREVIEW_SCROLL_SCRIPT,
  );
  return method === "HEAD"
    ? HttpServerResponse.stream(Stream.empty, { headers, contentLength: body.byteLength })
    : HttpServerResponse.uint8Array(body, { headers });
});
