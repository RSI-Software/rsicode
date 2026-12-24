// Fork-owned merged query with a per-environment error list. Upstream `pullRequests.ts`
// keeps the single-error view the pull-request pages need; the GitHub Issues hub needs every
// failing environment, so this sibling mirrors that query with an `errors` array. Nothing
// upstream imports this file.
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as Cause from "effect/Cause";
import { useMessages } from "gt-react";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { formatEnvironmentQueryError } from "./query";
import type { EnvironmentQueryTarget } from "./pullRequests";

interface MergedEnvironmentQueryErrorFork {
  readonly environmentId: EnvironmentId;
  readonly cause: Cause.Cause<unknown>;
}

interface MergedEnvironmentQueryForkView<A> {
  /** One entry per query target that has answered, in the order the targets were given. */
  readonly values: ReadonlyArray<readonly [EnvironmentId, A]>;
  /** Every environment that failed. Others may still have answered — these are not fatal. */
  readonly errors: ReadonlyArray<MergedEnvironmentQueryErrorFork>;
  /** True while any targeted environment is still waiting for an answer. */
  readonly isPending: boolean;
  /** True when rows on screen come from an environment whose latest read failed. */
  readonly stale: boolean;
}

/**
 * React cannot subscribe to a list of atoms whose length changes, so the fan-out happens inside
 * one derived atom keyed by the targets, as in the cross-environment thread search. A failing
 * environment contributes nothing rather than blanking the page: one unreachable machine
 * should not hide the others' rows.
 */
export function createMergedEnvironmentQueryFork<Input, A>(
  label: string,
  atomFor: (
    target: EnvironmentQueryTarget<Input>,
  ) => Atom.Atom<AsyncResult.AsyncResult<A, unknown>>,
) {
  const family = Atom.family((key: string) =>
    Atom.make((get): MergedEnvironmentQueryForkView<A> => {
      const targets = JSON.parse(key) as ReadonlyArray<EnvironmentQueryTarget<Input>>;
      const values: Array<readonly [EnvironmentId, A]> = [];
      const errors: MergedEnvironmentQueryErrorFork[] = [];
      let isPending = false;
      let stale = false;
      for (const target of targets) {
        const result = get(atomFor(target));
        isPending ||= result.waiting;
        if (result._tag === "Failure") {
          errors.push({
            environmentId: target.environmentId,
            cause: result.cause,
          });
        }
        const value = Option.getOrNull(AsyncResult.value(result));
        if (value !== null) {
          values.push([target.environmentId, value]);
          // A failure carries its previous success, so rows can outlive the read that listed
          // them: they stand for an environment the last refresh could not answer.
          stale ||= result._tag === "Failure";
        }
      }
      return { values, errors, isPending, stale };
    }).pipe(Atom.withLabel(`${label}:${key}`)),
  );
  const empty = Atom.make<MergedEnvironmentQueryForkView<A>>({
    values: [],
    errors: [],
    isPending: false,
    stale: false,
  }).pipe(Atom.withLabel(`${label}:empty`));
  return function useMergedQueryFork(targets: ReadonlyArray<EnvironmentQueryTarget<Input>>) {
    const key = JSON.stringify(targets);
    const view = useAtomValue(targets.length === 0 ? empty : family(key));
    const refresh = (override?: ReadonlyArray<EnvironmentQueryTarget<Input>>) => {
      const refreshTargets =
        override ?? (JSON.parse(key) as ReadonlyArray<EnvironmentQueryTarget<Input>>);
      for (const atom of new Set(refreshTargets.map(atomFor))) {
        appAtomRegistry.refresh(atom);
      }
    };
    const resolve = useMessages();
    const errors = view.errors.map(({ environmentId, cause }) => ({
      environmentId,
      message: formatEnvironmentQueryError(cause, resolve),
    }));
    return { ...view, errors, refresh };
  };
}
