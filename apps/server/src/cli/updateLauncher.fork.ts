import { FORK_MACHINE_NAME } from "@t3tools/shared/forkIdentity";
import type { Path } from "effect/Path";

const FORK_WINDOWS_SHIM_NAME = `${FORK_MACHINE_NAME}.cmd`;

export function prependForkWindowsShims<T extends { shimPath: string }>(
  path: Path,
  candidates: Array<T>,
) {
  candidates.unshift(
    ...candidates.map((candidate) => ({
      ...candidate,
      shimPath: path.join(path.dirname(candidate.shimPath), FORK_WINDOWS_SHIM_NAME),
    })),
  );
}

export function appendRecordedForkWindowsShim<T>(
  path: Path,
  candidates: Array<{ shimPath: string; parseTarget: T }>,
  shimPath: string,
  parseTarget: T,
) {
  if (
    path.isAbsolute(shimPath) &&
    path.basename(shimPath).toLowerCase() === FORK_WINDOWS_SHIM_NAME
  ) {
    candidates.push({ shimPath, parseTarget });
  }
}
