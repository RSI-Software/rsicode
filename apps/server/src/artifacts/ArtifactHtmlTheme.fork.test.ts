import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { THREAD_ARTIFACT_HTML_THEME_PARAM } from "@t3tools/contracts/threadArtifacts.fork";
import { injectArtifactHtmlViewer } from "@t3tools/shared/artifactHtml.fork";
import { FILE_PREVIEW_SCROLL_SCRIPT } from "@t3tools/shared/htmlRender";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Path from "effect/Path";

import { artifactHtmlThemeResponseFork } from "./ArtifactHtmlTheme.fork.ts";

it.effect("serves a flagged artifact page with the artifact viewer, others stay raw", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-artifact-theme-" });
    const page = path.join(directory, "tracker.html");
    const style = path.join(directory, "tracker.css");
    const html = '<!doctype html><html><body style="color:var(--foreground)">☃</body></html>';
    yield* fs.writeFileString(page, html);
    yield* fs.writeFileString(style, "body{}");
    const themed = new URL(`http://host/a?file-revision=1&${THREAD_ARTIFACT_HTML_THEME_PARAM}`);

    const response = yield* artifactHtmlThemeResponseFork(
      themed,
      { kind: "file", path: page },
      "GET",
    );
    const web = HttpServerResponse.toWeb(response!);
    expect(web.headers.get("content-security-policy")).toContain("sandbox");
    expect(yield* Effect.promise(() => web.text())).toBe(
      injectArtifactHtmlViewer(html) + FILE_PREVIEW_SCROLL_SCRIPT,
    );
    const plain = new URL("http://host/a?file-revision=1");
    expect(yield* artifactHtmlThemeResponseFork(plain, { kind: "file", path: page }, "GET")).toBe(
      undefined,
    );
    expect(yield* artifactHtmlThemeResponseFork(themed, { kind: "file", path: style }, "GET")).toBe(
      undefined,
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
