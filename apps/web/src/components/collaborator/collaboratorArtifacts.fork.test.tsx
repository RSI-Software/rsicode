import { blockedAssetUrlState } from "@t3tools/client-runtime/state/assets";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("~/state/query", () => ({
  useEnvironmentQuery: () => ({ data: { authenticated: true, scopes: [] }, error: null }),
}));
vi.mock("~/state/presentation", () => ({
  useEnvironmentConnection: () => ({ isReady: true, connection: null }),
}));
vi.mock("~/state/entities", () => ({
  useQuietThreadShell: (ref: unknown) =>
    ref === null ? null : { artifacts: [{ path: "/repo/out/report.html" }] },
}));

import { useFilesystemReadAccess } from "~/state/filesystem";
import {
  ThreadArtifactReadFork,
  useThreadArtifactExactAssetFork,
} from "./collaboratorArtifacts.fork";

const environmentId = EnvironmentId.make("host");
const threadRef = { environmentId, threadId: ThreadId.make("shared") };

type Seen = { read: boolean; exact: boolean; assetBlocked: boolean };

function Probe(props: { readonly report: (seen: Seen) => void }) {
  const access = useFilesystemReadAccess(environmentId);
  const page = { _tag: "media-file", threadId: threadRef.threadId, path: "/repo/out/report.html" };
  props.report({
    read: access.canReadFiles,
    exact: useThreadArtifactExactAssetFork(environmentId),
    assetBlocked: blockedAssetUrlState(page as never, access) !== null,
  });
  return null;
}

const panel = (relativePath: string) => {
  const seen: Array<Seen> = [];
  renderToStaticMarkup(
    <ThreadArtifactReadFork
      environmentId={environmentId}
      threadRef={threadRef}
      cwd="/repo"
      relativePath={relativePath}
    >
      <Probe report={(value) => seen.push(value)} />
    </ThreadArtifactReadFork>,
  );
  return seen[0];
};

describe("ThreadArtifactReadFork", () => {
  it("opens a linked artifact's reads and exact asset URL to a session without file read", () => {
    expect(panel("out/report.html")).toEqual({ read: true, exact: true, assetBlocked: false });
    expect(panel("out/other.html")).toEqual({ read: false, exact: true, assetBlocked: true });
  });
});
