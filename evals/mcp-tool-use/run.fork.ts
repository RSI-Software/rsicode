import { PULL_REQUEST_LINKING_INSTRUCTIONS } from "@t3tools/provider-core/server/runtimeInstructions";
import { forkPullRequestWatch } from "@t3tools/provider-core/server/RuntimeInstructions.fork";

const stripRaw = (value: string): string =>
  value.replace(`\n\n${forkPullRequestWatch(PULL_REQUEST_LINKING_INSTRUCTIONS)}`, "");

export function stripForkPullRequestLinking(system: Array<string>): void {
  for (let i = 0; i < system.length; i++) system[i] = stripRaw(system[i]!);
}

export function stripForkPullRequestLinkingInput(input: ReadonlyArray<unknown>): void {
  for (const item of input) {
    if (item === null || typeof item !== "object" || !("content" in item)) continue;
    const content = (item as { readonly content?: unknown }).content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (part !== null && typeof part === "object" && typeof part.text === "string") {
        part.text = stripRaw(part.text);
      }
    }
  }
}
