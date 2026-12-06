import type { PromptLinkRepository } from "./promptLinks.ts";

// Linear's coding-tool links carry only a prompt; its issue context lists labels as
// `<label>Group › name</label>`, and a `repo` group of `owner/name` labels names the repository.
const LINEAR_REPO_LABEL = /<label>\s*repo\s*[›>]\s*([^<]+?)\s*<\/label>/i;
const GITHUB_REPOSITORY_URL =
  /^https?:\/\/(?:www\.)?github\.com\/([^/?#]+\/[^/?#]+)\/?(?:[?#].*)?$/i;

export function linearRepoLabelFork(
  repository: PromptLinkRepository | null,
  prompt: string,
  readRepository: (label: string) => PromptLinkRepository | null,
): { readonly repository?: PromptLinkRepository } {
  const label = repository === null ? LINEAR_REPO_LABEL.exec(prompt)?.[1] : undefined;
  if (label === undefined) return {};
  // Implicit labels name a GitHub repo, not an arbitrary hosted page.
  const short = GITHUB_REPOSITORY_URL.exec(label)?.[1] ?? label;
  const labelled = short.includes(":") ? null : readRepository(short);
  return labelled === null ? {} : { repository: labelled };
}
