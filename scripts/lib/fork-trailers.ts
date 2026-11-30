import * as Schema from "effect/Schema";

export const FORK_DOMAINS = [
  "backend-attach",
  "browser-bookmarks",
  "citation-annotations",
  "colleague-collab",
  "custom-agents",
  "delegated-rounds",
  "device-auth",
  "distribution",
  "fork-meta",
  "github-issues",
  "markdown-editing",
  "multi-window",
  "pr-watch-step",
  "thread-artifacts",
  "thread-ordering",
  "thread-fork",
  "upstream-fixes",
  "voice-input",
  "workspace-files",
  "workspaces",
  "worktrunk-hooks",
  "zmux-estate",
] as const;

export type ForkDomain = (typeof FORK_DOMAINS)[number];

/** The trailer a tip commit carries to retire a hook the target made obsolete. */
export const HOOK_RETIRED_TRAILER = "Fork-Hook-Retired";

export const normalizeTrailerValue = (value: string): string | undefined =>
  value
    .trim()
    .replace(/^\s+|\s+$/g, "")
    .replace(/^\n+|\n+$/g, "") || undefined;

export interface ForkTrailers {
  readonly domain?: string;
  readonly tier?: string;
  readonly upstreamable?: string;
}

export interface ParsedForkCommit extends ForkTrailers {
  readonly sha: string;
  readonly short: string;
  /**
   * Strict-ISO author date (`%aI`), read straight off the commit's `author` header. A history
   * rewrite only ever replaces the `tree` and `parent` headers and copies
   * `author`/`committer`/message verbatim, so this survives a rewrite unchanged even though `sha`
   * does not.
   */
  readonly authorDate: string;
  readonly subject: string;
}

export const FORK_LOG_RECORD_SEPARATOR = "\u001e";
export const FORK_LOG_FIELD_SEPARATOR = "\u001f";

export const forkLogArguments = (base: string, head: string) =>
  [
    "log",
    "--reverse",
    `--format=%H${FORK_LOG_FIELD_SEPARATOR}%h${FORK_LOG_FIELD_SEPARATOR}%aI${FORK_LOG_FIELD_SEPARATOR}%s${FORK_LOG_FIELD_SEPARATOR}%b${FORK_LOG_RECORD_SEPARATOR}`,
    `${base}..${head}`,
  ] as const;

/**
 * Squash messages often repeat a trailer block, and every observed duplicate agrees, so repetition
 * is benign. Copies that disagree fail: the proof checks validate one copy, so a stale copy beside
 * a corrected one would otherwise pass in silence.
 */
class DuplicateForkTrailerError extends Schema.TaggedError<DuplicateForkTrailerError>()(
  "DuplicateForkTrailerError",
  {
    message: Schema.String,
  },
) {}

const isDuplicateForkTrailerError = Schema.is(DuplicateForkTrailerError);

/**
 * The trailer block is the final paragraph left after dropping trailing paragraphs of tail material:
 * blank lines, whole-line HTML comments, `Co-authored-by:`, cherry-pick notes, `---` separators, and
 * `Closes|Fixes|Resolves|Refs ... #<n>` lines. Every line must be `Key: value` or tail material, at
 * least one `Key: value`; prose above the block is never walked across.
 */
const TAIL_LINE = [
  /^\s*$/,
  /^<!--[\s\S]*-->$/,
  /^Co-authored-by:\s*\S/i,
  /^\(cherry picked from commit [0-9a-f]{7,40}\)$/,
  /^-{3,}$/,
  /^(?:Closes|Fixes|Resolves|Refs)\b[^:]*#\d+\s*$/i,
] as const;

const TRAILER_LINE = /^[A-Za-z][A-Za-z0-9-]*:\s*\S/;

const isTailLine = (line: string): boolean => {
  const trimmed = line.trim();
  return (
    (trimmed.startsWith("<!--") && trimmed.endsWith("-->")) ||
    TAIL_LINE.some((pattern) => pattern.test(trimmed))
  );
};

const allParagraphs = (body: string): Array<Array<string>> => {
  const paragraphs: Array<Array<string>> = [[]];
  for (const line of body.replace(/\r\n/g, "\n").split("\n")) {
    if (line.trim().length === 0 && (paragraphs.at(-1)?.length ?? 0) > 0) {
      paragraphs.push([]);
      continue;
    }
    if (line.trim().length === 0) continue;
    paragraphs.at(-1)?.push(line);
  }
  return paragraphs;
};

const bodyParagraphs = (body: string): Array<Array<string>> => {
  const paragraphs = allParagraphs(body);
  while (paragraphs.length > 0 && (paragraphs.at(-1) ?? []).every(isTailLine)) {
    paragraphs.pop();
  }
  return paragraphs;
};

