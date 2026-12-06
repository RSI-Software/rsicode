// Fork-only (colleague-collab): a colleague session's last connect moves to when its last socket
// closed, so Settings can say when they were last active here. Other sessions keep stock times.
import type { AuthClientSession } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type * as AuthSessions from "../persistence/AuthSessions.ts";
import { isCollaboratorSubject } from "./collaboratorSubject.fork.ts";

/** `reload` reads the session again after the stamp, so a revoke that landed meanwhile wins. */
export const colleagueLastSeenFork = <E>(
  authSessions: AuthSessions.AuthSessionRepository["Service"],
  reload: Effect.Effect<Option.Option<AuthClientSession>, E>,
) =>
  // Untraced: `SessionStore.markDisconnected` owns the span.
  Effect.fnUntraced(function* (session: Option.Option<AuthClientSession>) {
    if (
      Option.isNone(session) ||
      session.value.connected ||
      !isCollaboratorSubject(session.value.subject)
    ) {
      return session;
    }
    const lastConnectedAt = yield* DateTime.now;
    return yield* authSessions
      .setLastConnectedAt({ sessionId: session.value.sessionId, lastConnectedAt })
      .pipe(
        // A failed stamp must not stop the disconnect from reaching clients.
        Effect.catchCause((cause) =>
          Effect.logWarning("Failed to stamp a colleague's last seen.", cause),
        ),
        Effect.andThen(reload),
      );
  });
