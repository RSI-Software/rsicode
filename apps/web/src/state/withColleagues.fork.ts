// Fork-only (colleague-collab): the one way a list of environments takes in my colleagues' machines.
import { useAtomValue } from "@effect/atom-react";

import { colleagueMachineLabelsAtomFork } from "./colleagues.fork";
import { projectEnvironmentPresentation, type useEnvironments } from "./environments";
import { environmentPresentations } from "./presentation";

/**
 * My environments and my colleagues' machines. Only for a surface that shows a colleague's shared
 * thread, looks a machine up by id, or lists share hosts; a picker, a setting, or a total takes
 * `useEnvironments()`.
 */
export function useWithColleaguesFork(
  mine: ReturnType<typeof useEnvironments>,
): ReturnType<typeof useEnvironments> {
  const presentationById = useAtomValue(environmentPresentations.presentationsAtom);
  const names = useAtomValue(colleagueMachineLabelsAtomFork);
  if (!(presentationById.size > mine.environments.length)) return mine;
  return {
    ...mine,
    presentationById,
    environments: [...presentationById].map(([environmentId, presentation]) =>
      projectEnvironmentPresentation(environmentId, presentation, names),
    ),
  };
}
