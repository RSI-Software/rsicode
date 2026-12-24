// Fork-only (colleague-collab): the threads a colleague's search may see. `ThreadSearch.make` reads
// it once, so a search built under it matches, limits and ranks those threads alone.
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import type * as SqlClient from "effect/sql/SqlClient";

export const ReadableThreadIdsFork = Context.Reference<ReadonlyArray<ThreadId> | undefined>(
  "t3/collaborator/readableThreads.fork/ReadableThreadIdsFork",
  { defaultValue: () => undefined },
);

/** Narrows rows aliased `threads` to `readable`; no scope adds nothing. */
export const andReadableFork = (
  sql: SqlClient.SqlClient,
  readable: ReadonlyArray<ThreadId> | undefined,
) =>
  readable === undefined
    ? sql``
    : sql`AND threads.thread_id IN (SELECT value FROM json_each(${JSON.stringify(readable)}))`;
