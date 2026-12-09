// AI-made names for upstream's thread groups (thread-ordering): the client asks the server to
// title a group from its threads' titles, then renames the group through upstream's
// `thread.group.set`.
import * as Schema from "effect/Schema";

import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const ThreadGroupTitleGenerationInput = Schema.Struct({
  projectId: ProjectId,
  /** Every member but the parent, which `parentTitle` carries. */
  memberTitles: Schema.Array(TrimmedNonEmptyString).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(50),
  ),
  parentTitle: Schema.optional(TrimmedNonEmptyString),
  previousTitle: Schema.optional(TrimmedNonEmptyString),
}).check(
  Schema.makeFilter((input) =>
    input.memberTitles.length + (input.parentTitle === undefined ? 0 : 1) >= 2
      ? true
      : "A thread group title needs at least two threads.",
  ),
);
export type ThreadGroupTitleGenerationInput = typeof ThreadGroupTitleGenerationInput.Type;

export const ThreadGroupTitleGenerationResult = Schema.Struct({
  title: TrimmedNonEmptyString,
});
export type ThreadGroupTitleGenerationResult = typeof ThreadGroupTitleGenerationResult.Type;