/** The body's prose paragraphs: everything above the trailer block and its tail material. */
export const bodyProse = (body: string): string => {
  const paragraphs = bodyParagraphs(body);
  if (trailerBlock(body) !== "") paragraphs.pop();
  return paragraphs.map((paragraph) => paragraph.join("\n")).join("\n\n");
};

const isTrailerParagraph = (paragraph: ReadonlyArray<string>): boolean =>
  paragraph.some((line) => TRAILER_LINE.test(line)) &&
  paragraph.every((line) => TRAILER_LINE.test(line) || isTailLine(line));

export const trailerBlock = (body: string): string => {
  const paragraph = bodyParagraphs(body).at(-1) ?? [];
  if (!isTrailerParagraph(paragraph)) return "";
  return paragraph.filter((line) => TRAILER_LINE.test(line)).join("\n");
};

/** Every `Key: value` line below the prose: the trailer block and the tail after it. */
export const trailerLines = (body: string): ReadonlyArray<string> => {
  const prose = bodyParagraphs(body).length - (trailerBlock(body) === "" ? 0 : 1);
  return allParagraphs(body)
    .slice(prose)
    .flat()
    .filter((line) => TRAILER_LINE.test(line));
};

/**
 * The body split at its trailer block: the paragraphs above, then the trailer paragraph verbatim,
 * tail lines included. A writer that must keep the tail intact (the sync lifting a `Squashes:`
 * section above the block) splits with this, since `trailerBlock` reads only `Key: value` lines.
 */
export const splitTrailerBlock = (
  body: string,
): { readonly head: string; readonly trailers: string } => {
  const normalized = body.replace(/\r\n/g, "\n");
  const paragraphs = bodyParagraphs(normalized);
  const last = paragraphs.at(-1);
  if (last === undefined || !isTrailerParagraph(last))
    return { head: normalized.trim(), trailers: "" };
  return {
    head: paragraphs
      .slice(0, -1)
      .map((paragraph) => paragraph.join("\n"))
      .join("\n\n"),
    trailers: last.join("\n"),
  };
};

/**
 * A repeated trailer whose copies disagree is a parse failure. One copy parses exactly as before;
 * several copies that all agree on the value return that value; several copies that disagree throw,
 * naming the key, the copy count, and every distinct value in message order so the stale clause is
 * visible to the author.
 */
const readTrailerValues = (body: string, key: string): Array<string | undefined> => {
  const values: Array<string | undefined> = [];
  for (const line of body.split("\n")) {
    const separator = line.indexOf(":");
    if (separator === -1) continue;
    if (line.slice(0, separator).trim().toLowerCase() !== key.toLowerCase()) continue;
    values.push(normalizeTrailerValue(line.slice(separator + 1)));
  }
  return values;
};

const readTrailer = (body: string, key: string): string | undefined => {
  const values = readTrailerValues(body, key);
  if (values.length <= 1) return values[0];
  const distinct = [...new Set(values.map((value) => value ?? ""))];
  if (distinct.length > 1) {
    throw new DuplicateForkTrailerError({
      message:
        `duplicate ${key} trailer: ${values.length} copies disagree, distinct values in message ` +
        `order: ${distinct
          .map((value) => (value === "" ? "(empty)" : JSON.stringify(value)))
          .join(", ")}`,
    });
  }
  const only = distinct[0] ?? "";
  return only === "" ? undefined : only;
};

export const parseForkTrailers = (body: string): ForkTrailers => {
  const block = trailerBlock(body);
  const read = (key: string) => readTrailer(block, key);
  const domain = read("Fork-Domain");
  const tier = read("Fork-Tier");
  const upstreamable = read("Fork-Upstreamable");
  return {
    ...(domain === undefined ? {} : { domain }),
    ...(tier === undefined ? {} : { tier }),
    ...(upstreamable === undefined ? {} : { upstreamable }),
  };
};

export const parseForkLog = (raw: string): ReadonlyArray<ParsedForkCommit> =>
  raw
    .split(FORK_LOG_RECORD_SEPARATOR)
    .map((record) => record.replace(/^\n/, ""))
    .filter((record) => record.trim().length > 0)
    .map((record) => {
      const [sha = "", short = "", authorDate = "", subject = "", body = ""] =
        record.split(FORK_LOG_FIELD_SEPARATOR);
      try {
        return { sha, short, authorDate, subject, ...parseForkTrailers(body) };
      } catch (error) {
        if (isDuplicateForkTrailerError(error)) {
          // Name the offending commit, following the shape describeReplayMessageDiff established:
          // an unattended failure must not require reading the whole series to find the culprit.
          throw new Error(`${short} ${subject}: ${error.message}`, { cause: error });
        }
        throw error;
      }
    });

export const isForkDomain = (value: string | undefined): value is ForkDomain =>
  value !== undefined && (FORK_DOMAINS as ReadonlyArray<string>).includes(value);

export const isForkUpstreamable = (value: string | undefined): value is "yes" | "no" =>
  value === "yes" || value === "no";
