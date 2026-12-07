import * as Option from "effect/Option";

/** Packaged RSI Code defaults to its own home; dev and an explicit `T3CODE_HOME` keep upstream's rules. */
export const usesForkHome = (input: {
  readonly t3Home: Option.Option<string>;
  readonly forkIsDevelopment?: boolean;
}): boolean =>
  input.forkIsDevelopment === false &&
  Option.isNone(Option.filter(input.t3Home, (value) => value.trim().length > 0));
