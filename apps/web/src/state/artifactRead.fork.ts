// Fork-only (colleague-collab): inside a file panel showing a linked artifact, the file reads and
// asset URLs below it reach the host, whose server authorizes each by the thread's link. A
// collaborator's chat images and videos reach it too; its server checks a reply shows each.
import { useAtomValue } from "@effect/atom-react";
import type { AssetResource } from "@t3tools/contracts/assets";
import {
  AuthFilesystemReadScope,
  type AuthSessionState,
  type SessionGrantInput,
} from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isCollaboratorSessionFork } from "@t3tools/contracts/collaborator.fork";
import * as Atom from "effect/reactivity/Atom";
import { createContext, use } from "react";

import { environmentSession } from "./session";

/** Whether this subtree shows only a file linked to a thread the collaborator reads. */
export const ArtifactReadForkContext = createContext(false);

const ARTIFACT_READ: { readonly session: SessionGrantInput; readonly sessionError: null } = {
  session: { authenticated: true, permissions: [AuthFilesystemReadScope] },
  sessionError: null,
};

/** The session `useFilesystemReadAccess` reads in an artifact panel; nothing elsewhere. */
export const useArtifactReadSessionFork = () => (use(ArtifactReadForkContext) ? ARTIFACT_READ : {});

const NO_SESSION = Atom.make<AuthSessionState | null>(null);

/** Whether the host's server, not the file-read block, decides a collaborator's chat image or video. */
export const useCollaboratorMediaFork = (
  environmentId: EnvironmentId | null,
  resource: AssetResource | null,
) =>
  useAtomValue(
    environmentId === null ? NO_SESSION : environmentSession.sessionStateValueAtom(environmentId),
    isCollaboratorSessionFork,
  ) && resource?._tag === "media-file";
