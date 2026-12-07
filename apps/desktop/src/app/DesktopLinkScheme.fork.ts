import { FORK_LINK_SCHEME } from "@t3tools/shared/forkAppLinks.fork";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Electron from "electron";

import { getDesktopScheme } from "../electron/ElectronProtocol.ts";

// Packaged builds hand the OS `rsicode:` links so stock T3 Code keeps `t3code:` (RSI-1858).
// `getDesktopScheme` stays the renderer origin scheme: CORS, Clerk, and web storage key on `t3code://app`.

/**
 * Called once at module scope with upstream's `ElectronProtocol`; the returned thunk shadows it
 * where upstream registers or strips OS links.
 */
export const forkOsLinkSchemes =
  (upstream: { readonly getDesktopScheme: (isDevelopment: boolean) => string }) => () => ({
    getDesktopScheme: (isDevelopment: boolean) =>
      isDevelopment ? upstream.getDesktopScheme(true) : FORK_LINK_SCHEME,
  });

/**
 * `@clerk/electron`'s bridge claims its renderer scheme as the OS default link handler
 * (`setupOAuthTransportIpcHandlers`); packaged builds claim `rsicode:` in its place.
 */
export const forkProtocolClientLayer = () =>
  Layer.effectDiscard(
    Effect.sync(() => {
      const app = Electron.app;
      if (!app?.isPackaged) return;
      const setAsDefaultProtocolClient = app.setAsDefaultProtocolClient.bind(app);
      app.setAsDefaultProtocolClient = (protocol, ...rest) =>
        setAsDefaultProtocolClient(
          protocol === getDesktopScheme(false) ? FORK_LINK_SCHEME : protocol,
          ...rest,
        );
    }),
  );
