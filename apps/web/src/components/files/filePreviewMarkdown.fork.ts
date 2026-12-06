import type { WordsHastOptions } from "~/markdown/wordsHast";

/** Syntax the file preview renders beyond chat Markdown. */
export const FILE_PREVIEW_WORDS_OPTIONS_FORK: Partial<WordsHastOptions> = {
  extensions: { githubEmoji: true },
};
