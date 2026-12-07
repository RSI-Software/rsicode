import { FORK_MACHINE_NAME } from "@t3tools/shared/forkIdentity";
import type { Path } from "effect/Path";

export function prependForkPosixLaunchers(path: Path, candidates: Array<string>) {
  candidates.unshift(
    ...candidates.map((candidate) => path.join(path.dirname(candidate), FORK_MACHINE_NAME)),
  );
}
