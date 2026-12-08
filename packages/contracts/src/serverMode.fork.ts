import * as Schema from "effect/Schema";

/** Where this machine's server runs: in the app, or as the background service the app manages. */
export const DesktopServerModeFork = Schema.Literals(["app", "service"]);
export type DesktopServerModeFork = typeof DesktopServerModeFork.Type;

export const DesktopServerModeStateFork = Schema.Struct({
  mode: DesktopServerModeFork,
  /** Why the service could not start this launch; the app fell back to its own server. */
  error: Schema.NullOr(Schema.String),
});
export type DesktopServerModeStateFork = typeof DesktopServerModeStateFork.Type;

export interface DesktopServerModeBridgeFork {
  get: () => Promise<DesktopServerModeStateFork>;
  /** Saves the mode and relaunches the app. */
  set: (mode: DesktopServerModeFork) => Promise<void>;
}
