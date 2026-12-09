import { classifyMarkdownImageSource } from "@t3tools/client-runtime/markdown-images";

/** Mints a URL for an absolute workspace path, or null when the file cannot be served. */
export type WorkspaceImageUrl = (path: string) => Promise<string | null>;

/**
 * A relative `src` would load against the app's own origin, so a workspace file loses it until
 * the server mints a URL. Remote and data sources stay as authored.
 */
export function resolveWorkspaceImage(
  image: HTMLImageElement,
  directory: string,
  imageUrl: WorkspaceImageUrl,
) {
  const source = classifyMarkdownImageSource(image.getAttribute("src"), directory);
  if (source._tag === "Direct") return;
  image.removeAttribute("src");
  if (source._tag !== "WorkspaceFile") return;
  void imageUrl(source.path).then((url) => {
    if (url) image.src = url;
  });
}

/** The folder a document's relative links and images resolve from. */
export function documentDirectory(workspaceRoot: string, sourcePath: string): string {
  const normalizedPath = sourcePath.replaceAll("\\", "/");
  const separatorIndex = normalizedPath.lastIndexOf("/");
  if (separatorIndex < 0) return workspaceRoot;
  const separator = workspaceRoot.includes("\\") ? "\\" : "/";
  const directory = normalizedPath.slice(0, separatorIndex).replaceAll("/", separator);
  return `${workspaceRoot.replace(/[/\\]+$/, "")}${separator}${directory}`;
}
