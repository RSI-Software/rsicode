import * as HostProcess from "@t3tools/shared/HostProcess";
import { forkIdentityApplies } from "@t3tools/shared/forkIdentity";
import { FORK_LINK_SCHEME } from "@t3tools/shared/forkAppLinks.fork";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Electron from "electron";

import { getDesktopScheme } from "../electron/ElectronProtocol.ts";

// Packaged builds hand the OS `rsicode:` links so stock T3 Code keeps `t3code:` (RSI-1858).
// `getDesktopScheme` stays the renderer origin scheme: CORS, Clerk, and web storage key on `t3code://app`.

export const desktopOsLinkScheme = (isDevelopment: boolean, version: string): string =>
  !isDevelopment && forkIdentityApplies(version)
    ? FORK_LINK_SCHEME
    : getDesktopScheme(isDevelopment);

/**
 * `@clerk/electron`'s bridge claims its renderer scheme as the OS default link handler
 * (`setupOAuthTransportIpcHandlers`); packaged builds claim `rsicode:` in its place.
 */
export const forkProtocolClientLayer = () =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const platform = yield* HostProcess.Platform;
      const app = Electron.app;
      if (platform !== "linux" || !app?.isPackaged || !forkIdentityApplies(app.getVersion()))
        return;
      const setAsDefaultProtocolClient = app.setAsDefaultProtocolClient.bind(app);
      app.setAsDefaultProtocolClient = (protocol, ...rest) =>
        setAsDefaultProtocolClient(
          protocol === getDesktopScheme(false) ? FORK_LINK_SCHEME : protocol,
          ...rest,
        );
    }),
  );
