// Fork-only (colleague-collab): inside a file panel showing a linked artifact, the file reads and
// asset URLs below it reach the host, whose server authorizes each by the thread's link.
import { AuthFilesystemReadScope, type SessionGrantInput } from "@t3tools/contracts";
import { createContext, use } from "react";

/** Whether this subtree shows only a file linked to a thread the collaborator reads. */
export const ArtifactReadForkContext = createContext(false);

const ARTIFACT_READ: { readonly session: SessionGrantInput; readonly sessionError: null } = {
  session: { authenticated: true, permissions: [AuthFilesystemReadScope] },
  sessionError: null,
};

/** The session `useFilesystemReadAccess` reads in an artifact panel; nothing elsewhere. */
export const useArtifactReadSessionFork = () => (use(ArtifactReadForkContext) ? ARTIFACT_READ : {});
