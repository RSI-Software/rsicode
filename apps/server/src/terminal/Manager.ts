// @effect-diagnostics-next-line nodeBuiltinImport:off -- Effect's Crypto digest is effectful; a sync hash keeps historyPath a plain function.
import * as NodeCrypto from "node:crypto";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- an aborted executable probe must not wait for the child to exit a stalled mount.
import * as NodeChildProcess from "node:child_process";

import { withWorkspaceLease } from "../workspace/workspaceLease.ts";
import {
  DEFAULT_TERMINAL_ID,
  DEFAULT_MAX_TERMINAL_BUFFER_BYTES,
  retainTerminalSnapshotHistory,
  TERMINAL_SEQUENCE_GROUND,
  TERMINAL_BRACKETED_PASTE_END,
  TERMINAL_BRACKETED_PASTE_START,
  terminalSequenceEnd,
  terminalSequenceStateAfter,
  TerminalCwdError,
  TerminalCwdNotDirectoryError,
  TerminalCwdNotFoundError,
  TerminalCwdStatError,
  TerminalError,
  TerminalHistoryError,
  TerminalManagedRetargetError,
  TerminalNotRunningError,
  TerminalProcessChangedError,
  TerminalProviderInstanceNotFoundError,
  TerminalProviderEnvironmentError,
  TerminalResizeError,
  TerminalSessionLookupError,
  TerminalWriteError,
  type TerminalAttachInput,
  type TerminalAttachStreamEvent,
  type TerminalClearInput,
  type TerminalCloseInput,
  type TerminalEvent,
  type TerminalMetadataStreamEvent,
  type TerminalOpenInput,
  type TerminalObserveInput,
  type TerminalResizeInput,
  type ResourceMonitorProcessTableEntry,
  type TerminalSessionSnapshot,
  type TerminalSessionStatus,
  type TerminalSummary,
  type TerminalSessionMode,
  type TerminalWriteInput,
  ClaudeSettings,
  CodexSettings,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { makeKeyedCoalescingWorker } from "@t3tools/shared/KeyedCoalescingWorker";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { AgentScope } from "@t3tools/shared/AgentScope";
import { stripAppImageRuntimeEnv } from "@t3tools/shared/appImageRuntimeEnv";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { SpawnExecutableResolution, mergePathEntries } from "@t3tools/shared/shell";
import { isInheritedTmuxEnvKey, stripInheritedTmuxEnv } from "@t3tools/shared/env";

import { acpRegistryManagedBinaryDirectories } from "@t3tools/provider-acp-registry/server";
import { getTerminalLabel } from "@t3tools/shared/terminalLabels";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as NodeCryptoLayerFork from "@effect/platform-node/NodeCrypto"; // fork-hook: zmux-estate/retarget-ready-token
import * as SecureRandom from "effect/crypto/SecureRandom"; // fork-hook: zmux-estate/retarget-ready-token
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SynchronizedRef from "effect/SynchronizedRef";

import packageJson from "../../package.json" with { type: "json" };
import * as ServerConfig from "../config.ts";
import { mergeForkProviderInstanceEnvironment as mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment.fork"; // fork-hook: upstream-fixes/provider-instance-env-import
import { resolveCodexHomeLayout } from "../provider/Drivers/CodexHomeLayout.ts";
import { makeClaudeEnvironment } from "../provider/Drivers/ClaudeHome.ts";
import type { deriveProviderInstanceConfigMap } from "../provider/ProviderInstanceRegistryHydration.ts";
import * as ServerSettings from "../serverSettings.ts";
import { increment, terminalSessionsTotal } from "../observability/Metrics.ts";
import { expandHomeVariable } from "@t3tools/provider-core/server/pathExpansion";
import * as ProcessRunner from "../processRunner.ts";
import * as PortScanner from "../preview/PortScanner.ts";
import * as NativeTelemetryClient from "../resourceTelemetry/NativeTelemetryClient.ts";
import { terminalOutputStream } from "./OutputProtocol.ts";
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import * as ZmuxSessionBinder from "../zmux/ZmuxSessionBinder.ts";
import {
  makeSettledSessionCloseFork,
  makeSettlementAttachmentReleaseFork,
} from "./SettlementAttachmentRelease.fork.ts"; // fork-hook: zmux-estate/settled-lane-release-import
import { terminalModeForSessionFork } from "./SettlementHookShell.fork.ts"; // fork-hook: zmux-estate/settle-hook-shell-mode-import
import { SettledLaneAttachGuard } from "../zmux/SettledLaneAttachGuard.fork.ts"; // fork-hook: zmux-estate/settled-lane-attach-guard-import
import {
  INITIAL_MANAGED_ATTACHMENT_LIFECYCLE,
  transitionManagedAttachment,
  type ManagedAttachmentAction,
  type ManagedAttachmentCommand,
  type ManagedAttachmentLifecycle,
} from "./ManagedAttachmentLifecycle.ts";

export {
  TerminalCwdError,
  TerminalCwdNotDirectoryError,
  TerminalCwdNotFoundError,
  TerminalCwdStatError,
  TerminalError,
  TerminalHistoryError,
  TerminalManagedRetargetError,
  TerminalNotRunningError,
  TerminalProviderInstanceNotFoundError,
  TerminalProviderEnvironmentError,
  TerminalResizeError,
  TerminalSessionLookupError,
  TerminalWriteError,
};

const DEFAULT_HISTORY_LINE_LIMIT = 5_000;
const DEFAULT_HISTORY_BYTE_LIMIT = 8 * 1024 * 1024;
// eCryptfs permits 143-byte names.
const MAX_HISTORY_FILENAME_BYTES = 143;
const MAX_HISTORY_CHUNK_LENGTH = 16 * 1024;
const DEFAULT_PERSIST_DEBOUNCE_MS = 250;
const DEFAULT_SUBPROCESS_POLL_INTERVAL_MS = 1_000;
const MAX_SUBPROCESS_POLL_INTERVAL_MS = 60_000;
const SHELL_PREPARATION_TIMEOUT = "15 seconds";
// A short per-candidate limit bounds the fallback search across the finite candidate list.
const SHELL_LOOKUP_TIMEOUT = "2 seconds";
// `ps` and WMI can take seconds on a loaded host and their tables are still
// valid then; the timeout only ends a query that is truly stuck.
const PROCESS_TABLE_QUERY_TIMEOUT = "15 seconds";
// closeIdle queries while holding the thread lock, so it keeps a short budget
// rather than stalling other operations on that thread behind a slow table.
const CLOSE_IDLE_QUERY_TIMEOUT = { posix: "1 second", win32: "1500 millis" } as const;
// Discover children started without terminal input or output.
const QUIET_SUBPROCESS_SNAPSHOT_EVERY_TICKS = 30;
// Bounds how late a steady command's silent exit or new child is seen.
const STEADY_SUBPROCESS_SNAPSHOT_EVERY_TICKS = 5;
const DEFAULT_PROCESS_KILL_GRACE_MS = 1_000;
const DEFAULT_MANAGED_ATTACHMENT_SUSPEND_GRACE_MS = 1_500;
const DEFAULT_MANAGED_ATTACHMENT_FIRST_ATTACH_DEADLINE_MS = 30_000;
const DEFAULT_MAX_RETAINED_INACTIVE_SESSIONS = 128;
const MAX_PENDING_TERMINAL_METADATA_CHANGES = 256;
const DEFAULT_OPEN_COLS = 120;
const DEFAULT_OPEN_ROWS = 30;
// The tmux/screen/Zellij keys name the multiplexer pane that launched the server,
// so inheriting them points multiplexer-aware tools at that unrelated pane.
const TERMINAL_ENV_BLOCKLIST = new Set([
  "PORT",
  "ELECTRON_RENDERER_PORT",
  "ELECTRON_RUN_AS_NODE",
  "TMUX",
  "TMUX_PANE",
  "STY",
  "WINDOW",
  "ZELLIJ",
  "ZELLIJ_SESSION_NAME",
  "ZELLIJ_PANE_ID",
]);
const nowIso = Effect.map(DateTime.now, DateTime.formatIso);
const MAX_TERMINAL_LABEL_LENGTH = 128;
const decodeClaudeSettings = Schema.decodeUnknownOption(ClaudeSettings);
const decodeCodexSettings = Schema.decodeUnknownOption(CodexSettings);
const ZMUX_RESOLVE_TIMEOUT = "2 seconds";
const ZMUX_RESOLVE_MAX_OUTPUT_BYTES = 64 * 1024;
const DEFAULT_ZMUX_ATTACH_READY_TIMEOUT_MS = 5_000;
// tmux paints the requested grid before emitting readiness. Style/control output and concurrent
// client redraws can expand each visible cell substantially, so retain fixed headroom and a cap.
const ZMUX_ATTACH_READY_BASE_BUFFER_BYTES = 64 * 1024;
const ZMUX_ATTACH_READY_BYTES_PER_CELL = 128;
const ZMUX_ATTACH_READY_MAX_BUFFER_BYTES = 4 * 1024 * 1024;
const ZMUX_ATTACH_POST_RECEIPT_MAX_BUFFER_BYTES = 512 * 1024;
const ZMUX_ATTACH_READY_PREFIX = "\u001b]777;zmux-attach-ready;";
const ZMUX_ATTACH_READY_SUFFIX = "\u001b\\";

function zmuxAttachReadyBufferLimit(cols: number, rows: number): number {
  return Math.min(
    ZMUX_ATTACH_READY_MAX_BUFFER_BYTES,
    ZMUX_ATTACH_READY_BASE_BUFFER_BYTES + cols * rows * ZMUX_ATTACH_READY_BYTES_PER_CELL,
  );
}

const ZmuxSessionResolution = Schema.Struct({
  workspace: Schema.String.check(Schema.isNonEmpty()),
  session: Schema.String.check(Schema.isNonEmpty()),
  target: Schema.String.check(Schema.isNonEmpty()),
  tmuxName: Schema.String.check(Schema.isNonEmpty()),
  nativeId: Schema.String.check(Schema.isNonEmpty()),
  serverId: Schema.NullOr(Schema.String.check(Schema.isNonEmpty())),
  createdAt: Schema.NullOr(Schema.Int.check(Schema.isGreaterThan(0))),
  state: Schema.Literals(["live", "restorable", "missing"]),
  match: Schema.Literals(["worktree", "workspace-main"]),
});
const decodeZmuxSessionResolution = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ZmuxSessionResolution),
);
const ZmuxAttachReadyReceipt = Schema.Struct({
  v: Schema.Literal(1),
  nonce: Schema.String,
  logicalTarget: Schema.String,
  requestedSessionId: Schema.String.check(Schema.isNonEmpty()),
  requestedTmuxName: Schema.String.check(Schema.isNonEmpty()),
  requestedServerId: Schema.String.check(Schema.isNonEmpty()),
  requestedCreatedAt: Schema.Int.check(Schema.isGreaterThan(0)),
  sessionId: Schema.String.check(Schema.isNonEmpty()),
  tmuxName: Schema.String.check(Schema.isNonEmpty()),
  serverId: Schema.String.check(Schema.isNonEmpty()),
  createdAt: Schema.Int.check(Schema.isGreaterThan(0)),
  clientPid: Schema.Int.check(Schema.isGreaterThan(0)),
});
const decodeZmuxAttachReadyReceipt = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ZmuxAttachReadyReceipt),
);
const isTerminalManagedRetargetError = Schema.is(TerminalManagedRetargetError);

class TerminalSubprocessCheckError extends Schema.TaggedError<TerminalSubprocessCheckError>()(
  "TerminalSubprocessCheckError",
  {
    cause: Schema.optional(Schema.Defect()),
    command: Schema.Literals(["powershell", "ps", "resource-monitor"]),
    exitCode: Schema.optional(Schema.NullOr(Schema.Number)),
    timedOut: Schema.optional(Schema.Boolean),
    stdoutTruncated: Schema.optional(Schema.Boolean),
  },
) {
  override get message(): string {
    const details = [
      this.exitCode !== undefined && this.exitCode !== null ? `exit code ${this.exitCode}` : null,
      this.timedOut ? "timed out" : null,
      this.stdoutTruncated ? "output truncated" : null,
    ]
      .filter((detail) => detail !== null)
      .join(", ");
    return `Failed to inspect terminal subprocesses with ${this.command}${details.length > 0 ? ` (${details})` : ""}`;
  }
}

class TerminalProcessSignalError extends Schema.TaggedError<TerminalProcessSignalError>()(
  "TerminalProcessSignalError",
  {
    cause: Schema.optional(Schema.Defect()),
    signal: Schema.Literals(["SIGTERM", "SIGKILL"]),
    terminalPid: Schema.Number,
  },
) {
  override get message(): string {
    return `Failed to send ${this.signal} to terminal process ${this.terminalPid}`;
  }
}

export class TerminalCwdRecovery extends Context.Reference<
  (error: TerminalCwdNotFoundError) => Effect.Effect<void, TerminalCwdNotFoundError>
>("t3/terminal/TerminalCwdRecovery", { defaultValue: () => (error) => Effect.fail(error) }) {}

export class TerminalManager extends Context.Service<
  TerminalManager,
  {
    /** `closeOnInterrupt` closes what a cancelled open started before another open can reuse it. */
    readonly open: (
      input: TerminalOpenInput,
      options?: { readonly closeOnInterrupt?: boolean },
    ) => Effect.Effect<TerminalSessionSnapshot, TerminalError>;

    readonly getShell: (input: TerminalObserveInput) => Effect.Effect<string, TerminalError>;

    /**
     * Attached viewers share one PTY sized to the smallest of them, so a narrow client
     * still sees the whole TUI. Streams and resizes with the same `viewerId` (one client
     * connection) count as one viewer; streams without one are each their own viewer.
     */
    readonly attachStream: (
      input: TerminalAttachInput,
      listener: (event: TerminalAttachStreamEvent) => Effect.Effect<void>,
      registerCleanup?: (stop: () => void) => void,
      viewerId?: string,
    ) => Effect.Effect<() => void, TerminalError>;

    /**
     * The `terminal.attach` RPC stream. Overflow recovery swaps the inner subscription, so
     * `viewerId` and the size it reported stay attached until the whole stream ends.
     */
    readonly attachOutputStream: (
      input: TerminalAttachInput,
      viewerId: string,
    ) => Stream.Stream<TerminalAttachStreamEvent, TerminalError>;

    readonly observeStream: (
      input: TerminalObserveInput,
      listener: (event: TerminalAttachStreamEvent) => Effect.Effect<void>,
      registerCleanup?: (stop: () => void) => void,
    ) => Effect.Effect<() => void, TerminalError>;

    readonly resyncStream: (
      input: TerminalObserveInput,
      listener: (event: TerminalAttachStreamEvent) => Effect.Effect<void>,
      registerCleanup?: (stop: () => void) => void,
    ) => Effect.Effect<() => void, TerminalError>;

    /**
     * Attached viewers share one reply owner per PTY until it detaches or falls behind. Marked replies
     * from other or detached viewer IDs are dropped; identity-free writes do not claim ownership.
     */
    readonly write: (
      input: TerminalWriteInput,
      viewerId?: string,
    ) => Effect.Effect<void, TerminalError>;

    /** Checks permission after any wait. Returns true only when input reaches the PTY. */
    readonly writeAuthorized: (
      input: Pick<TerminalWriteInput, "threadId" | "terminalId" | "data" | "expectedPid">,
      canWrite: Effect.Effect<boolean>,
    ) => Effect.Effect<boolean, TerminalError>;

    readonly resize: (
      input: TerminalResizeInput,
      viewerId?: string,
    ) => Effect.Effect<void, TerminalError>;

    readonly clear: (input: TerminalClearInput) => Effect.Effect<void, TerminalError>;

    /** Omit terminalId to close all sessions for the thread. */
    readonly close: (input: TerminalCloseInput) => Effect.Effect<void, TerminalError>;

    readonly closeOnSettle: (input: { readonly threadId: string }) => Effect.Effect<void>;

    readonly closeIdle: (input: {
      readonly threadId: string;
      readonly terminalId?: string;
    }) => Effect.Effect<void>;

    readonly hasActiveSubprocess: (input: { readonly threadId: string }) => Effect.Effect<boolean>;
    readonly releaseSettledManagedAttachments: (input: {
      readonly threadId: string;
    }) => Effect.Effect<boolean>; // fork-hook: zmux-estate/settled-lane-release-contract

    readonly closeSettledManagedAttachments: (input: {
      readonly target: string;
    }) => Effect.Effect<void>; // fork-hook: zmux-estate/settled-lane-close-contract

    readonly subscribe: (
      listener: (event: TerminalEvent) => Effect.Effect<void>,
      registerCleanup?: (stop: () => void) => void,
    ) => Effect.Effect<() => void>;

    readonly listMetadata: Effect.Effect<ReadonlyArray<TerminalSummary>>;

    readonly subscribeMetadata: (
      listener: (event: TerminalMetadataStreamEvent) => Effect.Effect<void>,
    ) => Effect.Effect<() => void>;
  }
>()("t3/terminal/Manager/TerminalManager") {}

interface TerminalSubprocessInspectResult {
  readonly hasRunningSubprocess: boolean;
  readonly childCommand: string | null;
  readonly processIds: ReadonlyArray<number>;
}

interface TerminalSubprocessInspector {
  (
    terminalPid: number,
    shell: string | null,
  ): Effect.Effect<TerminalSubprocessInspectResult, TerminalSubprocessCheckError>;
}

const resizePtyProcess = (
  session: TerminalSessionState,
  process: PtyAdapter.PtyProcess,
  cols: number,
  rows: number,
) =>
  Effect.try({
    try: () => process.resize(cols, rows),
    catch: (cause) =>
      new TerminalResizeError({
        threadId: session.threadId,
        terminalId: session.terminalId,
        terminalPid: process.pid,
        cols,
        rows,
        cause,
      }),
  });

export interface ShellCandidate {
  shell: string;
  args?: string[];
  cwd?: string;
}

interface ZmuxLaunchResolution {
  readonly candidate: ShellCandidate | null;
  readonly target: string | null;
  readonly nativeId: string | null;
  readonly tmuxName: string | null;
  readonly serverId: string | null;
  readonly createdAt: number | null;
  readonly notice: string | null;
  readonly failureReason:
    | "command-unavailable"
    | "resolve-timeout"
    | "invalid-protocol"
    | "missing-session"
    | "binding-conflict"
    | null;
}

interface PreparedManagedRetarget {
  readonly process: PtyAdapter.PtyProcess;
  readonly shell: string; // fork-hook: zmux-estate/retarget-shell
  readonly shellLabel: string;
  readonly candidate: ShellCandidate;
  readonly target: string;
  readonly spawnEnv: NodeJS.ProcessEnv;
  readonly activate: (
    onData: (data: string) => void,
    onExit: (event: PtyAdapter.PtyExitEvent) => void,
  ) => void;
  readonly unsubscribeData: () => void;
  readonly unsubscribeExit: () => void;
  readonly dispose: () => void;
  readonly checkAndReserve: Effect.Effect<void, TerminalManagedRetargetError>;
  readonly commit: () => void;
}

type ZmuxSessionMatch = "worktree" | "workspace-main";

const mismatchedZmuxSessionNotice = (
  targetDir: string,
  actualMatch: ZmuxSessionMatch,
  expectedMatch: ZmuxSessionMatch,
): string | null => {
  if (actualMatch === expectedMatch) return null;
  return expectedMatch === "worktree"
    ? `zmux: ${targetDir} resolves the workspace main session, not a worktree (plain shell)` // fork-hook: zmux-estate/session-mismatch-notice
    : `zmux: ${targetDir} resolves a worktree session, not the workspace main session (plain shell)`; // fork-hook: zmux-estate/session-mismatch-notice
};

interface ManagedSessionIdentity {
  readonly target: string;
  readonly candidate: ShellCandidate;
}

interface TerminalStartInput {
  readonly env?: Readonly<Record<string, string>>; // fork-hook: zmux-estate/start-runtime-env
  readonly cwd: string;
  readonly worktreePath?: string | null;
  readonly cols: number;
  readonly rows: number;
}

interface TerminalSessionState {
  threadId: string;
  terminalId: string;
  attachmentId: string | null;
  cwd: string;
  worktreePath: string | null;
  status: TerminalSessionStatus | "suspended";
  restarting: boolean; // fork-hook: zmux-estate/terminal-restarting-state
  pid: number | null;
  history: BoundedTerminalHistory;
  pendingHistoryControlSequence: string;
  pendingProcessEvents: Array<PendingProcessEvent | undefined>;
  pendingProcessEventIndex: number;
  processEventDrainRunning: boolean;
  exitCode: number | null;
  exitSignal: number | null;
  updatedAt: string;
  eventSequence: number;
  inputCount: number;
  cols: number;
  rows: number;
  process: PtyAdapter.PtyProcess | null;
  shell: string | null;
  unsubscribeData: (() => void) | null;
  unsubscribeExit: (() => void) | null;
  hasRunningSubprocess: boolean;
  childCommandLabel: string | null;
  managedSessionTarget: string | null;
  managedSessionIdentity: ManagedSessionIdentity | null;
  managedAttachment: ManagedAttachmentLifecycle;
  managedSuspendFiber: Fiber.Fiber<void, never> | null;
  runtimeEnv: Record<string, string> | null;
  /** Inherited variables the shell must not see, such as an instance secret that did not resolve. */
  runtimeUnsetEnv: ReadonlyArray<string>;
  stopOnSettle: boolean;
  startupError: string | null;
  sessionModeFork: TerminalSessionMode | null; // fork-hook: zmux-estate/session-mode-state
}

interface TerminalGrid {
  readonly cols: number;
  readonly rows: number;
}

/** One client connection attached to a terminal, possibly through several streams. */
interface TerminalViewer {
  streams: number;
  grid: TerminalGrid | null;
  answersQueries: boolean;
  /** Output streams that overflowed and have not resumed; such a viewer misses queries. */
  behindStreams: number;
}

interface PersistHistoryRequest {
  history: BoundedTerminalHistory;
  immediate: boolean;
}

type PendingProcessEvent =
  | { type: "output"; data: string }
  | { type: "exit"; event: PtyAdapter.PtyExitEvent };

type DrainProcessEventAction =
  | { type: "idle" }
  | {
      type: "output";
      threadId: string;
      terminalId: string;
      sequence: number;
      history: BoundedTerminalHistory | null;
      data: string;
    }
  | {
      type: "exit";
      process: PtyAdapter.PtyProcess | null;
      threadId: string;
      terminalId: string;
      sequence: number;
      exitCode: number | null;
      exitSignal: number | null;
    };

interface RetainedManagedSessionIdentity {
  readonly threadId: string;
  readonly terminalId: string;
  readonly attachmentId: string | null;
  readonly cwd: string;
  readonly worktreePath: string | null;
  readonly cols: number;
  readonly rows: number;
  readonly runtimeEnv: Record<string, string> | null;
  readonly managedSessionTarget: string;
  readonly managedSessionIdentity: ManagedSessionIdentity;
  /** Last known before the local zmux client detached; tmux may have changed since. */
  readonly hasRunningSubprocess: boolean;
  /** Last-known child command before detach. */
  readonly childCommandLabel: string | null;
  readonly updatedAt: string;
  readonly eventSequence: number;
  readonly sessionModeFork: TerminalSessionMode | null; // fork-hook: zmux-estate/session-mode-retained
  readonly stopOnSettle: boolean; // fork-hook: zmux-estate/retained-stop-on-settle
}

interface TerminalManagerState {
  sessions: Map<string, TerminalSessionState>;
  retainedManagedSessions: Map<string, RetainedManagedSessionIdentity>;
  killFibers: Map<PtyAdapter.PtyProcess, Fiber.Fiber<void, never>>;
}

type TerminalMetadataChange = {
  readonly type: "changed" | "removed";
  readonly threadId: string;
  readonly terminalId: string;
};

function truncateTerminalWireLabel(value: string): string {
  if (value.length <= MAX_TERMINAL_LABEL_LENGTH) return value;
  return value.slice(0, MAX_TERMINAL_LABEL_LENGTH).replace(/\p{Surrogate}$/u, "");
}

function normalizeChildCommandName(raw: string, platform: NodeJS.Platform): string | null {
  let trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (
    (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
    (trimmed.startsWith("(") && trimmed.endsWith(")"))
  ) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  // Process names and macOS `comm` paths can contain spaces ("Google Chrome").
  const separators = platform === "win32" ? /[\\/]/ : /\//;
  const base = (trimmed.split(separators).at(-1) ?? trimmed).trim();
  const withoutExe =
    platform === "win32" && base.toLowerCase().endsWith(".exe") ? base.slice(0, -4) : base;
  return withoutExe.length > 0 ? withoutExe : null;
}

function terminalWireLabel(session: TerminalSessionState): string {
  if (session.managedSessionTarget) {
    return truncateTerminalWireLabel(session.managedSessionTarget);
  }
  if (session.hasRunningSubprocess && session.childCommandLabel) {
    const trimmed = session.childCommandLabel.trim();
    if (trimmed.length > 0) {
      return truncateTerminalWireLabel(trimmed);
    }
  }
  return truncateTerminalWireLabel(getTerminalLabel(session.terminalId));
}

function managedAttachmentStatus(
  session: TerminalSessionState,
): "attached" | "suspended" | undefined {
  if (!session.managedSessionIdentity) return undefined;
  return session.managedAttachment.phase === "suspended" ||
    session.managedAttachment.phase === "resume-failed"
    ? "suspended"
    : "attached";
}

function publicTerminalStatus(session: TerminalSessionState): TerminalSessionStatus {
  // A replacement in flight is not an exit: the retarget/restart window must
  // never read as a dead session to attaching viewers, or the drawer closes
  // the terminal mid-checkout-move.
  if (session.status === "exited" && session.restarting) return "starting";
  return session.status === "suspended" ? "running" : session.status;
} // fork-hook: zmux-estate/terminal-restarting-public-status

function snapshot(
  session: TerminalSessionState,
  supportsSnapshotSequenceState = false,
): TerminalSessionSnapshot {
  const attachmentStatus = managedAttachmentStatus(session);
  return {
    threadId: session.threadId,
    terminalId: session.terminalId,
    ...(session.attachmentId ? { attachmentId: session.attachmentId } : {}),
    cwd: session.cwd,
    worktreePath: session.worktreePath,
    status: publicTerminalStatus(session), // fork-hook: zmux-estate/terminal-restarting-public-status
    pid: session.pid,
    supportsConditionalWrites: true,
    ...snapshotHistory(session, supportsSnapshotSequenceState),
    exitCode: session.exitCode,
    exitSignal: session.exitSignal,
    label: terminalWireLabel(session),
    updatedAt: session.updatedAt,
    sequence: session.eventSequence,
    cols: session.cols,
    rows: session.rows,
    ...(session.startupError === null ? {} : { error: session.startupError }),
    ...(attachmentStatus ? { attachmentStatus } : {}),
  };
}

function summary(session: TerminalSessionState): TerminalSummary {
  const attachmentStatus = managedAttachmentStatus(session);
  return {
    threadId: session.threadId,
    terminalId: session.terminalId,
    ...(session.attachmentId ? { attachmentId: session.attachmentId } : {}),
    cwd: session.cwd,
    worktreePath: session.worktreePath,
    status: publicTerminalStatus(session), // fork-hook: zmux-estate/terminal-restarting-public-status
    pid: session.pid,
    exitCode: session.exitCode,
    exitSignal: session.exitSignal,
    hasRunningSubprocess: session.hasRunningSubprocess,
    label: terminalWireLabel(session),
    updatedAt: session.updatedAt,
    ...(attachmentStatus ? { attachmentStatus } : {}),
  };
}

function shouldPublishTerminalMetadataEvent(event: TerminalEvent): boolean {
  switch (event.type) {
    case "started":
    case "restarted":
    case "exited":
    case "error":
    case "activity":
      return true;
    // Close and eviction queue removals together with the state change.
    case "closed":
    case "output":
    case "cleared":
      return false;
  }
}

function terminalEventToAttachEvent(event: TerminalEvent): TerminalAttachStreamEvent {
  switch (event.type) {
    case "started":
      return {
        type: "snapshot",
        snapshot: event.snapshot,
      };
    case "output":
    case "exited":
    case "closed":
    case "error":
    case "cleared":
    case "restarted":
    case "activity":
      return event;
  }
}

function isDuplicateAttachSnapshotEvent(
  event: TerminalEvent,
  initialSnapshot: TerminalSessionSnapshot,
) {
  return typeof event.sequence === "number" && typeof initialSnapshot.sequence === "number"
    ? event.sequence <= initialSnapshot.sequence
    : event.type === "started" &&
        event.snapshot.threadId === initialSnapshot.threadId &&
        event.snapshot.terminalId === initialSnapshot.terminalId &&
        event.snapshot.updatedAt <= initialSnapshot.updatedAt;
}

function advanceEventSequence(session: TerminalSessionState): {
  readonly updatedAt: string;
  readonly sequence: number;
} {
  const updatedAt = DateTime.formatIso(DateTime.nowUnsafe());
  session.eventSequence += 1;
  session.updatedAt = updatedAt;
  return { updatedAt, sequence: session.eventSequence };
}

function terminalActivityMark(session: TerminalSessionState): number {
  return session.eventSequence + session.inputCount;
}

interface QuietTerminalSession {
  readonly process: PtyAdapter.PtyProcess | null;
  readonly mark: number;
  readonly processKey: string | null;
  readonly idleSnapshots: number;
}

function cleanupProcessHandles(session: TerminalSessionState): void {
  session.unsubscribeData?.();
  session.unsubscribeData = null;
  session.unsubscribeExit?.();
  session.unsubscribeExit = null;
}

function enqueueProcessEvent(
  session: TerminalSessionState,
  expectedPid: number,
  event: PendingProcessEvent,
): boolean {
  if (!session.process || session.status !== "running" || session.pid !== expectedPid) {
    return false;
  }

  session.pendingProcessEvents.push(event);
  if (session.processEventDrainRunning) {
    return false;
  }

  session.processEventDrainRunning = true;
  return true;
}

function defaultShellResolver(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string {
  if (platform === "win32") {
    return "pwsh.exe";
  }
  return env.SHELL ?? "bash";
}

const normalizeShellCommand = Effect.fn("terminal.normalizeShellCommand")(function* (
  value: string | undefined,
  platform: NodeJS.Platform,
) {
  if (!value) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;

  if (platform === "win32") {
    return trimmed;
  }

  const quoted = /^(['"])(.*?)\1(?:\s|$)/.exec(trimmed);
  if (quoted) return quoted[2] || null;

  if (trimmed.startsWith("/") && /\s/.test(trimmed)) {
    const fs = yield* FileSystem.FileSystem;
    const ends = [...trimmed.matchAll(/\s+/g)].map((match) => match.index);
    // Unquoted paths are ambiguous; prefer the longest existing file over flag syntax.
    for (const end of [trimmed.length, ...ends.reverse()]) {
      const candidate = trimmed.slice(0, end);
      const info = yield* fs
        .stat(candidate)
        .pipe(Effect.catchTags({ PlatformError: () => Effect.succeed(null) }));
      if (info?.type === "File") return candidate;
    }
  }

  return trimmed.split(/\s+(?=-)/)[0]?.replace(/^['"]|['"]$/g, "") || null;
});

function basenameForPlatform(command: string, platform: NodeJS.Platform): string {
  const parts = command
    .split(platform === "win32" ? /[\\/]+/ : /\/+/)
    .filter((part) => part.length > 0);
  return parts.at(-1) ?? command;
}

function joinWindowsPath(...parts: ReadonlyArray<string>): string {
  return parts
    .map((part, index) => {
      if (index === 0) return part.replace(/[\\/]+$/g, "");
      return part.replace(/^[\\/]+|[\\/]+$/g, "");
    })
    .filter((part) => part.length > 0)
    .join("\\");
}

// PowerShell decodes native output with the console code page (often OEM 437), mangling UTF-8.
const POWERSHELL_UTF8_SETUP =
  "[Console]::OutputEncoding = $OutputEncoding = [System.Text.UTF8Encoding]::new()";

function shellCandidateFromCommand(
  command: string | null,
  platform: NodeJS.Platform,
): ShellCandidate | null {
  if (!command || command.length === 0) return null;
  const shellName = basenameForPlatform(command, platform).toLowerCase();
  if (platform === "win32" && (shellName === "pwsh.exe" || shellName === "powershell.exe")) {
    return { shell: command, args: ["-NoLogo", "-NoExit", "-Command", POWERSHELL_UTF8_SETUP] };
  }
  if (platform === "win32" && (shellName === "bash.exe" || shellName === "bash")) {
    return { shell: command, args: ["--login", "-i"] };
  }
  if (platform !== "win32" && shellName === "zsh") {
    return { shell: command, args: ["-o", "nopromptsp"] };
  }
  // Login shells load ~/.bash_profile, matching macOS terminal startup.
  if (platform === "darwin" && shellName === "bash") {
    return { shell: command, args: ["-l"] };
  }
  return { shell: command };
}

function windowsSystemRoot(env: NodeJS.ProcessEnv): string {
  return env.SystemRoot?.trim() || env.windir?.trim() || "C:\\Windows";
}

function windowsPowerShellPath(env: NodeJS.ProcessEnv): string {
  return joinWindowsPath(
    windowsSystemRoot(env),
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
}

function windowsCmdPath(env: NodeJS.ProcessEnv): string {
  return joinWindowsPath(windowsSystemRoot(env), "System32", "cmd.exe");
}

function formatShellCandidate(candidate: ShellCandidate): string {
  if (!candidate.args || candidate.args.length === 0) return candidate.shell;
  return `${candidate.shell} ${candidate.args.join(" ")}`;
}

function uniqueShellCandidates(candidates: Array<ShellCandidate | null>): ShellCandidate[] {
  const seen = new Set<string>();
  const ordered: ShellCandidate[] = [];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const key = formatShellCandidate(candidate);
    if (seen.has(key)) continue;
    seen.add(key);
    ordered.push(candidate);
  }
  return ordered;
}

// Preparation can wait on a stalled filesystem while startup holds the terminal locks.
const withShellPreparationTimeout = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  duration: Duration.Input = SHELL_PREPARATION_TIMEOUT,
) =>
  effect.pipe(
    Effect.interruptible,
    Effect.timeoutOrElse({
      duration,
      orElse: () => Effect.fail(new Cause.TimeoutError("Terminal shell preparation timed out.")),
    }),
  );

const probeShellExecutable = (paths: ReadonlyArray<string>) =>
  Effect.promise(
    (signal) =>
      new Promise<string | undefined>((resolve) => {
        // Keep filesystem checks off the server's libuv pool. Pass paths as data to the probe.
        NodeChildProcess.execFile(
          "/bin/sh",
          [
            "-c",
            'for file do if [ -f "$file" ] && [ -x "$file" ]; then printf "%s" "$file"; exit 0; fi; done; exit 1',
            "terminal-shell-probe",
            ...paths.filter((path) => !path.includes("\0")),
          ],
          { env: {}, signal, killSignal: "SIGKILL" },
          (error, stdout) => resolve(error ? undefined : stdout),
        ).unref();
      }),
  );

const resolveShellCandidates = Effect.fn("terminal.resolveShellCandidates")(function* (
  shellResolver: () => string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  terminalShell: string | undefined,
) {
  // This is an executable path, not a command line; spaces belong to the path.
  const configured = shellCandidateFromCommand(terminalShell?.trim() || null, platform);
  const requested = shellCandidateFromCommand(
    yield* normalizeShellCommand(shellResolver(), platform),
    platform,
  );

  if (platform === "win32") {
    return uniqueShellCandidates([
      configured,
      requested,
      shellCandidateFromCommand("pwsh.exe", platform),
      shellCandidateFromCommand(windowsPowerShellPath(env), platform),
      shellCandidateFromCommand("powershell.exe", platform),
      shellCandidateFromCommand(env.ComSpec ?? null, platform),
      shellCandidateFromCommand(windowsCmdPath(env), platform),
      shellCandidateFromCommand("cmd.exe", platform),
    ]);
  }

  return uniqueShellCandidates([
    configured,
    requested,
    shellCandidateFromCommand(yield* normalizeShellCommand(env.SHELL, platform), platform),
    shellCandidateFromCommand("/bin/zsh", platform),
    shellCandidateFromCommand("/bin/bash", platform),
    shellCandidateFromCommand("/bin/sh", platform),
    shellCandidateFromCommand("zsh", platform),
    shellCandidateFromCommand("bash", platform),
    shellCandidateFromCommand("sh", platform),
  ]);
});

function isRetryableShellSpawnError(error: PtyAdapter.PtySpawnError): boolean {
  const queue: unknown[] = [error];
  const seen = new Set<unknown>();
  const messages: string[] = [];

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || seen.has(current)) {
      continue;
    }
    seen.add(current);

    if (typeof current === "string") {
      messages.push(current);
      continue;
    }

    if (current instanceof Error) {
      messages.push(current.message);
      if (current.cause) {
        queue.push(current.cause);
      }
      continue;
    }

    if (typeof current === "object") {
      const value = current as { message?: unknown; cause?: unknown };
      if (typeof value.message === "string") {
        messages.push(value.message);
      }
      if (value.cause) {
        queue.push(value.cause);
      }
    }
  }

  const message = messages.join(" ").toLowerCase();
  return (
    message.includes("posix_spawnp failed") ||
    message.includes("enoent") ||
    message.includes("not found") ||
    message.includes("file not found") ||
    message.includes("no such file")
  );
}

interface TerminalProcessTableSnapshot {
  readonly childrenByParent: ReadonlyMap<number, ReadonlyArray<number>>;
  readonly commandById: ReadonlyMap<number, string>;
}

// Idles at least four times as long as the last fallback query took, so a slow
// process table never keeps the poll loop busy most of the time.
function subprocessSnapshotPollDelayMs(
  pollIntervalMs: number,
  failureCount: number,
  queryElapsedMs: number,
): number {
  return Math.min(
    Math.max(pollIntervalMs * 2 ** failureCount, queryElapsedMs * 4),
    MAX_SUBPROCESS_POLL_INTERVAL_MS,
  );
}

function parsePosixProcessTable(stdout: string): TerminalProcessTableSnapshot {
  const childrenByParent = new Map<number, number[]>();
  const commandById = new Map<number, string>();
  for (const line of stdout.split(/\r?\n/g)) {
    // The final comm column can contain spaces; only the first two tokens are structural.
    const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    if (!Number.isInteger(pid) || !Number.isInteger(ppid)) continue;
    commandById.set(pid, (match[3] ?? "").trim());
    const children = childrenByParent.get(ppid) ?? [];
    children.push(pid);
    childrenByParent.set(ppid, children);
  }
  return { childrenByParent, commandById };
}

function processTableSnapshotFromProcesses(
  processes: ReadonlyArray<ResourceMonitorProcessTableEntry>,
): TerminalProcessTableSnapshot {
  const childrenByParent = new Map<number, number[]>();
  const commandById = new Map<number, string>();
  for (const process of processes) {
    const { pid, ppid: parentPid, name } = process;
    if (!Number.isInteger(pid) || !Number.isInteger(parentPid)) continue;
    commandById.set(pid, name.trim());
    const children = childrenByParent.get(parentPid) ?? [];
    children.push(pid);
    childrenByParent.set(parentPid, children);
  }
  return { childrenByParent, commandById };
}

// A root with one of these names is still an interactive shell, e.g. after `.bashrc` runs `exec zsh`.
const INTERACTIVE_SHELL_NAMES = new Set([
  "bash",
  "zsh",
  "fish",
  "sh",
  "dash",
  "ksh",
  "mksh",
  "tcsh",
  "csh",
  "nu",
]);

function deriveSubprocessInspectResult(
  snapshot: TerminalProcessTableSnapshot,
  terminalPid: number,
  shell: string | null,
  platform: NodeJS.Platform,
  foregroundProcessGroup?: number | null,
): TerminalSubprocessInspectResult {
  const commandName = (pid: number) =>
    normalizeChildCommandName(snapshot.commandById.get(pid) ?? "", platform);
  const shellName = commandName(terminalPid);
  // `exec <command>` replaces the shell, leaving the command itself as the root.
  const rootIsCommand =
    platform !== "win32" &&
    shell !== null &&
    shellName !== null &&
    shellName !== normalizeChildCommandName(shell, platform) &&
    !INTERACTIVE_SHELL_NAMES.has(shellName.replace(/^-/, ""));
  // Async prompt themes fork childless shell helpers that are not user commands;
  // a foreground job owns the terminal's process group, and an unknown one counts as foreground.
  const childPid = rootIsCommand
    ? terminalPid
    : (snapshot.childrenByParent.get(terminalPid) ?? []).find(
        (pid) =>
          shellName === null ||
          commandName(pid) !== shellName ||
          (snapshot.childrenByParent.get(pid)?.length ?? 0) > 0 ||
          (foregroundProcessGroup !== undefined && foregroundProcessGroup !== terminalPid),
      );
  if (childPid === undefined) {
    return { hasRunningSubprocess: false, childCommand: null, processIds: [] };
  }
  const processIds = new Set<number>([terminalPid]);
  const pending = [terminalPid];
  while (pending.length > 0) {
    const parentPid = pending.pop();
    if (parentPid === undefined) continue;
    for (const pid of snapshot.childrenByParent.get(parentPid) ?? []) {
      if (processIds.has(pid)) continue;
      processIds.add(pid);
      pending.push(pid);
    }
  }
  const normalized = commandName(childPid);
  return {
    hasRunningSubprocess: true,
    childCommand: normalized ? truncateTerminalWireLabel(normalized) : null,
    processIds: [...processIds],
  };
}

// Field 8 of /proc/<pid>/stat is the tty's foreground process group; comm (field 2) may hold spaces or parens.
function parseProcStatForegroundProcessGroup(stat: string): number | null {
  const tpgid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[5]);
  return Number.isInteger(tpgid) ? tpgid : null;
}

const POSIX_PS_ABSOLUTE_PATHS = ["/bin/ps", "/usr/bin/ps"] as const;

// Resolve ps once; bare-name spawns repeatedly probe long PATHs during one-second polling.
const resolvePosixPsCommand = Effect.fn("terminal.resolvePosixPsCommand")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  for (const candidate of POSIX_PS_ABSOLUTE_PATHS) {
    const exists = yield* fileSystem.exists(candidate).pipe(Effect.orElseSucceed(() => false));
    if (exists) return candidate;
  }
  return "ps";
});

const posixProcessTableSnapshot = Effect.fn("terminal.posixProcessTableSnapshot")(function* (
  psCommand: string,
  timeout: Duration.Input,
): Effect.fn.Return<
  TerminalProcessTableSnapshot,
  TerminalSubprocessCheckError,
  ProcessRunner.ProcessRunner
> {
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const result = yield* processRunner
    .run({
      command: psCommand,
      args: ["-eo", "pid=,ppid=,comm="],
      timeout,
      maxOutputBytes: 524_288,
      outputMode: "truncate",
      timeoutBehavior: "timedOutResult",
    })
    .pipe(
      Effect.mapError(
        (cause) =>
          new TerminalSubprocessCheckError({
            cause,
            command: "ps",
          }),
      ),
    );
  if (result.code !== 0 || result.timedOut || result.stdoutTruncated) {
    // Reject partial tables; treating them as authoritative would clear process ids and mark terminals idle.
    return yield* new TerminalSubprocessCheckError({
      command: "ps",
      exitCode: result.code,
      timedOut: result.timedOut,
      stdoutTruncated: result.stdoutTruncated,
    });
  }
  return parsePosixProcessTable(result.stdout);
});

const windowsProcessTableSnapshot = Effect.fn("terminal.windowsProcessTableSnapshot")(function* (
  timeout: Duration.Input,
): Effect.fn.Return<
  TerminalProcessTableSnapshot,
  TerminalSubprocessCheckError,
  ProcessRunner.ProcessRunner
> {
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const powershell = windowsPowerShellPath(yield* HostProcess.Environment);
  const command =
    '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name -ErrorAction Stop | ForEach-Object { Write-Output "$($_.ProcessId)|$($_.ParentProcessId)|$($_.Name)" }';
  const result = yield* processRunner
    .run({
      command: powershell,
      args: ["-NoProfile", "-NonInteractive", "-Command", command],
      timeout,
      maxOutputBytes: 262_144,
      outputMode: "truncate",
      timeoutBehavior: "timedOutResult",
    })
    .pipe(
      Effect.mapError(
        (cause) => new TerminalSubprocessCheckError({ cause, command: "powershell" }),
      ),
    );
  if (result.code !== 0 || result.timedOut || result.stdoutTruncated) {
    return yield* new TerminalSubprocessCheckError({
      command: "powershell",
      exitCode: result.code,
      timedOut: result.timedOut,
      stdoutTruncated: result.stdoutTruncated,
    });
  }
  const processes = result.stdout.split(/\r?\n/g).flatMap((line) => {
    const [pidRaw, ppidRaw, name = ""] = line.trim().split("|", 3);
    const pid = Number(pidRaw);
    const ppid = Number(ppidRaw);
    return Number.isInteger(pid) && pid > 0 && Number.isInteger(ppid) ? [{ pid, ppid, name }] : [];
  });
  return processTableSnapshotFromProcesses(processes);
});

interface TerminalHistoryChunk {
  data: string;
  byteLength: number;
  lineBreaks: number;
}

interface TerminalHistoryPersistenceCursor {
  readonly generation: number;
  readonly offset: number;
  readonly fileBytes: number;
}

function countLineBreaks(data: string): number {
  let lineBreaks = 0;
  for (let index = data.indexOf("\n"); index !== -1; index = data.indexOf("\n", index + 1)) {
    lineBreaks += 1;
  }
  return lineBreaks;
}

export class BoundedTerminalHistory {
  private readonly maxLines: number;
  private readonly maxBytes: number;
  private chunks: Array<TerminalHistoryChunk | undefined> = [];
  private start = 0;
  private byteLength = 0;
  private lineBreaks = 0;
  // Reading the old string's tail on each append can force chunk concatenation.
  private lastCodeUnit: number | undefined;
  // The terminal parser's state at the first retained code unit, which is where a replay starts.
  private sequenceState = TERMINAL_SEQUENCE_GROUND;
  private cachedValue: string | null = "";
  private generation = 0;
  private appendedLength = 0;

  constructor(maxLines: number, initial: string, maxBytes = DEFAULT_HISTORY_BYTE_LIMIT) {
    this.maxLines = maxLines;
    this.maxBytes = maxBytes;
    this.append(initial);
  }

  append(text: string): void {
    if (text.length === 0) return;
    this.appendedLength += text.length;
    this.cachedValue = null;
    if (this.maxBytes <= 0 || this.maxLines <= 0) {
      this.clear();
      if (this.maxBytes > 0 && text.endsWith("\n")) this.appendChunk("\n");
      return;
    }

    let offset = 0;
    const previous = this.chunks.at(-1);
    const lastCode = this.lastCodeUnit;
    const firstCode = text.charCodeAt(0);
    if (
      previous &&
      lastCode !== undefined &&
      lastCode >= 0xd800 &&
      lastCode <= 0xdbff &&
      firstCode >= 0xdc00 &&
      firstCode <= 0xdfff
    ) {
      // Joining a split surrogate changes its UTF-8 size from 3 to 4 bytes.
      // The previous flush may have encoded the lone surrogate as a replacement character.
      this.generation += 1;
      previous.data += text[0];
      previous.byteLength += 1;
      this.byteLength += 1;
      this.lastCodeUnit = firstCode;
      offset = 1;
      this.trim();
    }

    while (offset < text.length) {
      let end = Math.min(offset + MAX_HISTORY_CHUNK_LENGTH, text.length);
      const before = text.charCodeAt(end - 1);
      const after = text.charCodeAt(end);
      if (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) {
        end -= 1;
      }
      const data = text.slice(offset, end);
      // Detach small chunks from large input strings so evicted prefixes can be collected.
      this.appendChunk(
        text.length > MAX_HISTORY_CHUNK_LENGTH
          ? Buffer.from(data, "utf16le").toString("utf16le")
          : data,
      );
      this.trim();
      offset = end;
    }
  }

  private appendChunk(data: string): void {
    const byteLength = Buffer.byteLength(data);
    const lineBreaks = countLineBreaks(data);
    const previous = this.chunks.at(-1);
    if (previous && previous.data.length + data.length <= MAX_HISTORY_CHUNK_LENGTH) {
      previous.data += data;
      previous.byteLength += byteLength;
      previous.lineBreaks += lineBreaks;
    } else {
      this.chunks.push({ data, byteLength, lineBreaks });
    }
    this.byteLength += byteLength;
    this.lineBreaks += lineBreaks;
    this.lastCodeUnit = data.charCodeAt(data.length - 1);
    this.cachedValue = null;
  }

  private discardChunk(): void {
    const first = this.chunks[this.start]!;
    this.sequenceState = terminalSequenceStateAfter(this.sequenceState, first.data);
    this.byteLength -= first.byteLength;
    this.lineBreaks -= first.lineBreaks;
    this.chunks[this.start++] = undefined;
  }

  private trimChunk(offset: number, byteLength: number, lineBreaks: number): void {
    const first = this.chunks[this.start]!;
    if (offset === first.data.length) {
      this.discardChunk();
      return;
    }
    this.sequenceState = terminalSequenceStateAfter(this.sequenceState, first.data, 0, offset);
    first.data = first.data.slice(offset);
    first.byteLength -= byteLength;
    first.lineBreaks -= lineBreaks;
    this.byteLength -= byteLength;
    this.lineBreaks -= lineBreaks;
  }

  private trim(): void {
    const trailingNewline = this.lastCodeUnit === 10;
    let linesToDrop = this.lineBreaks + (trailingNewline ? 0 : 1) - this.maxLines;
    while (linesToDrop > 0) {
      const first = this.chunks[this.start]!;
      if (first.lineBreaks < linesToDrop) {
        linesToDrop -= first.lineBreaks;
        this.discardChunk();
        continue;
      }
      let offset = 0;
      for (let line = 0; line < linesToDrop; line += 1) {
        offset = first.data.indexOf("\n", offset) + 1;
      }
      this.trimChunk(offset, Buffer.byteLength(first.data.slice(0, offset)), linesToDrop);
      linesToDrop = 0;
    }

    while (this.byteLength > this.maxBytes) {
      const first = this.chunks[this.start]!;
      const bytesToDrop = this.byteLength - this.maxBytes;
      if (first.byteLength <= bytesToDrop) {
        this.discardChunk();
        continue;
      }
      if (first.byteLength === first.data.length && first.lineBreaks === 0) {
        this.trimChunk(bytesToDrop, bytesToDrop, 0);
        continue;
      }
      let offset = 0;
      let bytes = 0;
      let lineBreaks = 0;
      while (bytes < bytesToDrop) {
        const codePoint = first.data.codePointAt(offset)!;
        bytes += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
        offset += codePoint <= 0xffff ? 1 : 2;
        if (codePoint === 10) lineBreaks += 1;
      }
      this.trimChunk(offset, bytes, lineBreaks);
    }
    // A cut inside a control sequence would replay the rest of it as text.
    while (this.sequenceState !== TERMINAL_SEQUENCE_GROUND && this.start < this.chunks.length) {
      const first = this.chunks[this.start]!;
      const dropped = first.data.slice(0, terminalSequenceEnd(this.sequenceState, first.data));
      this.trimChunk(dropped.length, Buffer.byteLength(dropped), countLineBreaks(dropped));
    }
    if (
      this.start === this.chunks.length ||
      (this.start > 2_048 && this.start * 2 >= this.chunks.length)
    ) {
      this.chunks = this.chunks.slice(this.start);
      this.start = 0;
      if (this.chunks.length === 0) this.lastCodeUnit = undefined;
    }
  }

  clear(): void {
    this.generation += 1;
    this.appendedLength = 0;
    this.chunks = [];
    this.start = 0;
    this.byteLength = 0;
    this.lineBreaks = 0;
    this.lastCodeUnit = undefined;
    this.sequenceState = TERMINAL_SEQUENCE_GROUND;
    this.cachedValue = "";
  }

  persistenceUpdate(previous?: TerminalHistoryPersistenceCursor) {
    const offset = this.appendedLength;
    let data: string | undefined;
    if (previous?.generation === this.generation) {
      let remaining = offset - previous.offset;
      const tail: string[] = [];
      for (let index = this.chunks.length - 1; remaining > 0 && index >= this.start; index -= 1) {
        const chunk = this.chunks[index]!.data;
        const suffix = chunk.slice(Math.max(0, chunk.length - remaining));
        tail.push(suffix);
        remaining -= suffix.length;
      }
      if (remaining === 0) data = tail.toReversed().join("");
    }
    // Keep the on-disk log bounded while amortizing compaction across new output.
    // Readers already cap the plain-text tail by bytes and lines.
    const append =
      data !== undefined &&
      previous !== undefined &&
      previous.fileBytes + Buffer.byteLength(data) <= this.maxBytes * 2;
    const output = append && data !== undefined ? data : this.value();
    return {
      data: output,
      append,
      cursor: {
        generation: this.generation,
        offset,
        fileBytes: (append ? previous.fileBytes : 0) + Buffer.byteLength(output),
      },
    };
  }

  value(): string {
    if (this.cachedValue !== null) return this.cachedValue;
    this.cachedValue = this.chunks
      .slice(this.start)
      .map((chunk) => chunk!.data)
      .join("");
    return this.cachedValue;
  }
}

// Pop beyond Ghostty's eight-entry Kitty stacks on both screens before clearing
// flags. A 1049 round trip preserves the main cursor, text, and scrollback.
const INHERITED_INPUT_RESET =
  "\u001b[?1049h\u001b[<100u\u001b[=0;1u\u001b[?1049l" +
  "\u001b[?1;9;66;67;1000;1002;1003;1004;1005;1006;1015;2004l" +
  "\u001b[?25;1035;1036h\u001b[<100u\u001b[=0;1u\u001b[>4m";

function neutralizeInheritedHistory(history: string, maxLines: number, maxBytes: number): string {
  // Scan exactly the cold replay window, reserving the entire longest reset so
  // neither the server nor the client can trim away the entry after we choose its exit.
  const resetBytes = history.includes("\u001b")
    ? Buffer.byteLength(INHERITED_INPUT_RESET + "\u001b7\u001b[?1049l")
    : 0;
  history = new BoundedTerminalHistory(
    // The suffix occupies the empty line after a trailing newline, too.
    resetBytes > 0 && history.endsWith("\n") ? maxLines - 1 : maxLines,
    history,
    Math.max(0, maxBytes - resetBytes),
  ).value();
  if (!history.includes("\u001b")) return history;
  // An unconditional 1049 reset restores a stale saved cursor on the main
  // screen. The exit must match the inherited screen's cursor-save behavior.
  let alternateScreen: number | undefined;
  for (const match of history.matchAll(/\u001b(?:\[\?([0-9;]+)([hl])|(c))/gu)) {
    if (match[3]) alternateScreen = undefined;
    for (const parameter of (match[1] ?? "").split(";")) {
      const mode = Number(parameter);
      if (mode === 47 || mode === 1047 || mode === 1049) {
        alternateScreen = match[2] === "h" ? (alternateScreen ?? mode) : undefined;
      }
    }
  }
  // A client may trim away the entry, leaving us on main: save its current
  // cursor before exiting. On alternate this saves only the alternate cursor.
  const leaveAlternateScreen =
    alternateScreen === undefined ? "" : `\u001b7\u001b[?${alternateScreen}l`;
  return history + leaveAlternateScreen + INHERITED_INPUT_RESET;
}

function isCsiFinalByte(codePoint: number): boolean {
  return codePoint >= 0x40 && codePoint <= 0x7e;
}

function isControlSequenceCancel(codePoint: number): boolean {
  return codePoint === 0x18 || codePoint === 0x1a;
}

function shouldStripCsiSequence(body: string, finalByte: string): boolean {
  if (finalByte === "n") {
    return true;
  }
  if (finalByte === "R" && /^[0-9;?]*$/.test(body)) {
    return true;
  }
  if (finalByte === "c" && /^[>=0-9;?]*$/.test(body)) {
    return true;
  }
  // Strip DECRQM/DECRPM query traffic to prevent echoed replies during replay; $ guards preserve setters.
  if ((finalByte === "p" || finalByte === "y") && /^[0-9;?]*\$$/.test(body)) {
    return true;
  }
  // XTVERSION query (>q). DECSCUSR (space-intermediate q) stays.
  if (finalByte === "q" && /^>[0-9;]*$/.test(body)) {
    return true;
  }
  // Kitty keyboard protocol query/reply (?u). Restore-cursor (bare u) stays.
  if (finalByte === "u" && body.startsWith("?")) {
    return true;
  }
  return false;
}

// Strip DECRQSS/XTGETTCAP query traffic; replaying queries triggers fresh replies without visual value.
function shouldStripDcsSequence(content: string): boolean {
  return /^[01]?[$+][qr]/.test(content);
}

// Ghostty reports colours as `rgb:rrrr/gggg/bbbb`; a lone shorter `rgb:` value only sets one.
const LONE_SHORT_RGB_SETTER =
  /^\d+;rgb:(?![\da-f]{4}\/[\da-f]{4}\/[\da-f]{4}$)[\da-f]{1,4}\/[\da-f]{1,4}\/[\da-f]{1,4}$/i;

function shouldStripOscSequence(content: string): boolean {
  return /^(10|11|12);(?:\?|rgb:)/.test(content) && !LONE_SHORT_RGB_SETTER.test(content);
}

// An OSC 4 whose every colour is "?" reports palette entries and sets none. Ghostty skips C0
// controls inside an OSC, runs one that CAN or SUB ends, and reads the pairs past empty fields.
function isOscPaletteQuery(content: string): boolean {
  if (!/^[\0-\x1f]*4/.test(content) || !content.includes("?")) return false;
  const [code, ...pairs] = content
    .replace(/[\0-\x1f]+/g, "")
    .split(";")
    .filter((field) => field !== "");
  return (
    code === "4" && pairs.length > 1 && pairs.every((field, at) => at % 2 === 0 || field === "?")
  );
}

function stripStringTerminator(value: string): string {
  if (value.endsWith("\u001b\\")) {
    return value.slice(0, -2);
  }
  const lastCharacter = value.at(-1);
  if (lastCharacter === "\u0007" || lastCharacter === "\u009c") {
    return value.slice(0, -1);
  }
  return value;
}

interface C1Effect {
  /** ESC form of the sequence the code point starts, or "" when it returns to ground. */
  readonly next: string;
  /** Its 0x9A byte ran DECID, which replies with device attributes. */
  readonly query: boolean;
  /** What replays its visible effect from ground. */
  readonly safe: string;
}

// Outside ground and OSC, libghostty parses a code point's UTF-8 bytes one at a time: 0x80-0x9F
// act as C1 controls, the rest are dropped. Bytes left over after a return to ground print U+FFFD.
function c1Effect(codePoint: number): C1Effect | undefined {
  // A lone surrogate is encoded as U+FFFD, whose bytes are all dropped.
  if (codePoint >= 0xd800 && codePoint <= 0xdfff) return undefined;
  let next: string | undefined;
  let query = false;
  let safe = "";
  for (let shift = codePoint > 0xffff ? 12 : codePoint > 0x7ff ? 6 : 0; shift >= 0; shift -= 6) {
    const byte = 0x80 | ((codePoint >> shift) & 0x3f);
    if (next === "") {
      safe += "\ufffd";
    } else if (next?.startsWith("\u001b]")) {
      next += "\ufffd";
    } else if (byte === 0x9b) {
      next = "\u001b[";
    } else if (byte === 0x9d) {
      next = "\u001b]";
    } else if (byte === 0x90) {
      next = "\u001bP";
    } else if (byte === 0x98 || byte === 0x9e || byte === 0x9f) {
      next = "\u001b_";
    } else if (byte < 0xa0) {
      next = "";
      query = byte === 0x9a;
      // Any other C1 control but ST runs as ESC plus the byte less 0x40.
      safe = query || byte === 0x9c ? "" : `\u001b${String.fromCharCode(byte - 0x40)}`;
    }
  }
  return next === undefined ? undefined : { next, query, safe };
}

// BEL ends only OSC; inside DCS, PM and APC it is payload. Non-ASCII is the reverse: libghostty
// keeps it inside OSC, while a C1 byte in it ends the other strings.
function findStringEnd(
  input: string,
  start: number,
  isOsc: boolean,
): { end: number; c1?: { effect: C1Effect; index: number } } | null {
  for (let index = start; index < input.length; index += 1) {
    const codePoint = input.charCodeAt(index);
    if ((isOsc && codePoint === 0x07) || isControlSequenceCancel(codePoint)) {
      return { end: index + 1 };
    }
    // Like xterm.js, an ESC that does not start ST ends the string and begins the next sequence.
    if (codePoint === 0x1b) {
      if (index + 1 >= input.length) return null;
      return { end: input.charCodeAt(index + 1) === 0x5c ? index + 2 : index };
    }
    if (codePoint >= 0x80 && !isOsc) {
      const fullCodePoint = input.codePointAt(index) ?? codePoint;
      const end = index + (fullCodePoint > 0xffff ? 2 : 1);
      const effect = c1Effect(fullCodePoint);
      if (effect) return { end, c1: { effect, index } };
      index = end - 1;
    }
  }
  return null;
}

function isEscapeIntermediateByte(codePoint: number): boolean {
  return codePoint >= 0x20 && codePoint <= 0x2f;
}

function isEscapeFinalByte(codePoint: number): boolean {
  return codePoint >= 0x30 && codePoint <= 0x7e;
}

function findEscapeSequenceEndIndex(input: string, start: number): number | null {
  let cursor = start;
  while (cursor < input.length && isEscapeIntermediateByte(input.charCodeAt(cursor))) {
    cursor += 1;
  }
  if (cursor >= input.length) {
    return null;
  }
  // A second ESC restarts the sequence, so leave it for the next pass.
  if (input.charCodeAt(cursor) === 0x1b) {
    return cursor;
  }
  return isEscapeFinalByte(input.charCodeAt(cursor)) ? cursor + 1 : start + 1;
}

// libghostty prints UTF-8 C1 code points (U+0080-U+009F) as text, so only ESC starts a sequence.
const HISTORY_SEQUENCE_START = /\u001b/;
const NEXT_HISTORY_SEQUENCE_START = new RegExp(HISTORY_SEQUENCE_START.source, "g");

// Clients keep this much output and drop a sequence their trim cuts through, so none of them
// could replay a longer string or CSI whole.
const MAX_HELD_SEQUENCE_LENGTH = DEFAULT_MAX_TERMINAL_BUFFER_BYTES;
// ESC and four intermediates: libghostty ignores every intermediate past the fourth.
const MAX_HELD_ESCAPE_LENGTH = 5;
// Leads the held text of a string or CSI that outgrew its limit and stays out of history. Only its
// introducer is still held, with a final ESC or high surrogate that may begin its end. Other held
// text starts with ESC.
const OVERSIZED_SEQUENCE = "\u0018";
// Stands in for the ESC of an oversized sequence, which ended any string history left open.
const STRING_TERMINATOR = "\u001b\\";

// Bound the unfinished sequence in snapshots so it cannot push history out of the client's budget.
const MAX_SNAPSHOT_SEQUENCE_LENGTH = 4_096;

// History leaves out the sequence the terminal is still inside. A client that starts from a
// snapshot needs it, or it prints the rest of the sequence as text.
function unfinishedSequenceReplay(held: string): string {
  if (held.startsWith(OVERSIZED_SEQUENCE)) return held.slice(1);
  if (held.length <= MAX_SNAPSHOT_SEQUENCE_LENGTH) return held;
  const introducer = held.slice(0, 2);
  const tail = /[\u001b\ud800-\udbff]$/.exec(held)?.[0] ?? "";
  if (introducer === "\u001b[") {
    // The scanner has already handled bytes that end a CSI. Only intermediates, parameters,
    // and executed non-NUL controls affect its replay.
    const body = held
      .slice(2, held.length - tail.length)
      .replace(/[^\x01-\x0f\x20-\x3f]+/g, "")
      .replace(/\r{2,}/g, "\r");
    const budget = MAX_SNAPSHOT_SEQUENCE_LENGTH - introducer.length - tail.length;
    if (body.length <= budget) return introducer + body + tail;
    // Controls execute as they arrive, independently of the parameters dispatched at the end.
    const parameters = body.replace(/[^\x20-\x3f]+/g, "");
    const replayParameters = parameters.length <= budget ? parameters : "";
    const controls = body.replace(/[^\x01-\x0f]+/g, "");
    const controlsToSkip = Math.max(0, controls.length - (budget - replayParameters.length));
    return introducer + replayParameters + controls.slice(controlsToSkip) + tail;
  }
  return introducer + tail;
}

function snapshotHistory(session: TerminalSessionState, supportsSnapshotSequenceState: boolean) {
  const history = session.history.value();
  const held = session.pendingHistoryControlSequence;
  const oversized = held.startsWith(OVERSIZED_SEQUENCE);
  // A long CSI compacts into a faithful replay, so only strings and oversized prefixes are omitted.
  if (
    !supportsSnapshotSequenceState ||
    (!oversized && (held.length <= MAX_SNAPSHOT_SEQUENCE_LENGTH || held.startsWith("\u001b[")))
  ) {
    return { history: history + unfinishedSequenceReplay(held) };
  }
  const state = terminalSequenceStateAfter(TERMINAL_SEQUENCE_GROUND, held, oversized ? 1 : 0);
  // The omitted prefix's ESC may also have ended the preceding string in history.
  const closedHistory =
    terminalSequenceStateAfter(TERMINAL_SEQUENCE_GROUND, history) === TERMINAL_SEQUENCE_GROUND
      ? history
      : history + STRING_TERMINATOR;
  return state === TERMINAL_SEQUENCE_GROUND
    ? { history: closedHistory }
    : { history: closedHistory, historySequenceState: state };
}

export function sanitizeTerminalHistoryChunk(
  pendingControlSequence: string,
  data: string,
): { visibleText: string; pendingControlSequence: string } {
  if (pendingControlSequence.length === 0 && !HISTORY_SEQUENCE_START.test(data)) {
    return { visibleText: data, pendingControlSequence: "" };
  }

  const resumesOversized = pendingControlSequence.startsWith(OVERSIZED_SEQUENCE);
  const held = resumesOversized ? pendingControlSequence.slice(1) : pendingControlSequence;
  const input = `${held}${data}`;
  // Only the held text's final code unit, an ESC or a high surrogate, can begin an end split
  // across chunks.
  const pendingScanStart = Math.max(0, held.length - 1);
  let visibleText = "";
  let index = 0;
  // Set when a C1 code point began the sequence at `index`: the ESC form that stands in for it.
  let c1Introducer = "";

  const append = (value: string) => {
    visibleText += value;
  };

  while (index < input.length) {
    const codePoint = input.charCodeAt(index);

    if (c1Introducer.length > 0 || codePoint === 0x1b) {
      // Empty for a sequence the input introduces itself, which starts with ESC at `index`.
      const prefix = c1Introducer;
      c1Introducer = "";
      const oversized = resumesOversized && index === 0;
      const contentStart = prefix.length > 0 ? index : index + 2;
      const nextCodePoint = (prefix || input).charCodeAt(prefix.length > 0 ? 1 : index + 1);
      if (Number.isNaN(nextCodePoint)) {
        return { visibleText, pendingControlSequence: input.slice(index) };
      }

      if (nextCodePoint === 0x5b) {
        // A held CSI has not ended, so only its last code unit is scanned again.
        let cursor = index === 0 ? Math.max(contentStart, pendingScanStart) : contentStart;
        // Inside a CSI Ghostty executes 0x00-0x0F and ignores DEL and 0x10-0x1F, which it would
        // print in ground state. None join the parameters; only executed ones survive a strip.
        const executedControls = () =>
          input.slice(contentStart, cursor).replace(/[^\x00-\x0f]+/g, "");
        while (cursor < input.length) {
          const cursorCodePoint = input.charCodeAt(cursor);
          const cancelled = isControlSequenceCancel(cursorCodePoint);
          if (cancelled || isCsiFinalByte(cursorCodePoint)) {
            const body = input.slice(contentStart, cursor).replace(/[^\x20-\x7e]+/g, "");
            if (!oversized && (cancelled || !shouldStripCsiSequence(body, input[cursor] ?? ""))) {
              append(prefix + input.slice(index, cursor + 1));
            } else {
              append(executedControls());
            }
            index = cursor + 1;
            break;
          }
          if (cursorCodePoint >= 0x80) {
            const fullCodePoint = input.codePointAt(cursor) ?? cursorCodePoint;
            const end = cursor + (fullCodePoint > 0xffff ? 2 : 1);
            const c1 = c1Effect(fullCodePoint);
            if (c1) {
              // The CSI ends here undispatched, so it is kept only when the terminal is back in
              // ground with nothing to answer.
              if (!oversized && c1.next.length === 0 && !c1.query) {
                append(prefix + input.slice(index, end));
              } else {
                append(executedControls() + c1.safe);
              }
              c1Introducer = c1.next;
              index = end;
              break;
            }
            cursor = end;
            continue;
          }
          // An ESC abandons the CSI and starts the next sequence, which may be stripped.
          if (cursorCodePoint === 0x1b) {
            append(executedControls());
            index = cursor;
            break;
          }
          cursor += 1;
        }
        if (cursor >= input.length) {
          const unfinished = prefix + input.slice(index);
          if (oversized || unfinished.length > MAX_HELD_SEQUENCE_LENGTH) {
            // The terminal has run these controls already, so history takes them as they come.
            append((oversized ? "" : STRING_TERMINATOR) + executedControls());
            const endStart = /[\ud800-\udbff]$/.exec(unfinished)?.[0] ?? "";
            return {
              visibleText,
              pendingControlSequence: `${OVERSIZED_SEQUENCE}\u001b[${endStart}`,
            };
          }
          return { visibleText, pendingControlSequence: unfinished };
        }
        continue;
      }

      if (
        nextCodePoint === 0x5d ||
        nextCodePoint === 0x50 ||
        nextCodePoint === 0x5e ||
        nextCodePoint === 0x5f
      ) {
        const stringEnd = findStringEnd(
          input,
          Math.max(contentStart, pendingScanStart),
          nextCodePoint === 0x5d,
        );
        if (stringEnd === null) {
          const unfinished = prefix + input.slice(index);
          if (oversized || unfinished.length > MAX_HELD_SEQUENCE_LENGTH) {
            append(oversized ? "" : STRING_TERMINATOR);
            const endStart = /[\u001b\ud800-\udbff]$/.exec(unfinished)?.[0] ?? "";
            return {
              visibleText,
              pendingControlSequence: OVERSIZED_SEQUENCE + unfinished.slice(0, 2) + endStart,
            };
          }
          return { visibleText, pendingControlSequence: unfinished };
        }
        const { end, c1 } = stringEnd;
        const content = stripStringTerminator(
          prefix.slice(2) + input.slice(contentStart, c1?.index ?? end),
        );
        // ST ends what the query's ESC cut short and leaves ground state, as the query does when it
        // has its own terminator. Without one, the query ends at the next ESC, which history may
        // strip, so ST would not replay the same and the query stays.
        if (
          !oversized &&
          nextCodePoint === 0x5d &&
          isOscPaletteQuery(content) &&
          /[\x07\x18\x1a]$|\x1b\\$/.test(input.slice(index, end))
        ) {
          append("\u001b\\");
          index = end;
          continue;
        }
        const strip =
          oversized ||
          (nextCodePoint === 0x5d && shouldStripOscSequence(content)) ||
          (nextCodePoint === 0x50 && shouldStripDcsSequence(content));
        if (c1 === undefined || (!strip && c1.effect.next.length === 0 && !c1.effect.query)) {
          if (!strip) {
            append(prefix + input.slice(index, end));
          }
        } else {
          // ST stands in for a code point that cannot be replayed as it came.
          const closed = strip ? "" : `${prefix}${input.slice(index, c1.index)}\u009c`;
          append(closed + c1.effect.safe);
          c1Introducer = c1.effect.next;
        }
        index = end;
        continue;
      }

      const escapeSequenceEndIndex = findEscapeSequenceEndIndex(input, index + 1);
      if (escapeSequenceEndIndex === null) {
        return {
          visibleText,
          pendingControlSequence: input.slice(index, index + MAX_HELD_ESCAPE_LENGTH),
        };
      }
      // ESC Z (DECID) is the legacy primary device attributes query.
      if (nextCodePoint !== 0x5a) {
        append(input.slice(index, escapeSequenceEndIndex));
      }
      index = escapeSequenceEndIndex;
      continue;
    }

    // One slice per printable run: every chunk of coloured output reaches this loop.
    NEXT_HISTORY_SEQUENCE_START.lastIndex = index + 1;
    const nextSequenceStart = NEXT_HISTORY_SEQUENCE_START.exec(input)?.index ?? input.length;
    append(input.slice(index, nextSequenceStart));
    index = nextSequenceStart;
  }

  return { visibleText, pendingControlSequence: c1Introducer };
}

function legacySafeThreadId(threadId: string): string {
  return threadId.replace(/[^a-zA-Z0-9._-]/g, "_");
}

function encodedHistoryThreadPart(threadId: string): string {
  return `terminal_${Base64Url.encode(threadId)}`;
}

function hashId(id: string): string {
  return NodeCrypto.createHash("sha256").update(id).digest("base64url");
}

// "." is outside the base64url alphabet, so a hashed name can never collide with an encoded one.
function hashedHistoryThreadPart(threadId: string): string {
  return `terminal_sha256.${hashId(threadId)}`;
}

function joinHistoryFileName(threadPart: string, terminalPart: string | null): string {
  return terminalPart === null ? `${threadPart}.log` : `${threadPart}_${terminalPart}.log`;
}

function toSessionKey(threadId: string, terminalId: string, attachmentId?: string | null): string {
  return JSON.stringify([threadId, terminalId, attachmentId ?? null]);
}
const SessionKey = Schema.Tuple([Schema.String, Schema.String, Schema.NullOr(Schema.String)]); // fork-hook: zmux-estate/persist-history-key
const decodeSessionKey = Schema.decodeOption(Schema.fromJsonString(SessionKey)); // fork-hook: zmux-estate/persist-history-key

function shouldExcludeTerminalEnvKey(key: string): boolean {
  const normalizedKey = key.toUpperCase();
  if (normalizedKey.startsWith("T3CODE_")) {
    return true;
  }
  if (normalizedKey.startsWith("VITE_")) {
    return true;
  }
  if (isInheritedTmuxEnvKey(normalizedKey)) {
    return true;
  }
  return TERMINAL_ENV_BLOCKLIST.has(normalizedKey);
}

// Unset names are applied as a set (case-insensitively on Windows), so order and duplicates
// must not count as a change to the shell environment.
function normalizedRuntimeUnsetEnv(
  unsetEnv: ReadonlyArray<string> | undefined,
  platform: NodeJS.Platform,
): ReadonlyArray<string> {
  if (!unsetEnv || unsetEnv.length === 0) return [];
  const names = unsetEnv.map((name) => (platform === "win32" ? name.toUpperCase() : name));
  return [...new Set(names)].toSorted();
}

function createTerminalSpawnEnv(
  baseEnv: NodeJS.ProcessEnv,
  runtimeEnv: Record<string, string> | null | undefined,
  runtimeUnsetEnv: ReadonlyArray<string>,
  platform: NodeJS.Platform,
  home: string,
  threadId: string,
): NodeJS.ProcessEnv {
  const envName = (key: string) => (platform === "win32" ? key.toUpperCase() : key);
  const unset = new Set(runtimeUnsetEnv.map(envName));
  const spawnEnv: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    if (shouldExcludeTerminalEnvKey(key)) continue;
    if (unset.has(envName(key))) continue;
    if (platform === "win32") {
      const normalizedKey = key.toUpperCase();
      if (normalizedKey === "TERM_PROGRAM" || normalizedKey === "TERM_PROGRAM_VERSION") continue;
    }
    spawnEnv[key] = value;
  }
  // The server inherits its launcher's identity (e.g. Apple_Terminal); shells
  // and tools inside the integrated terminal should see T3 Code instead.
  spawnEnv.TERM_PROGRAM = "t3code";
  spawnEnv.TERM_PROGRAM_VERSION = packageJson.version;
  if (runtimeEnv) {
    for (const [key, value] of Object.entries(runtimeEnv)) {
      const existingKey =
        platform === "win32"
          ? Object.keys(spawnEnv).find((candidate) => candidate.toLowerCase() === key.toLowerCase())
          : undefined;
      spawnEnv[existingKey ?? key] = expandHomeVariable(
        platform === "win32" ? key.toUpperCase() : key,
        value,
        home,
      );
    }
  }
  spawnEnv[PortScanner.AGENT_THREAD_ENV] = threadId;
  if (!spawnEnv.COLORTERM && runtimeEnv?.COLORTERM === undefined) {
    spawnEnv.COLORTERM = "truecolor";
  }
  // fish 4.1+ can wait 10s at startup for a DA1 reply before a renderer can answer.
  // Skip the query unless the user or provider already chose `query-term` or `no-query-term`.
  const fishFeaturesKey =
    platform === "win32"
      ? (Object.keys(spawnEnv).find((candidate) => candidate.toLowerCase() === "fish_features") ??
        "fish_features")
      : "fish_features";
  const fishFeatures = spawnEnv[fishFeaturesKey];
  if (!fishFeatures?.includes("query-term")) {
    spawnEnv[fishFeaturesKey] = fishFeatures ? `${fishFeatures},no-query-term` : "no-query-term";
  }
  return stripAppImageRuntimeEnv(spawnEnv);
}

interface LaunchEnvironmentUnset {
  readonly unsetEnv?: ReadonlyArray<string>;
}

function normalizedRuntimeEnv(
  env: Record<string, string> | undefined,
): Record<string, string> | null {
  if (!env) return null;
  const entries = Object.entries(env);
  if (entries.length === 0) return null;
  return Object.fromEntries(entries.toSorted(([left], [right]) => left.localeCompare(right)));
}

interface TerminalManagerOptions {
  logsDir: string;
  historyLineLimit?: number;
  historyByteLimit?: number;
  ptyAdapter: PtyAdapter.PtyAdapter["Service"];
  shellResolver?: () => string;
  env?: NodeJS.ProcessEnv;
  managedBinaryCacheDir?: string;
  managedBinaryToolsDir?: string;
  subprocessInspector?: TerminalSubprocessInspector;
  processTable?: Effect.Effect<
    ReadonlyArray<ResourceMonitorProcessTableEntry>,
    TerminalSubprocessCheckError
  >;
  foregroundProcessGroup?: (terminalPid: number) => Effect.Effect<number | null>;
  canonicalInput?: (process: PtyAdapter.PtyProcess) => Effect.Effect<boolean | undefined>;
  subprocessPollIntervalMs?: number;
  processKillGraceMs?: number;
  managedAttachmentSuspendGraceMs?: number;
  managedAttachmentFirstAttachDeadlineMs?: number;
  managedRetargetReadyDeadline?: Effect.Effect<void>;
  managedRetargetCommitBarrier?: Effect.Effect<void>;
  managedRetargetAdoptionBarrier?: Effect.Effect<void>;
  maxRetainedInactiveSessions?: number;
  registerTerminalProcesses?: (input: {
    readonly threadId: string;
    readonly terminalId: string;
    readonly processIds: ReadonlyArray<number>;
  }) => Effect.Effect<void>;
  unregisterTerminal?: (input: {
    readonly threadId: string;
    readonly terminalId: string;
  }) => Effect.Effect<void>;
  resolveProviderInstanceEnvironment?: (
    providerInstanceId: string,
    env: Record<string, string> | undefined,
  ) => Effect.Effect<
    ProviderInstanceTerminalEnvironment,
    TerminalProviderInstanceNotFoundError | TerminalProviderEnvironmentError
  >;
  terminalSessionMode?: Effect.Effect<TerminalSessionMode>;
  ensureZmuxSession?: ZmuxSessionBinder.ZmuxSessionBinder["Service"]["ensure"];
  resolveOnlyForSettledThread?: (threadId: string) => Effect.Effect<boolean>; // fork-hook: zmux-estate/settled-lane-guard-option-type
}

interface ProviderInstanceTerminalEnvironment {
  readonly env: Record<string, string>;
  /**
   * Names the instance sets from a secret reference. Terminals are not given secret values, and
   * the host's value of the same name must not stand in for the instance's, so they are unset.
   */
  readonly unset: ReadonlyArray<string>;
}

export const resolveProviderInstanceTerminalEnvironment = Effect.fn(
  "terminal.resolveProviderInstanceTerminalEnvironment",
)(function* (input: {
  readonly deriveProviderInstanceConfigMap: typeof deriveProviderInstanceConfigMap;
  readonly serverSettings: ServerSettings.ServerSettingsService["Service"];
  readonly path: Path.Path;
  readonly rawProviderInstanceId: string;
  readonly env: Record<string, string> | undefined;
}) {
  const providerInstanceId = ProviderInstanceId.make(input.rawProviderInstanceId);
  const settings = yield* input.serverSettings.getSettings.pipe(
    Effect.mapError((cause) => new TerminalProviderEnvironmentError({ providerInstanceId, cause })),
  );
  const instance = input.deriveProviderInstanceConfigMap(settings)[providerInstanceId];
  if (instance === undefined) {
    return yield* new TerminalProviderInstanceNotFoundError({ providerInstanceId });
  }

  let resolved = yield* mergeProviderInstanceEnvironment(
    instance.environment,
    instance.driver,
    input.env ?? {},
  ); // fork-hook: upstream-fixes/provider-instance-environment
  if (instance.driver === "codex") {
    const config = decodeCodexSettings(instance.config ?? {});
    if (Option.isSome(config)) {
      const layout = yield* resolveCodexHomeLayout(config.value).pipe(
        Effect.provideService(Path.Path, input.path),
      );
      if (layout.effectiveHomePath)
        resolved = { ...resolved, CODEX_HOME: layout.effectiveHomePath };
    }
  } else if (instance.driver === "claudeAgent") {
    const config = decodeClaudeSettings(instance.config ?? {});
    if (Option.isSome(config)) {
      resolved = yield* makeClaudeEnvironment(config.value, resolved).pipe(
        Effect.provideService(Path.Path, input.path),
      );
    }
  }

  return {
    env: Object.fromEntries(
      Object.entries(resolved).filter((entry): entry is [string, string] => entry[1] !== undefined),
    ),
    unset: (instance.environment ?? []).flatMap((variable) =>
      typeof variable.value === "string" ? [] : [variable.name],
    ),
  } satisfies ProviderInstanceTerminalEnvironment;
});

/** @public */
export const make = Effect.fn("TerminalManager.make")(function* (
  deriveConfigMap: typeof deriveProviderInstanceConfigMap,
) {
  const { terminalLogsDir, providerStatusCacheDir, baseDir } = yield* ServerConfig.ServerConfig;
  const ptyAdapter = yield* PtyAdapter.PtyAdapter;
  const portDiscovery = yield* PortScanner.PortDiscovery;
  const nativeTelemetry = yield* NativeTelemetryClient.NativeTelemetryClient;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const path = yield* Path.Path;
  const resolveProviderInstanceEnvironment = Effect.fn(
    "terminal.resolveProviderInstanceEnvironment",
  )((rawProviderInstanceId: string, env: Record<string, string> | undefined) =>
    resolveProviderInstanceTerminalEnvironment({
      deriveProviderInstanceConfigMap: deriveConfigMap,
      serverSettings,
      path,
      rawProviderInstanceId,
      env,
    }),
  );
  const zmuxSessionBinder = yield* ZmuxSessionBinder.ZmuxSessionBinder;
  const settledLaneAttachGuard = yield* SettledLaneAttachGuard; // fork-hook: zmux-estate/settled-lane-attach-guard-make
  return yield* makeWithOptions({
    logsDir: terminalLogsDir,
    ptyAdapter,
    processTable: nativeTelemetry.processTable.pipe(
      Effect.mapError(
        (cause) => new TerminalSubprocessCheckError({ cause, command: "resource-monitor" }),
      ),
    ),
    managedBinaryCacheDir: providerStatusCacheDir,
    managedBinaryToolsDir: path.join(baseDir, "tools"),
    registerTerminalProcesses: portDiscovery.registerTerminalProcesses,
    unregisterTerminal: portDiscovery.unregisterTerminal,
    resolveProviderInstanceEnvironment,
    terminalSessionMode: serverSettings.getSettings.pipe(
      Effect.map((settings) => settings.terminalSessionMode),
      Effect.orElseSucceed(() => "shell" as const),
    ),
    ensureZmuxSession: zmuxSessionBinder.ensure,
    resolveOnlyForSettledThread: settledLaneAttachGuard.isSettledThread, // fork-hook: zmux-estate/settled-lane-attach-guard-option
  });
});

export const makeWithOptions = Effect.fn("TerminalManager.makeWithOptions")(function* (
  options: TerminalManagerOptions,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const context = yield* Effect.context<never>();
  const runFork = Effect.runForkWith(context);

  const logsDir = options.logsDir;
  const historyLineLimit = options.historyLineLimit ?? DEFAULT_HISTORY_LINE_LIMIT;
  const historyByteLimit = options.historyByteLimit ?? DEFAULT_HISTORY_BYTE_LIMIT;
  const platform = yield* HostProcess.Platform;
  const architecture = yield* HostProcess.Architecture;
  const agentScope = yield* AgentScope;
  const resolveExecutable = yield* SpawnExecutableResolution;
  // Inherit the full environment minus createTerminalSpawnEnv's blocklist; allowlists silently drop user tooling variables.
  const baseEnv = options.env ?? process.env;
  const shellResolver = options.shellResolver ?? (() => defaultShellResolver(platform, baseEnv));
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const resolveLaunchInputEnvironment = Effect.fn("terminal.resolveLaunchInputEnvironment")(
    function* <Input extends TerminalOpenInput | TerminalAttachInput>(
      input: Input,
    ): Effect.fn.Return<
      Input & LaunchEnvironmentUnset,
      TerminalProviderInstanceNotFoundError | TerminalProviderEnvironmentError
    > {
      if (input.providerInstanceId === undefined) return input;
      const resolver = options.resolveProviderInstanceEnvironment;
      if (resolver === undefined) {
        return yield* new TerminalProviderInstanceNotFoundError({
          providerInstanceId: ProviderInstanceId.make(input.providerInstanceId),
        });
      }
      const { env, unset } = yield* resolver(input.providerInstanceId, input.env);
      const resolved: Input = { ...input, env };
      return Object.assign(resolved, { unsetEnv: unset });
    },
  );
  // Share one process table per poll; per-terminal scans can exhaust PIDs on busy hosts.
  // Timed on success and failure so the poll loop can pace the next query.
  const posixPsCommand = platform === "win32" ? undefined : yield* resolvePosixPsCommand();
  const fallbackProcessTableSnapshot = (timeout: Duration.Input) =>
    (posixPsCommand === undefined
      ? windowsProcessTableSnapshot(timeout)
      : posixProcessTableSnapshot(posixPsCommand, timeout)
    ).pipe(
      Effect.provideService(ProcessRunner.ProcessRunner, processRunner),
      Effect.result,
      Effect.timed,
      Effect.map(([elapsed, snapshot]) => ({
        snapshot,
        queryElapsedMs: Duration.toMillis(elapsed),
      })),
    );
  // `fallbackTimeout` only bounds the ps/WMI fallback; a native process table
  // or custom inspector is unaffected.
  const fetchProcessTableSnapshot = (
    fallbackTimeout: Duration.Input,
  ): Effect.Effect<{
    readonly snapshot: Result.Result<TerminalProcessTableSnapshot, TerminalSubprocessCheckError>;
    readonly snapshotSucceeded: boolean;
    readonly queryElapsedMs: number;
  }> =>
    options.processTable
      ? options.processTable.pipe(
          Effect.map((entries) => ({
            snapshot: Result.succeed(processTableSnapshotFromProcesses(entries)),
            snapshotSucceeded: true,
            queryElapsedMs: 0,
          })),
          Effect.catch(() =>
            fallbackProcessTableSnapshot(fallbackTimeout).pipe(
              Effect.map((fallback) => ({ ...fallback, snapshotSucceeded: false })),
            ),
          ),
        )
      : fallbackProcessTableSnapshot(fallbackTimeout).pipe(
          Effect.map((fallback) => ({
            ...fallback,
            snapshotSucceeded: Result.isSuccess(fallback.snapshot),
          })),
        );
  const foregroundProcessGroup =
    options.foregroundProcessGroup ??
    ((terminalPid: number) =>
      platform === "linux"
        ? fileSystem.readFileString(`/proc/${terminalPid}/stat`).pipe(
            Effect.map(parseProcStatForegroundProcessGroup),
            Effect.orElseSucceed(() => null),
          )
        : processRunner
            .run({
              command: posixPsCommand ?? "ps",
              args: ["-o", "tpgid=", "-p", String(terminalPid)],
              timeout: CLOSE_IDLE_QUERY_TIMEOUT.posix,
              timeoutBehavior: "timedOutResult",
            })
            .pipe(
              Effect.map((result) => {
                const tpgid = Number(result.stdout.trim());
                return result.code === 0 && !result.timedOut && Number.isInteger(tpgid) && tpgid > 0
                  ? tpgid
                  : null;
              }),
              Effect.orElseSucceed(() => null),
            ));
  // Whether the kernel still line-buffers the terminal's input, which no PTY library reports.
  const canonicalInput =
    options.canonicalInput ??
    ((process: PtyAdapter.PtyProcess) =>
      process.device === undefined
        ? Effect.undefined
        : processRunner
            .run({
              command: "stty",
              args: [platform === "linux" ? "-F" : "-f", process.device, "-a"],
              timeout: CLOSE_IDLE_QUERY_TIMEOUT.posix,
              timeoutBehavior: "timedOutResult",
            })
            .pipe(
              Effect.map((result) => {
                const flags =
                  result.code === 0 && !result.timedOut ? result.stdout.split(/[\s;]+/) : [];
                return flags.includes("-icanon")
                  ? false
                  : flags.includes("icanon")
                    ? true
                    : undefined;
              }),
              Effect.orElseSucceed(() => undefined),
            ));
  const customSubprocessInspector = options.subprocessInspector;
  const acquireSubprocessInspector = (
    fallbackTimeout: Duration.Input,
  ): Effect.Effect<{
    readonly inspector: Result.Result<TerminalSubprocessInspector, TerminalSubprocessCheckError>;
    readonly snapshotSucceeded: boolean;
    readonly queryElapsedMs: number;
  }> =>
    customSubprocessInspector !== undefined
      ? Effect.succeed({
          inspector: Result.succeed(customSubprocessInspector),
          snapshotSucceeded: true,
          queryElapsedMs: 0,
        })
      : Effect.map(
          fetchProcessTableSnapshot(fallbackTimeout),
          ({ snapshot, snapshotSucceeded, queryElapsedMs }) => ({
            inspector: Result.map(
              snapshot,
              (table): TerminalSubprocessInspector =>
                (terminalPid, shell) => {
                  const result = deriveSubprocessInspectResult(table, terminalPid, shell, platform);
                  // Only shell-named childless children are ambiguous; read the foreground group for those alone.
                  if (
                    result.hasRunningSubprocess ||
                    platform === "win32" ||
                    (table.childrenByParent.get(terminalPid)?.length ?? 0) === 0
                  ) {
                    return Effect.succeed(result);
                  }
                  return Effect.map(foregroundProcessGroup(terminalPid), (group) =>
                    deriveSubprocessInspectResult(table, terminalPid, shell, platform, group),
                  );
                },
            ),
            snapshotSucceeded,
            queryElapsedMs,
          }),
        );
  const subprocessPollIntervalMs =
    options.subprocessPollIntervalMs ?? DEFAULT_SUBPROCESS_POLL_INTERVAL_MS;
  const processKillGraceMs = options.processKillGraceMs ?? DEFAULT_PROCESS_KILL_GRACE_MS;
  const managedAttachmentSuspendGraceMs = Math.max(
    1,
    options.managedAttachmentSuspendGraceMs ?? DEFAULT_MANAGED_ATTACHMENT_SUSPEND_GRACE_MS,
  );
  const managedAttachmentFirstAttachDeadlineMs = Math.max(
    managedAttachmentSuspendGraceMs,
    options.managedAttachmentFirstAttachDeadlineMs ??
      DEFAULT_MANAGED_ATTACHMENT_FIRST_ATTACH_DEADLINE_MS,
  );
  const managedRetargetReadyDeadline =
    options.managedRetargetReadyDeadline ?? Effect.sleep(DEFAULT_ZMUX_ATTACH_READY_TIMEOUT_MS);
  const managedRetargetCommitBarrier = options.managedRetargetCommitBarrier ?? Effect.void;
  const managedRetargetAdoptionBarrier = options.managedRetargetAdoptionBarrier ?? Effect.void;
  const maxRetainedInactiveSessions = Math.max(
    0,
    options.maxRetainedInactiveSessions ?? DEFAULT_MAX_RETAINED_INACTIVE_SESSIONS,
  );
  const registerTerminalProcesses = options.registerTerminalProcesses ?? (() => Effect.void);
  const unregisterTerminal = options.unregisterTerminal ?? (() => Effect.void);
  const terminalSessionMode = options.terminalSessionMode ?? Effect.succeed("shell" as const);
  const sessionModeFor = (session: TerminalSessionState) =>
    terminalModeForSessionFork(session.sessionModeFork, terminalSessionMode); // fork-hook: zmux-estate/settle-hook-shell-mode

  const resolveZmuxSession = Effect.fn("terminal.resolveZmuxSession")(function* (
    targetDir: string,
    expectedMatch: ZmuxSessionMatch,
    env: NodeJS.ProcessEnv,
  ) {
    const result = yield* Effect.result(
      processRunner.run({
        command: "zmux",
        args: ["session", "resolve", "--cwd", targetDir, "--json"],
        cwd: targetDir,
        env: stripInheritedTmuxEnv(env),
        timeout: ZMUX_RESOLVE_TIMEOUT,
        maxOutputBytes: ZMUX_RESOLVE_MAX_OUTPUT_BYTES,
        outputMode: "truncate",
        timeoutBehavior: "timedOutResult",
      }),
    );
    if (result._tag === "Failure") {
      return {
        candidate: null,
        target: null,
        nativeId: null,
        tmuxName: null,
        serverId: null,
        createdAt: null,
        notice: `zmux: command unavailable for ${targetDir} (plain shell)`, // fork-hook: zmux-estate/plain-shell-notice
        failureReason: "command-unavailable",
      } satisfies ZmuxLaunchResolution;
    }
    if (result.success.timedOut) {
      return {
        candidate: null,
        target: null,
        nativeId: null,
        tmuxName: null,
        serverId: null,
        createdAt: null,
        notice: `zmux: session resolution timed out for ${targetDir} (plain shell)`, // fork-hook: zmux-estate/plain-shell-notice
        failureReason: "resolve-timeout",
      } satisfies ZmuxLaunchResolution;
    }
    if (result.success.code !== 0) {
      return {
        candidate: null,
        target: null,
        nativeId: null,
        tmuxName: null,
        serverId: null,
        createdAt: null,
        notice: `zmux: no managed session for ${targetDir} (plain shell)`, // fork-hook: zmux-estate/plain-shell-notice
        failureReason: "missing-session",
      } satisfies ZmuxLaunchResolution;
    }

    const decoded = yield* Effect.result(decodeZmuxSessionResolution(result.success.stdout));
    if (decoded._tag === "Failure") {
      return {
        candidate: null,
        target: null,
        nativeId: null,
        tmuxName: null,
        serverId: null,
        createdAt: null,
        notice: `zmux: invalid session response for ${targetDir} (plain shell)`, // fork-hook: zmux-estate/plain-shell-notice
        failureReason: "invalid-protocol",
      } satisfies ZmuxLaunchResolution;
    }
    if (decoded.success.state === "missing") {
      return {
        candidate: null,
        target: null,
        nativeId: null,
        tmuxName: null,
        serverId: null,
        createdAt: null,
        notice: `zmux: no managed session for ${targetDir} (plain shell)`, // fork-hook: zmux-estate/plain-shell-notice
        failureReason: "missing-session",
      } satisfies ZmuxLaunchResolution;
    }
    const mismatchNotice = mismatchedZmuxSessionNotice(
      targetDir,
      decoded.success.match,
      expectedMatch,
    );
    if (mismatchNotice) {
      return {
        candidate: null,
        target: null,
        nativeId: null,
        tmuxName: null,
        serverId: null,
        createdAt: null,
        notice: mismatchNotice,
        failureReason: "binding-conflict",
      } satisfies ZmuxLaunchResolution;
    }

    return {
      candidate: {
        shell: "zmux",
        args: ["open", decoded.success.workspace, decoded.success.session],
        cwd: targetDir,
      },
      target: decoded.success.target,
      nativeId: decoded.success.nativeId,
      tmuxName: decoded.success.tmuxName,
      serverId: decoded.success.serverId,
      createdAt: decoded.success.createdAt,
      notice: null,
      failureReason: null,
    } satisfies ZmuxLaunchResolution;
  });

  const ensureZmuxSession = Effect.fn("terminal.ensureZmuxSession")(function* (
    targetDir: string,
    expectedMatch: ZmuxSessionMatch,
  ) {
    if (!options.ensureZmuxSession) {
      return yield* resolveZmuxSession(targetDir, expectedMatch, baseEnv);
    }
    const result = yield* options.ensureZmuxSession(targetDir);
    if (result.status !== "ensured") {
      const detail =
        result.status === "failed"
          ? `${result.notice.summary}: ${result.notice.detail}`
          : result.status === "unavailable"
            ? "zmux command is unavailable"
            : "managed zmux sessions are disabled";
      return {
        candidate: null,
        target: null,
        nativeId: null,
        tmuxName: null,
        serverId: null,
        createdAt: null,
        notice: `zmux: ${detail}`,
        failureReason: result.status === "unavailable" ? "command-unavailable" : "missing-session",
      } satisfies ZmuxLaunchResolution;
    }
    return {
      candidate: {
        shell: "zmux",
        args: ["open", result.workspace, result.session],
        cwd: targetDir,
      },
      target: result.target,
      nativeId: null,
      tmuxName: null,
      serverId: null,
      createdAt: null,
      notice: null,
      failureReason: null,
    } satisfies ZmuxLaunchResolution;
  });

  const resolveOnlyForSettledThread = (threadId: string) =>
    options.resolveOnlyForSettledThread
      ? options.resolveOnlyForSettledThread(threadId)
      : Effect.succeed(false); // fork-hook: zmux-estate/settled-lane-guard-default

  yield* fileSystem.makeDirectory(logsDir, { recursive: true }).pipe(Effect.orDie);

  const managerId = NodeCrypto.randomUUID();
  const managerStateRef = yield* SynchronizedRef.make<TerminalManagerState>({
    sessions: new Map(),
    retainedManagedSessions: new Map(),
    killFibers: new Map(),
  });
  // Keep close markers in memory so unknown IDs recover after a server restart.
  const closedSessionKeys = new Set<string>();
  const reservedSessions = new Set<TerminalSessionState>();
  const threadLocks = yield* KeyedLock.make<string>();
  const terminalEventListeners = new Set<(event: TerminalEvent) => Effect.Effect<void>>();
  const metadataListeners = new Set<(change: TerminalMetadataChange) => void>();
  const enqueueMetadataChange = (change: TerminalMetadataChange) => {
    for (const listener of metadataListeners) listener(change);
  };
  const workerScope = yield* Scope.make("sequential");
  yield* Effect.addFinalizer(() => Scope.close(workerScope, Exit.void));

  const clock = yield* Clock.Clock;
  const pasteIdleMillis = 15_000;
  const pasteEndOverlap = TERMINAL_BRACKETED_PASTE_END.length - 1;
  const activePastes = new WeakMap<
    PtyAdapter.PtyProcess,
    {
      readonly owner: string;
      readonly finished: Deferred.Deferred<void>;
      lastWrite: number;
      readonly bracketed: boolean;
      trailingData: string;
    }
  >();

  const releasePaste = (process: PtyAdapter.PtyProcess | null) => {
    if (process === null) return;
    const paste = activePastes.get(process);
    if (!paste) return;
    activePastes.delete(process);
    Deferred.doneUnsafe(paste.finished, Effect.void);
  };

  // A terminal nobody reads raw yet keeps this many bytes of an input line and drops the rest
  // (Linux N_TTY, MAX_CANON elsewhere), so a longer command typed into a starting shell is cut.
  const canonicalLineBytes = platform === "win32" ? undefined : platform === "linux" ? 4095 : 1023;
  const exceedsCanonicalLine = (data: string) =>
    canonicalLineBytes !== undefined &&
    // A UTF-16 code unit is at most three UTF-8 bytes, so keystrokes skip the scan.
    data.length * 3 > canonicalLineBytes &&
    data.split(/[\r\n]/).some((line) => Buffer.byteLength(line) > canonicalLineBytes);
  // `true` once a shell reads raw; a Deferred while a write watches for that, which resolves
  // `false` when the shell is still reading whole lines at the deadline.
  const firstInputs = new WeakMap<PtyAdapter.PtyProcess, Deferred.Deferred<boolean> | true>();
  // Shells whose first input already started a watch, so later short input skips it.
  const watchedInputs = new WeakSet<PtyAdapter.PtyProcess>();
  // A held line resolves `true` once written; input typed after a failed one is dropped with it.
  const heldLines = new WeakMap<
    PtyAdapter.PtyProcess,
    { readonly written: Deferred.Deferred<boolean>; readonly cancel: Deferred.Deferred<void> }
  >();
  // Output that keeps arriving would otherwise start a probe as soon as the last one ends.
  const rawInputProbeSpacing = "250 millis";
  // Long enough for slow startup files; a shell with no line editor never reads raw.
  const rawInputWait = "60 seconds";

  const watchRawInput = Effect.fnUntraced(function* (
    session: TerminalSessionState,
    process: PtyAdapter.PtyProcess,
  ) {
    const raw = Deferred.makeUnsafe<boolean>();
    firstInputs.set(process, raw);
    watchedInputs.add(process);
    let changed = Deferred.makeUnsafe<void>();
    const wake = () => Deferred.doneUnsafe(changed, Effect.void);
    // A line editor enters raw mode and then draws its prompt, so output is when to look again;
    // the interval covers one that draws nothing.
    const stopData = process.onData(wake);
    let exited = false;
    const stopExit = process.onExit(() => {
      exited = true;
      wake();
    });
    yield* Effect.gen(function* () {
      while (!exited && session.process === process && session.status === "running") {
        const next = Deferred.makeUnsafe<void>();
        changed = next;
        if ((yield* canonicalInput(process)) !== true) return;
        yield* Deferred.await(next).pipe(Effect.timeoutOption("1 second"));
        if (!exited) yield* Effect.sleep(rawInputProbeSpacing);
      }
    }).pipe(
      Effect.timeoutOption(rawInputWait),
      Effect.onExit((exit) =>
        Effect.sync(() => {
          stopData();
          stopExit();
          const ready = Exit.isSuccess(exit) && Option.isSome(exit.value);
          // A write that gave up leaves the next overlong one to look again.
          if (ready) firstInputs.set(process, true);
          else firstInputs.delete(process);
          Deferred.doneUnsafe(raw, Effect.succeed(ready));
        }),
      ),
      Effect.forkIn(workerScope),
    );
    return raw;
  });

  const publishEvent =
    /* Provider events include streaming deltas; avoid a span for each update. */
    Effect.fnUntraced(function* (event: TerminalEvent) {
      if (shouldPublishTerminalMetadataEvent(event)) {
        enqueueMetadataChange({
          type: "changed",
          threadId: event.threadId,
          terminalId: event.terminalId,
        });
      }
      for (const listener of terminalEventListeners) {
        yield* listener(event).pipe(Effect.ignoreCause({ log: true }));
      }
    });

  const encodedHistoryPath = (threadId: string, terminalId: string) =>
    path.join(
      logsDir,
      joinHistoryFileName(
        encodedHistoryThreadPart(threadId),
        terminalId === DEFAULT_TERMINAL_ID ? null : Base64Url.encode(terminalId),
      ),
    );

  const historyPath = (threadId: string, terminalId: string, attachmentId?: string | null) => {
    if (attachmentId) return attachmentHistoryPathFork(threadId, terminalId, attachmentId); // fork-hook: zmux-estate/attachment-history-path
    const encoded = encodedHistoryPath(threadId, terminalId);
    if (path.basename(encoded).length <= MAX_HISTORY_FILENAME_BYTES) return encoded;
    return path.join(
      logsDir,
      joinHistoryFileName(
        hashedHistoryThreadPart(threadId),
        terminalId === DEFAULT_TERMINAL_ID ? null : hashId(terminalId),
      ),
    );
  };
  const attachmentHistoryPathFork = (
    threadId: string,
    terminalId: string,
    attachmentId: string,
  ) => {
    // "." is outside base64url, so an attachment's history never collides with a shared one.
    const encodedName = joinHistoryFileName(
      encodedHistoryThreadPart(threadId),
      `${Base64Url.encode(terminalId)}.${Base64Url.encode(attachmentId)}`,
    );
    if (encodedName.length <= MAX_HISTORY_FILENAME_BYTES) return path.join(logsDir, encodedName);
    const hashedTerminalPart = `${hashId(terminalId)}.${hashId(attachmentId)}`;
    return path.join(
      logsDir,
      joinHistoryFileName(hashedHistoryThreadPart(threadId), hashedTerminalPart),
    );
  }; // fork-hook: zmux-estate/attachment-history-path-fork

  const legacyHistoryName = (threadId: string) => `${legacySafeThreadId(threadId)}.log`;
  // Legacy names in the current "terminal_" namespace would alias another thread's history,
  // case-insensitively on some filesystems.
  const hasLegacyHistoryName = (threadId: string) =>
    !legacySafeThreadId(threadId).toLowerCase().startsWith("terminal_");

  const historyPaths = (threadId: string, terminalId: string) => [
    ...new Set([
      historyPath(threadId, terminalId),
      encodedHistoryPath(threadId, terminalId),
      ...(terminalId === DEFAULT_TERMINAL_ID && hasLegacyHistoryName(threadId)
        ? [path.join(logsDir, legacyHistoryName(threadId))]
        : []),
    ]),
  ];

  const historyExists = (filePath: string) => {
    const name = path.basename(filePath);
    // An oversized old path can itself fail on access. Directory entries also
    // preserve migration of such histories on filesystems with a larger limit.
    return name.length <= MAX_HISTORY_FILENAME_BYTES
      ? fileSystem.exists(filePath)
      : fileSystem.readDirectory(logsDir).pipe(Effect.map((entries) => entries.includes(name)));
  };

  const readManagerState = SynchronizedRef.get(managerStateRef);

  const modifyManagerState = <A>(
    f: (state: TerminalManagerState) => readonly [A, TerminalManagerState],
  ) => SynchronizedRef.modify(managerStateRef, f);

  const withThreadLock = <A, E, R>(
    threadId: string,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> => threadLocks.withLock(threadId, effect);

  const terminalViewers = new Map<string, Map<string, TerminalViewer>>();
  let anonymousViewerCount = 0;

  const retainViewer = (sessionKey: string, viewerId: string, grid: TerminalGrid | null) => {
    let viewers = terminalViewers.get(sessionKey);
    if (!viewers) {
      viewers = new Map();
      terminalViewers.set(sessionKey, viewers);
    }
    const viewer = viewers.get(viewerId);
    if (viewer) {
      viewer.streams += 1;
      // After a viewer's first size, resizes own it; attach retries resend the original size.
      viewer.grid ??= grid;
    } else {
      viewers.set(viewerId, { streams: 1, grid, answersQueries: false, behindStreams: 0 });
    }
  };

  /** Returns whether the viewer left, which can grow the shared grid. */
  const releaseViewer = (sessionKey: string, viewerId: string) => {
    const viewers = terminalViewers.get(sessionKey);
    const viewer = viewers?.get(viewerId);
    if (!viewers || !viewer) return false;
    viewer.streams -= 1;
    if (viewer.streams > 0) return false;
    viewers.delete(viewerId);
    if (viewers.size === 0) terminalViewers.delete(sessionKey);
    return true;
  };

  // The first attached viewer to answer a query keeps answering until it detaches or falls behind.
  const acceptsQueryReply = (sessionKey: string, viewerId: string | undefined) => {
    const viewers = terminalViewers.get(sessionKey);
    const viewer = viewerId === undefined ? undefined : viewers?.get(viewerId);
    if (viewerId !== undefined && (!viewer || viewer.behindStreams > 0)) return false;
    if (viewer?.answersQueries) return true;
    for (const other of viewers?.values() ?? []) {
      if (other.answersQueries && other.behindStreams === 0) return false;
    }
    for (const other of viewers?.values() ?? []) other.answersQueries = false;
    if (viewer) viewer.answersQueries = true;
    return true;
  };

  // The smallest attached viewer bounds each axis, so every viewer can draw the whole grid.
  const sharedViewerGrid = (sessionKey: string): TerminalGrid | null => {
    let shared: TerminalGrid | null = null;
    for (const viewer of terminalViewers.get(sessionKey)?.values() ?? []) {
      if (!viewer.grid) continue;
      shared = shared
        ? {
            cols: Math.min(shared.cols, viewer.grid.cols),
            rows: Math.min(shared.rows, viewer.grid.rows),
          }
        : viewer.grid;
    }
    return shared;
  };

  /** Attached viewers own the size; a caller's own size only applies when none has reported one. */
  const withSharedGrid = <
    A extends { readonly cols?: number | undefined; readonly rows?: number | undefined },
  >(
    sessionKey: string,
    input: A,
  ): A => {
    const shared = sharedViewerGrid(sessionKey);
    return shared ? { ...input, cols: shared.cols, rows: shared.rows } : input;
  };

  // Renderers draw the PTY grid, so every size change reaches them. It rides on activity
  // because older clients reject unknown event types.
  const resizeSession = Effect.fnUntraced(function* (
    session: TerminalSessionState,
    process: PtyAdapter.PtyProcess,
    cols: number,
    rows: number,
  ) {
    yield* resizePtyProcess(session, process, cols, rows);
    session.cols = cols;
    session.rows = rows;
    session.updatedAt = yield* nowIso;
    const eventStamp = advanceEventSequence(session);
    yield* publishEvent({
      type: "activity",
      threadId: session.threadId,
      terminalId: session.terminalId,
      sequence: eventStamp.sequence,
      hasRunningSubprocess: session.hasRunningSubprocess,
      label: terminalWireLabel(session),
      cols,
      rows,
    });
  });

  const applySharedGrid = Effect.fnUntraced(function* (
    threadId: string,
    terminalId: string,
    attachmentId?: string,
  ) {
    const session = yield* getSession(threadId, terminalId, attachmentId); // fork-hook: zmux-estate/shared-grid-session
    if (Option.isNone(session)) return;
    const process = session.value.process;
    const shared = sharedViewerGrid(toSessionKey(threadId, terminalId, attachmentId)); // fork-hook: zmux-estate/shared-grid-key
    if (
      !process ||
      session.value.status !== "running" ||
      !shared ||
      (shared.cols === session.value.cols && shared.rows === session.value.rows)
    ) {
      return;
    }
    yield* resizeSession(session.value, process, shared.cols, shared.rows);
  }); // fork-hook: zmux-estate/shared-grid-attachment

  const clearKillFiber = Effect.fn("terminal.clearKillFiber")(function* (
    process: PtyAdapter.PtyProcess | null,
  ) {
    if (!process) return;
    const fiber: Option.Option<Fiber.Fiber<void, never>> = yield* modifyManagerState<
      Option.Option<Fiber.Fiber<void, never>>
    >((state) => {
      const existing: Option.Option<Fiber.Fiber<void, never>> = Option.fromNullishOr(
        state.killFibers.get(process),
      );
      if (Option.isNone(existing)) {
        return [Option.none<Fiber.Fiber<void, never>>(), state] as const;
      }
      const killFibers = new Map(state.killFibers);
      killFibers.delete(process);
      return [existing, { ...state, killFibers }] as const;
    });
    if (Option.isSome(fiber)) {
      yield* Fiber.interrupt(fiber.value).pipe(Effect.ignore);
    }
  });

  const registerKillFiber = Effect.fn("terminal.registerKillFiber")(function* (
    process: PtyAdapter.PtyProcess,
    fiber: Fiber.Fiber<void, never>,
  ) {
    yield* modifyManagerState((state) => {
      // Children may finalize before registration; check inside the synchronized update to avoid retaining finished fibers.
      if (fiber.pollUnsafe() !== undefined) {
        return [undefined, state] as const;
      }
      const killFibers = new Map(state.killFibers);
      killFibers.set(process, fiber);
      return [undefined, { ...state, killFibers }] as const;
    });
  });

  const terminateProcess = Effect.fn("terminal.terminateProcess")(function* (
    process: PtyAdapter.PtyProcess,
    threadId: string,
    terminalId: string,
  ) {
    // Subscribe before SIGTERM to catch immediate exits; Effect.ensuring releases even on interruption, unlike JS finally.
    const exited = Deferred.makeUnsafe<void>();
    const unsubscribeExit = process.onExit(() => {
      Deferred.doneUnsafe(exited, Effect.void);
    });
    // Interactive shells ignore SIGTERM but pass SIGHUP to their background jobs, skipping nohup'd and disowned ones.
    // Windows ignores the signal and node-pty kills the whole tree there.
    if (platform !== "win32") {
      yield* Effect.sync(() => {
        try {
          process.kill("SIGHUP");
        } catch {
          // The SIGTERM below reports a shell that can no longer be signalled.
        }
      });
    }
    const terminated = yield* Effect.try({
      try: () => process.kill("SIGTERM"),
      catch: (cause) =>
        new TerminalProcessSignalError({
          cause,
          signal: "SIGTERM",
          terminalPid: process.pid,
        }),
    }).pipe(
      Effect.as(true),
      Effect.catch((error) =>
        Effect.logWarning("failed to kill terminal process", {
          threadId,
          terminalId,
          signal: "SIGTERM",
          cause: error,
        }).pipe(Effect.as(false)),
      ),
    );
    if (!terminated) {
      unsubscribeExit(); // fork-hook: zmux-estate/kill-signal-failed
      return null;
    }
    return { exited, unsubscribeExit }; // fork-hook: zmux-estate/kill-termination
  });

  const forceKillAfterGrace = Effect.fn("terminal.forceKillAfterGrace")(function* (
    process: PtyAdapter.PtyProcess,
    termination: { readonly exited: Deferred.Deferred<void>; readonly unsubscribeExit: () => void }, // fork-hook: zmux-estate/kill-termination-param
    threadId: string,
    terminalId: string,
  ) {
    yield* Effect.gen(function* () {
      const exitedBeforeGrace = yield* Deferred.await(termination.exited).pipe(
        Effect.as(true),
        Effect.timeoutOrElse({
          duration: processKillGraceMs,
          orElse: () => Effect.succeed(false),
        }),
      );
      if (exitedBeforeGrace) {
        return;
      }
      yield* Effect.try({
        try: () => process.kill("SIGKILL"),
        catch: (cause) =>
          new TerminalProcessSignalError({
            cause,
            signal: "SIGKILL",
            terminalPid: process.pid,
          }),
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("failed to force-kill terminal process", {
            threadId,
            terminalId,
            signal: "SIGKILL",
            cause: error,
          }),
        ),
      );
    }).pipe(Effect.ensuring(Effect.sync(termination.unsubscribeExit))); // fork-hook: zmux-estate/force-kill-exit-wait
  }); // fork-hook: zmux-estate/force-kill-after-grace

  const startKillEscalation = Effect.fn("terminal.startKillEscalation")(function* (
    process: PtyAdapter.PtyProcess,
    threadId: string,
    terminalId: string,
  ) {
    const termination = yield* terminateProcess(process, threadId, terminalId); // fork-hook: zmux-estate/kill-termination-start
    if (termination === null) {
      return;
    } // fork-hook: zmux-estate/kill-signal-failed-start
    const fiber = yield* forceKillAfterGrace(process, termination, threadId, terminalId).pipe(
      Effect.ensuring(
        modifyManagerState((state) => {
          if (!state.killFibers.has(process)) {
            return [undefined, state] as const;
          }
          const killFibers = new Map(state.killFibers);
          killFibers.delete(process);
          return [undefined, { ...state, killFibers }] as const;
        }),
      ),
      Effect.forkIn(workerScope),
    ); // fork-hook: zmux-estate/kill-termination-escalate

    yield* registerKillFiber(process, fiber);
  });

  const persistedHistory = new WeakMap<BoundedTerminalHistory, TerminalHistoryPersistenceCursor>();
  // Flushes run outside the worker's dispatcher; writes stay one at a time, as when it ran them
  // all. Distinct terminal ids can also share a file on case-insensitive filesystems.
  const historyWrites = yield* Semaphore.make(1);
  const persistWorker = yield* makeKeyedCoalescingWorker<
    string,
    PersistHistoryRequest,
    never,
    never
  >({
    merge: (current, next) => ({
      history: next.history,
      immediate: current.immediate || next.immediate,
    }),
    process: Effect.fn("terminal.persistHistoryWorker")(function* (sessionKey, request) {
      if (!request.immediate) {
        yield* Effect.sleep(DEFAULT_PERSIST_DEBOUNCE_MS);
      }

      const parsed = decodeSessionKey(sessionKey); // fork-hook: zmux-estate/persist-history-key
      if (Option.isNone(parsed)) {
        return;
      }
      const [threadId, terminalId, attachmentId] = parsed.value;

      const update = request.history.persistenceUpdate(
        request.immediate ? undefined : persistedHistory.get(request.history),
      );
      if (update.append && update.data.length === 0) return;
      // An append may partially succeed before failing. Retry from a full snapshot,
      // never from an uncertain file offset.
      persistedHistory.delete(request.history);
      yield* fileSystem
        .writeFileString(historyPath(threadId, terminalId, attachmentId), update.data, {
          flag: update.append ? "a" : "w",
        }) // fork-hook: zmux-estate/persist-history-write
        .pipe(
          historyWrites.withPermits(1),
          Effect.tap(() => Effect.sync(() => persistedHistory.set(request.history, update.cursor))),
          Effect.catch((error) =>
            Effect.logWarning("failed to persist terminal history", {
              threadId,
              terminalId,
              error,
            }),
          ),
        );
    }),
  });

  // Runs for every output chunk; a span each would flood the trace file.
  const queuePersist = Effect.fnUntraced(function* (
    threadId: string,
    terminalId: string,
    attachmentId: string | null,
    history: BoundedTerminalHistory,
  ) {
    yield* persistWorker.enqueue(toSessionKey(threadId, terminalId, attachmentId), {
      history,
      immediate: false,
    });
  });

  const flushPersist = Effect.fn("terminal.flushPersist")(function* (
    threadId: string,
    terminalId: string,
    attachmentId: string | null,
  ) {
    yield* persistWorker.drainKey(toSessionKey(threadId, terminalId, attachmentId));
  });

  const persistHistory = Effect.fn("terminal.persistHistory")(function* (
    threadId: string,
    terminalId: string,
    attachmentId: string | null,
    history: BoundedTerminalHistory,
  ) {
    yield* persistWorker.enqueue(toSessionKey(threadId, terminalId, attachmentId), {
      history,
      immediate: true,
    });
    yield* persistWorker.flushKey(toSessionKey(threadId, terminalId));
  });

  const readHistoryTail = Effect.fn("terminal.readHistoryTail")(function* (filePath: string) {
    const file = yield* fileSystem.open(filePath, { flag: "r" });
    const info = yield* file.stat;
    const limit = BigInt(historyByteLimit);
    const offset = info.size > limit ? info.size - limit : 0n;
    // The tail can start inside a control sequence; only the bytes before it say which.
    const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
    let sequenceState = TERMINAL_SEQUENCE_GROUND;
    const skipped = new Uint8Array(Math.min(Number(offset), 64 * 1024));
    for (let remaining = Number(offset); remaining > 0;) {
      const read = Number(yield* file.read(skipped.subarray(0, remaining)));
      if (read === 0) break;
      remaining -= read;
      sequenceState = terminalSequenceStateAfter(
        sequenceState,
        decoder.decode(skipped.subarray(0, read), { stream: true }),
      );
    }
    yield* file.seek(offset, "start");
    const bytes = new Uint8Array(Number(info.size - offset));
    let length = 0;
    while (length < bytes.length) {
      const read = Number(yield* file.read(bytes.subarray(length)));
      if (read === 0) break;
      length += read;
    }
    let start = 0;
    if (offset > 0n) {
      // A tail read can start inside a UTF-8 code point. Skip its remaining bytes.
      while (start < length && ((bytes[start] ?? 0) & 0xc0) === 0x80) start += 1;
    }
    sequenceState = terminalSequenceStateAfter(
      sequenceState,
      decoder.decode(bytes.subarray(0, start)),
    );
    const history = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
      bytes.subarray(start, length),
    );
    return {
      history: history.slice(terminalSequenceEnd(sequenceState, history)),
      truncated: offset > 0n,
    };
  });

  const readHistory = Effect.fn("terminal.readHistory")(function* (
    threadId: string,
    terminalId: string,
    attachmentId: string | null,
  ) {
    const nextPath = historyPath(threadId, terminalId, attachmentId);
    if (attachmentId !== null) {
      const readError = (cause: unknown) =>
        new TerminalHistoryError({ operation: "read", threadId, terminalId, cause });
      if (!(yield* historyExists(nextPath).pipe(Effect.mapError(readError)))) {
        return new BoundedTerminalHistory(historyLineLimit, "", historyByteLimit);
      }
      const { history: raw } = yield* readHistoryTail(nextPath).pipe(
        Effect.scoped,
        Effect.mapError(readError),
      );
      return new BoundedTerminalHistory(historyLineLimit, raw, historyByteLimit);
    } // fork-hook: zmux-estate/attachment-history-own-file
    for (const sourcePath of historyPaths(threadId, terminalId)) {
      const migrating = sourcePath !== nextPath;
      const operation = migrating ? "migrate" : "read";
      if (
        !(yield* historyExists(sourcePath).pipe(
          Effect.mapError(
            (cause) => new TerminalHistoryError({ operation, threadId, terminalId, cause }),
          ),
        ))
      )
        continue;
      const { history: raw, truncated } = yield* readHistoryTail(sourcePath).pipe(
        Effect.scoped,
        Effect.mapError(
          (cause) => new TerminalHistoryError({ operation, threadId, terminalId, cause }),
        ),
      );
      const history = new BoundedTerminalHistory(historyLineLimit, raw, historyByteLimit);
      const capped = history.value();
      if (migrating || truncated || capped !== raw) {
        const write = Effect.gen(function* () {
          const temporaryPath = yield* fileSystem.makeTempFileScoped({
            directory: logsDir,
            prefix: ".history-",
          });
          yield* fileSystem.writeFileString(temporaryPath, capped);
          yield* fileSystem.rename(temporaryPath, nextPath);
        }).pipe(
          Effect.scoped,
          Effect.mapError(
            (cause) =>
              new TerminalHistoryError({
                operation: migrating ? "migrate" : "truncate",
                threadId,
                terminalId,
                cause,
              }),
          ),
        );
        yield* migrating
          ? write
          : write.pipe(
              Effect.catch((error) =>
                Effect.logWarning("failed to compact terminal history", {
                  threadId,
                  terminalId,
                  error,
                }),
              ),
            );
      }
      if (migrating) {
        yield* fileSystem.remove(sourcePath, { force: true }).pipe(
          Effect.catch((error) =>
            Effect.logWarning("failed to remove legacy terminal history", {
              threadId,
              terminalId,
              error,
            }),
          ),
        );
      }
      return history;
    }
    return new BoundedTerminalHistory(historyLineLimit, "", historyByteLimit);
  });

  const deleteHistory = Effect.fn("terminal.deleteHistory")(function* (
    threadId: string,
    terminalId: string,
    attachmentId: string | null,
  ) {
    if (attachmentId !== null) {
      return yield* fileSystem
        .remove(historyPath(threadId, terminalId, attachmentId), { force: true })
        .pipe(
          Effect.catch((error) =>
            Effect.logWarning("failed to delete terminal history", { threadId, terminalId, error }),
          ),
        );
    } // fork-hook: zmux-estate/legacy-history-default-attachment
    yield* Effect.forEach(
      historyPaths(threadId, terminalId),
      (filePath) =>
        Effect.gen(function* () {
          if (yield* historyExists(filePath)) {
            yield* fileSystem.remove(filePath, { force: true });
          }
        }).pipe(
          Effect.catch((error) =>
            Effect.logWarning("failed to delete terminal history", {
              threadId,
              terminalId,
              error,
            }),
          ),
        ),
      { discard: true },
    );
  });

  const deleteAllHistoryForThread = Effect.fn("terminal.deleteAllHistoryForThread")(function* (
    threadId: string,
  ) {
    const threadParts = [encodedHistoryThreadPart(threadId), hashedHistoryThreadPart(threadId)];
    const entries = yield* fileSystem
      .readDirectory(logsDir, { recursive: false })
      .pipe(Effect.orElseSucceed(() => [] as Array<string>));
    yield* Effect.forEach(
      entries.filter(
        (name) =>
          (hasLegacyHistoryName(threadId) && name === legacyHistoryName(threadId)) ||
          threadParts.some((part) => name === `${part}.log` || name.startsWith(`${part}_`)),
      ),
      (name) =>
        fileSystem.remove(path.join(logsDir, name), { force: true }).pipe(
          Effect.catch((error) =>
            Effect.logWarning("failed to delete terminal histories for thread", {
              threadId,
              error,
            }),
          ),
        ),
      { discard: true },
    );
  });

  const assertValidCwd = Effect.fn("terminal.assertValidCwd")(function* (cwd: string) {
    const stat = fileSystem.stat(cwd).pipe(
      Effect.catchTags({
        PlatformError: (cause) =>
          cause.reason._tag === "NotFound"
            ? new TerminalCwdNotFoundError({ cwd })
            : new TerminalCwdStatError({ cwd, cause }),
      }),
    );
    const stats = yield* stat.pipe(
      Effect.catchTags({
        TerminalCwdNotFoundError: (error) =>
          Effect.flatMap(TerminalCwdRecovery, (recover) =>
            recover(error).pipe(Effect.andThen(stat)),
          ),
      }),
    );
    if (stats.type !== "Directory") {
      return yield* new TerminalCwdNotDirectoryError({ cwd });
    }
  });

  const getSession = Effect.fn("terminal.getSession")(function* (
    threadId: string,
    terminalId: string,
    attachmentId?: string | null,
  ): Effect.fn.Return<Option.Option<TerminalSessionState>> {
    return yield* Effect.map(readManagerState, (state) =>
      Option.fromNullishOr(state.sessions.get(toSessionKey(threadId, terminalId, attachmentId))),
    );
  });

  const requireSession = Effect.fn("terminal.requireSession")(function* (
    threadId: string,
    terminalId: string,
    attachmentId?: string | null,
  ): Effect.fn.Return<TerminalSessionState, TerminalSessionLookupError> {
    return yield* Effect.flatMap(getSession(threadId, terminalId, attachmentId), (session) =>
      Effect.fromOption(session, () => new TerminalSessionLookupError({ threadId, terminalId })),
    );
  });

  const sessionsForThread = Effect.fn("terminal.sessionsForThread")(function* (threadId: string) {
    return yield* readManagerState.pipe(
      Effect.map((state) =>
        [...state.sessions.values()].filter((session) => session.threadId === threadId),
      ),
    );
  });

  const canEvictSession = (session: TerminalSessionState) =>
    (session.status === "exited" || session.status === "error") && !reservedSessions.has(session);

  const evictInactiveSessionsIfNeeded = Effect.fn("terminal.evictInactiveSessionsIfNeeded")(
    function* () {
      yield* modifyManagerState((state) => {
        const inactiveSessions = [...state.sessions.values()].filter(canEvictSession);
        if (inactiveSessions.length <= maxRetainedInactiveSessions) {
          return [undefined, state] as const;
        }

        inactiveSessions.sort(
          (left, right) =>
            left.updatedAt.localeCompare(right.updatedAt) ||
            left.threadId.localeCompare(right.threadId) ||
            left.terminalId.localeCompare(right.terminalId),
        );

        const sessions = new Map(state.sessions);

        const toEvict = inactiveSessions.length - maxRetainedInactiveSessions;
        for (const { threadId, terminalId } of inactiveSessions.slice(0, toEvict)) {
          const key = toSessionKey(threadId, terminalId);
          sessions.delete(key);
          closedSessionKeys.add(key);
          enqueueMetadataChange({ type: "removed", threadId, terminalId });
        }

        return [undefined, { ...state, sessions }] as const;
      });
    },
  );

  // Runs for every output burst; a span each would flood the trace file.
  const drainProcessEvents = Effect.fnUntraced(function* (
    session: TerminalSessionState,
    expectedPid: number,
  ) {
    while (true) {
      const action: DrainProcessEventAction = yield* Effect.sync(() => {
        if (session.pid !== expectedPid || !session.process || session.status !== "running") {
          session.pendingProcessEvents = [];
          session.pendingProcessEventIndex = 0;
          session.processEventDrainRunning = false;
          return { type: "idle" } as const;
        }

        const nextEvent = session.pendingProcessEvents[session.pendingProcessEventIndex];
        if (!nextEvent) {
          session.pendingProcessEvents = [];
          session.pendingProcessEventIndex = 0;
          session.processEventDrainRunning = false;
          return { type: "idle" } as const;
        }

        session.pendingProcessEvents[session.pendingProcessEventIndex] = undefined;
        session.pendingProcessEventIndex += 1;
        if (session.pendingProcessEventIndex * 2 >= session.pendingProcessEvents.length) {
          session.pendingProcessEvents = session.pendingProcessEvents.slice(
            session.pendingProcessEventIndex,
          );
          session.pendingProcessEventIndex = 0;
        }

        if (nextEvent.type === "output") {
          const sanitized = sanitizeTerminalHistoryChunk(
            session.pendingHistoryControlSequence,
            nextEvent.data,
          );
          session.pendingHistoryControlSequence = sanitized.pendingControlSequence;
          if (sanitized.visibleText.length > 0) {
            session.history.append(sanitized.visibleText);
          }
          const eventStamp = advanceEventSequence(session);

          return {
            type: "output",
            threadId: session.threadId,
            terminalId: session.terminalId,
            ...(session.attachmentId ? { attachmentId: session.attachmentId } : {}),
            sequence: eventStamp.sequence,
            history: sanitized.visibleText.length > 0 ? session.history : null,
            data: nextEvent.data,
          } as const;
        }

        const process = session.process;
        cleanupProcessHandles(session);
        session.process = null;
        releasePaste(process);
        session.pid = null;
        session.hasRunningSubprocess = false;
        session.childCommandLabel = null;
        session.status = "exited";
        session.pendingHistoryControlSequence = "";
        session.pendingProcessEvents = [];
        session.pendingProcessEventIndex = 0;
        session.processEventDrainRunning = false;
        session.exitCode = Number.isInteger(nextEvent.event.exitCode)
          ? nextEvent.event.exitCode
          : null;
        session.exitSignal = Number.isInteger(nextEvent.event.signal)
          ? nextEvent.event.signal
          : null;
        const eventStamp = advanceEventSequence(session);

        return {
          type: "exit",
          process,
          threadId: session.threadId,
          terminalId: session.terminalId,
          ...(session.attachmentId ? { attachmentId: session.attachmentId } : {}),
          sequence: eventStamp.sequence,
          exitCode: session.exitCode,
          exitSignal: session.exitSignal,
        } as const;
      });

      if (action.type === "idle") {
        return;
      }

      if (action.type === "output") {
        if (action.history !== null) {
          yield* queuePersist(
            action.threadId,
            action.terminalId,
            session.attachmentId,
            action.history,
          );
        }

        yield* publishEvent({
          type: "output",
          threadId: action.threadId,
          terminalId: action.terminalId,
          ...(session.attachmentId ? { attachmentId: session.attachmentId } : {}),
          sequence: action.sequence,
          data: action.data,
        });
        continue;
      }

      session.managedSessionTarget = null;
      session.managedSessionIdentity = null;
      session.managedAttachment = transitionManagedAttachment(session.managedAttachment, {
        type: "process-exited",
      }).state;
      yield* cancelManagedSuspendFiber(session);
      yield* clearKillFiber(action.process);
      yield* unregisterTerminal({
        threadId: action.threadId,
        terminalId: action.terminalId,
        ...(session.attachmentId ? { attachmentId: session.attachmentId } : {}),
      });
      yield* publishEvent({
        type: "exited",
        threadId: action.threadId,
        terminalId: action.terminalId,
        ...(session.attachmentId ? { attachmentId: session.attachmentId } : {}), // fork-hook: zmux-estate/terminal-exit-viewer
        sequence: action.sequence,
        exitCode: action.exitCode,
        exitSignal: action.exitSignal,
      });
      yield* evictInactiveSessionsIfNeeded();
      return;
    }
  });

  const stopProcess = Effect.fn("terminal.stopProcess")(function* (session: TerminalSessionState) {
    const process = session.process;
    if (!process) return;

    const updatedAt = yield* nowIso;
    yield* modifyManagerState((state) => {
      cleanupProcessHandles(session);
      session.process = null;
      releasePaste(process);
      session.pid = null;
      session.hasRunningSubprocess = false;
      session.childCommandLabel = null;
      session.status = "exited";
      session.pendingHistoryControlSequence = "";
      session.pendingProcessEvents = [];
      session.pendingProcessEventIndex = 0;
      session.processEventDrainRunning = false;
      session.updatedAt = updatedAt;
      return [undefined, state] as const;
    });

    yield* clearKillFiber(process);
    yield* unregisterTerminal({
      threadId: session.threadId,
      terminalId: session.terminalId,
    });
    yield* startKillEscalation(process, session.threadId, session.terminalId);
  });

  const appendSessionNotice = Effect.fn("terminal.appendSessionNotice")(function* (
    session: TerminalSessionState,
    notice: string,
  ) {
    session.history.append(`${notice}\r\n`);
    yield* persistHistory(
      session.threadId,
      session.terminalId,
      session.attachmentId,
      session.history,
    );
  });

  const publishSessionNotice = Effect.fn("terminal.publishSessionNotice")(function* (
    session: TerminalSessionState,
    notice: string,
  ) {
    const data = `\r\n[terminal] ${notice}\r\n`;
    const processPid = session.pid;
    if (processPid === null || !session.process) {
      yield* appendSessionNotice(session, `[terminal] ${notice}`);
      return;
    }
    if (enqueueProcessEvent(session, processPid, { type: "output", data })) {
      yield* drainProcessEvents(session, processPid);
    }
  });

  const trySpawn = Effect.fn("terminal.trySpawn")(function* (
    shellCandidates: ReadonlyArray<ShellCandidate>,
    spawnEnv: NodeJS.ProcessEnv,
    session: TerminalSessionState,
    index = 0,
    lastError: PtyAdapter.PtySpawnError | Cause.TimeoutError | null = null,
    cols = session.cols,
    rows = session.rows,
  ): Effect.fn.Return<
    { process: PtyAdapter.PtyProcess; shell: string; shellLabel: string },
    PtyAdapter.PtySpawnError | Cause.TimeoutError
  > {
    const candidate = shellCandidates[index];
    if (!candidate) {
      if (Cause.isTimeoutError(lastError)) return yield* lastError;
      return yield* new PtyAdapter.PtySpawnError({
        adapter: "terminal-manager",
        attemptedShells: shellCandidates.map((candidate) => formatShellCandidate(candidate)),
        ...(lastError ? { cause: lastError } : {}),
      });
    }

    // PATH lookup must use the child's working directory, not the server's.
    // With no PATH, execvp searches the system default, never the working directory. A set but
    // empty PATH keeps shell semantics and searches the working directory.
    const searchDirectories = (spawnEnv.PATH ?? spawnEnv.Path ?? spawnEnv.path ?? "/bin:/usr/bin")
      .split(":")
      // An empty entry means the working directory, which resolve("") yields.
      .map((entry) => path.resolve(session.cwd, entry.replace(/^"+|"+$/g, "")));
    // POSIX node-pty can return a PTY before exec fails, so validate before accepting a candidate.
    const shellCommand = candidate.shell.includes("/")
      ? path.resolve(session.cwd, candidate.shell)
      : candidate.shell;
    const explicitPath = shellCommand.includes("/") || shellCommand.includes("\\");
    const lookup =
      platform === "win32"
        ? Result.succeed(candidate.shell)
        : yield* withShellPreparationTimeout(
            // The default resolver's fs promises cannot be aborted; an injected resolver is kept as given.
            resolveExecutable === SpawnExecutableResolution.defaultValue()
              ? probeShellExecutable(
                  explicitPath
                    ? [shellCommand]
                    : searchDirectories.map((directory) => path.join(directory, shellCommand)),
                )
              : Effect.promise(async () =>
                  resolveExecutable(shellCommand, platform, {
                    ...spawnEnv,
                    PATH: searchDirectories.join(":"),
                  }),
                ),
            SHELL_LOOKUP_TIMEOUT,
          ).pipe(Effect.result);
    if (Result.isFailure(lookup) || lookup.success === undefined) {
      return yield* trySpawn(
        shellCandidates,
        spawnEnv,
        session,
        index + 1,
        Result.isFailure(lookup)
          ? lookup.failure
          : (lastError ??
              new PtyAdapter.PtySpawnError({
                adapter: "terminal-manager",
                shell: candidate.shell,
              })),
        cols,
        rows,
      ); // fork-hook: zmux-estate/spawn-fallback-grid
    }

    const launch = yield* agentScope
      .wrap({
        command: lookup.success,
        args: candidate.args ?? [],
        name: "terminal",
        env: spawnEnv,
        survivesRestart: true,
      })
      .pipe(withShellPreparationTimeout);

    const attempt = yield* Effect.result(
      options.ptyAdapter.spawn({
        shell: launch.command,
        ...(launch.args.length > 0 ? { args: [...launch.args] } : {}),
        cwd: candidate.cwd ?? session.cwd,
        cols,
        rows,
        env: spawnEnv,
      }),
    );

    if (attempt._tag === "Success") {
      return {
        process: attempt.success,
        shell: candidate.shell,
        shellLabel: formatShellCandidate(candidate),
      };
    }

    const spawnError = attempt.failure;
    if (!isRetryableShellSpawnError(spawnError)) {
      return yield* spawnError;
    }

    return yield* trySpawn(
      shellCandidates,
      spawnEnv,
      session,
      index + 1,
      Cause.isTimeoutError(lastError) ? lastError : spawnError,
      cols,
      rows,
    ); // fork-hook: zmux-estate/spawn-fallback-grid
  });

  const prepareManagedRetarget = Effect.fn("terminal.prepareManagedRetarget")(function* (
    session: TerminalSessionState,
    input: TerminalStartInput,
  ): Effect.fn.Return<PreparedManagedRetarget | null, TerminalError> {
    if ((yield* sessionModeFor(session)) !== "zmux") return null; // fork-hook: zmux-estate/settle-hook-shell-retarget-mode

    const worktreePath = input.worktreePath ?? null;
    if (worktreePath !== null) {
      yield* assertValidCwd(worktreePath);
      const [realCwd, realWorktreePath] = yield* Effect.all([
        fileSystem.realPath(input.cwd),
        fileSystem.realPath(worktreePath),
      ]).pipe(Effect.mapError((cause) => new TerminalCwdStatError({ cwd: worktreePath, cause })));
      const relativeCwd = path.relative(realWorktreePath, realCwd);
      if (
        relativeCwd === ".." ||
        relativeCwd.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relativeCwd)
      ) {
        return yield* new TerminalManagedRetargetError({
          cwd: input.cwd,
          worktreePath,
          reason: "cwd-outside-worktree",
        });
      }
    }

    const targetDir = worktreePath ?? input.cwd;
    const expectedMatch = worktreePath === null ? "workspace-main" : "worktree";
    const spawnEnv = stripInheritedTmuxEnv(
      createTerminalSpawnEnv(
        baseEnv,
        normalizedRuntimeEnv(input.env),
        platform,
        yield* HostProcess.HomeDirectory,
        session.threadId,
      ), // fork-hook: zmux-estate/retarget-spawn-env-platform
    );
    const resolved = yield* (
      // A first-use destination has no session to resolve; the follow move
      // must ensure it like the open path does instead of stranding the
      // viewer on the source. Settled threads keep the resolve-only policy,
      // and the re-resolution keeps the strict readiness receipt.
      options.ensureZmuxSession && !(yield* resolveOnlyForSettledThread(session.threadId))
        ? ensureZmuxSession(targetDir, expectedMatch).pipe(
            Effect.filterOrElse(
              (ensured) => !ensured.target,
              () => resolveZmuxSession(targetDir, expectedMatch, spawnEnv),
            ),
          )
        : resolveZmuxSession(targetDir, expectedMatch, spawnEnv)
    ); // fork-hook: zmux-estate/settled-lane-retarget-guard
    if (!resolved.candidate || !resolved.target) {
      return yield* new TerminalManagedRetargetError({
        cwd: input.cwd,
        worktreePath,
        reason: resolved.failureReason ?? "invalid-protocol",
      });
    }

    const nonce = yield* SecureRandom.SecureRandom.pipe(
      Effect.flatMap((crypto) => crypto.randomBytes(24)),
      Effect.map(Base64Url.encode),
      Effect.provide(NodeCryptoLayerFork.layer),
      Effect.orDie,
    ); // fork-hook: zmux-estate/retarget-ready-token
    const readyCandidate: ShellCandidate = {
      ...resolved.candidate,
      args: [...(resolved.candidate.args ?? []), "--ready-token", nonce],
    };
    const spawned = yield* trySpawn(
      [readyCandidate],
      spawnEnv,
      session,
      0,
      null,
      input.cols,
      input.rows,
    ).pipe(
      Effect.mapError(
        (cause) =>
          new TerminalManagedRetargetError({
            cwd: input.cwd,
            worktreePath,
            reason: "attach-failed",
            target: resolved.target ?? undefined,
            cause,
          }),
      ),
    );
    const readiness = yield* Deferred.make<void, TerminalManagedRetargetError>();
    const bufferedEvents: Array<PendingProcessEvent> = [];
    const framePrefix = `${ZMUX_ATTACH_READY_PREFIX}${nonce};`;
    const readyBufferLimit = zmuxAttachReadyBufferLimit(input.cols, input.rows);
    let pendingData = "";
    let preReceiptOutputBytes = 0;
    let postReceiptOutputBytes = 0;
    let receiptFound = false;
    let readinessFailed = false;
    let readinessOverflow: TerminalManagedRetargetError | null = null;
    let exited: PtyAdapter.PtyExitEvent | null = null;
    let reserved = false;
    let committed = false;
    const failReadinessOverflow = (cause: string) => {
      if (readinessFailed) return;
      const error = new TerminalManagedRetargetError({
        cwd: input.cwd,
        worktreePath,
        reason: "readiness-overflow",
        target: resolved.target ?? undefined,
        cause: new Error(cause),
      });
      readinessFailed = true;
      readinessOverflow = error;
      pendingData = "";
      bufferedEvents.length = 0;
      runFork(Deferred.fail(readiness, error).pipe(Effect.asVoid));
    };
    const bufferPreReceiptOutput = (data: string) => {
      if (data.length === 0) return;
      preReceiptOutputBytes += Buffer.byteLength(data);
      if (preReceiptOutputBytes > readyBufferLimit) {
        failReadinessOverflow("managed attachment exceeded the pre-receipt output limit");
        return;
      }
      bufferedEvents.push({ type: "output", data });
    };
    const bufferPostReceiptOutput = (data: string) => {
      if (data.length === 0) return;
      if (!reserved) {
        postReceiptOutputBytes += Buffer.byteLength(data);
        if (postReceiptOutputBytes > ZMUX_ATTACH_POST_RECEIPT_MAX_BUFFER_BYTES) {
          failReadinessOverflow("managed attachment exceeded the post-receipt output limit");
          return;
        }
      }
      // PtyProcess has no redraw primitive. Once the source has been reserved for replacement,
      // retain this brief adoption-window output losslessly rather than truncate an escape stream.
      bufferedEvents.push({ type: "output", data });
    };
    let dataSink = (data: string) => {
      if (readinessFailed) return;
      if (receiptFound) {
        bufferPostReceiptOutput(data);
        return;
      }
      pendingData += data;
      if (preReceiptOutputBytes + Buffer.byteLength(pendingData) > readyBufferLimit) {
        failReadinessOverflow("managed attachment exceeded the pre-receipt output limit");
        return;
      }
      const frameStart = pendingData.indexOf(framePrefix);
      if (frameStart < 0) {
        const retainedLength = Math.min(pendingData.length, framePrefix.length - 1);
        bufferPreReceiptOutput(pendingData.slice(0, pendingData.length - retainedLength));
        if (readinessFailed) return;
        pendingData = pendingData.slice(pendingData.length - retainedLength);
        return;
      }
      const payloadStart = frameStart + framePrefix.length;
      const frameEnd = pendingData.indexOf(ZMUX_ATTACH_READY_SUFFIX, payloadStart);
      if (frameEnd < 0) return;

      bufferPreReceiptOutput(pendingData.slice(0, frameStart));
      if (readinessFailed) return;
      const payload = pendingData.slice(payloadStart, frameEnd);
      const postReceiptData = pendingData.slice(frameEnd + ZMUX_ATTACH_READY_SUFFIX.length);
      pendingData = "";
      receiptFound = true;
      bufferPostReceiptOutput(postReceiptData);
      if (readinessFailed) return;
      runFork(
        decodeZmuxAttachReadyReceipt(payload).pipe(
          Effect.filterOrFail(
            (receipt) =>
              receipt.nonce === nonce &&
              receipt.logicalTarget === resolved.target &&
              receipt.requestedSessionId === resolved.nativeId &&
              receipt.requestedTmuxName === resolved.tmuxName &&
              (resolved.serverId === null || receipt.requestedServerId === resolved.serverId) &&
              (resolved.createdAt === null || receipt.requestedCreatedAt === resolved.createdAt),
            () =>
              new TerminalManagedRetargetError({
                cwd: input.cwd,
                worktreePath,
                reason: "invalid-protocol",
                target: resolved.target ?? undefined,
              }),
          ),
          Effect.mapError((cause) =>
            isTerminalManagedRetargetError(cause)
              ? cause
              : new TerminalManagedRetargetError({
                  cwd: input.cwd,
                  worktreePath,
                  reason: "invalid-protocol",
                  target: resolved.target ?? undefined,
                  cause,
                }),
          ),
          Effect.andThen(Effect.yieldNow),
          Effect.flatMap(() => Deferred.succeed(readiness, undefined)),
          Effect.catch((error) => Deferred.fail(readiness, error)),
          Effect.asVoid,
        ),
      );
    };
    let exitSink = (event: PtyAdapter.PtyExitEvent) => {
      exited = event;
      if (receiptFound) bufferPostReceiptOutput(pendingData);
      else bufferPreReceiptOutput(pendingData);
      pendingData = "";
      bufferedEvents.push({ type: "exit", event });
      runFork(
        Deferred.fail(
          readiness,
          new TerminalManagedRetargetError({
            cwd: input.cwd,
            worktreePath,
            reason: "attach-failed",
            target: resolved.target ?? undefined,
            cause: new Error(
              `managed attachment exited before readiness (code ${event.exitCode}, signal ${event.signal ?? "none"})`,
            ),
          }),
        ).pipe(Effect.asVoid),
      );
    };
    const unsubscribeData = spawned.process.onData((data) => dataSink(data));
    const unsubscribeExit = spawned.process.onExit((event) => exitSink(event));
    yield* Deferred.await(readiness).pipe(
      Effect.raceFirst(
        managedRetargetReadyDeadline.pipe(
          Effect.andThen(
            Effect.fail(
              new TerminalManagedRetargetError({
                cwd: input.cwd,
                worktreePath,
                reason: "attach-timeout",
                target: resolved.target ?? undefined,
              }),
            ),
          ),
        ),
      ),
      Effect.onExit((exit) =>
        Exit.isFailure(exit)
          ? Effect.sync(() => {
              unsubscribeData();
              unsubscribeExit();
              spawned.process.kill("SIGTERM");
            })
          : Effect.void,
      ),
    );
    return {
      ...spawned,
      candidate: resolved.candidate,
      target: resolved.target,
      spawnEnv,
      unsubscribeData,
      unsubscribeExit,
      checkAndReserve: Effect.suspend(() => {
        if (reserved) return Effect.void;
        if (readinessOverflow) return Effect.fail(readinessOverflow);
        if (exited) {
          return Effect.fail(
            new TerminalManagedRetargetError({
              cwd: input.cwd,
              worktreePath,
              reason: "attach-failed",
              target: resolved.target ?? undefined,
              cause: new Error(
                `managed attachment exited before commit (code ${exited.exitCode}, signal ${exited.signal ?? "none"})`,
              ),
            }),
          );
        }
        reserved = true;
        return Effect.void;
      }),
      activate: (onData, onExit) => {
        dataSink = onData;
        exitSink = onExit;
        for (const event of bufferedEvents.splice(0)) {
          if (event.type === "output") onData(event.data);
          else onExit(event.event);
        }
      },
      commit: () => {
        committed = true;
      },
      dispose: () => {
        if (committed) return;
        unsubscribeData();
        unsubscribeExit();
        spawned.process.kill("SIGTERM");
      },
    };
  });

  const startSession = Effect.fn("terminal.startSession")(function* (
    session: TerminalSessionState,
    input: TerminalStartInput,
    eventType: "started" | "restarted" | "resumed",
    preparedRetarget: PreparedManagedRetarget | null = null,
  ): Effect.fn.Return<void, TerminalError> {
    const resumeIdentity = eventType === "resumed" ? session.managedSessionIdentity : null;
    yield* cancelManagedSuspendFiber(session);
    if (session.process !== null) {
      // The replacement window opens here: mark the stop so no snapshot or
      // summary reports the replaced viewer as exited (the drawer closes on
      // that signal).
      yield* modifyManagerState((state) => {
        session.restarting = true;
        return [undefined, state] as const;
      });
    } // fork-hook: zmux-estate/terminal-restarting-mark
    yield* stopProcess(session);
    if (preparedRetarget) {
      yield* managedRetargetAdoptionBarrier;
      session.history.clear();
      session.pendingHistoryControlSequence = "";
      session.pendingProcessEvents = [];
      session.pendingProcessEventIndex = 0;
      session.processEventDrainRunning = false;
      yield* persistHistory(
        session.threadId,
        session.terminalId,
        session.attachmentId,
        session.history,
      );
    }
    yield* Effect.annotateCurrentSpan({
      "terminal.thread_id": session.threadId,
      "terminal.id": session.terminalId,
      "terminal.event_type": eventType,
      "terminal.cwd": input.cwd,
    });

    const startingAt = yield* nowIso;
    yield* modifyManagerState((state) => {
      session.status = "starting";
      session.startupError = null;
      session.shell = null;
      session.cwd = input.cwd;
      session.worktreePath = input.worktreePath ?? null;
      session.cols = input.cols;
      session.rows = input.rows;
      if (preparedRetarget) session.runtimeEnv = normalizedRuntimeEnv(input.env);
      session.exitCode = null;
      session.exitSignal = null;
      if (eventType !== "resumed") {
        session.hasRunningSubprocess = false;
        session.childCommandLabel = null;
        session.managedSessionTarget = null;
        session.managedSessionIdentity = null;
        session.managedAttachment = transitionManagedAttachment(session.managedAttachment, {
          type: "unmanaged",
        }).state;
      }
      session.pendingProcessEvents = [];
      session.pendingProcessEventIndex = 0;
      session.processEventDrainRunning = false;
      session.updatedAt = startingAt;
      return [undefined, state] as const;
    });

    let ptyProcess: PtyAdapter.PtyProcess | null = null;
    let startedShell: string | null = null;
    let attemptedManagedTarget: string | null = null;

    const startResult = yield* Effect.result(
      increment(terminalSessionsTotal, { lifecycle: eventType }).pipe(
        Effect.andThen(
          Effect.gen(function* () {
            const plainShellCandidates = yield* resolveShellCandidates(
              shellResolver,
              platform,
              baseEnv,
              session.runtimeEnv?.T3CODE_TERMINAL_SHELL ?? baseEnv.T3CODE_TERMINAL_SHELL,
            ).pipe(
              Effect.provideService(FileSystem.FileSystem, fileSystem),
              withShellPreparationTimeout,
            ); // fork-hook: zmux-estate/plain-shell-candidates
            const terminalEnv = createTerminalSpawnEnv(
              baseEnv,
              session.runtimeEnv,
              session.runtimeUnsetEnv,
              platform,
              yield* HostProcess.HomeDirectory,
              session.threadId,
            );
            // Append managed install directories so agent commands resolve without shadowing user/system tools.
            if (
              options.managedBinaryCacheDir !== undefined &&
              options.managedBinaryToolsDir !== undefined
            ) {
              const managedDirectories = yield* acpRegistryManagedBinaryDirectories({
                cacheDir: options.managedBinaryCacheDir,
                toolsDir: options.managedBinaryToolsDir,
                platform,
                architecture,
              }).pipe(
                Effect.provideService(FileSystem.FileSystem, fileSystem),
                Effect.provideService(Path.Path, path),
                withShellPreparationTimeout,
                Effect.catchTags({ TimeoutError: () => Effect.succeed([]) }),
              );
              if (managedDirectories.length > 0) {
                const delimiter = platform === "win32" ? ";" : ":";
                const pathKey =
                  platform === "win32"
                    ? (Object.keys(terminalEnv).find(
                        (candidate) => candidate.toLowerCase() === "path",
                      ) ?? "PATH")
                    : "PATH";
                const merged = mergePathEntries(
                  terminalEnv[pathKey],
                  managedDirectories.join(delimiter),
                  platform,
                );
                if (merged !== undefined) {
                  terminalEnv[pathKey] = merged;
                }
              }
            }
            const mode = yield* sessionModeFor(session); // fork-hook: zmux-estate/settle-hook-shell-open-mode
            let shellCandidates = plainShellCandidates;
            let spawnEnv = terminalEnv;
            let managedTarget: string | null = null;
            let zmuxCandidate: ShellCandidate | null = null;

            if (preparedRetarget) {
              spawnEnv = preparedRetarget.spawnEnv;
              managedTarget = preparedRetarget.target;
              zmuxCandidate = preparedRetarget.candidate;
              shellCandidates = [preparedRetarget.candidate];
            } else if (resumeIdentity) {
              const targetDir = session.worktreePath ?? session.cwd;
              const expectedMatch = session.worktreePath === null ? "workspace-main" : "worktree";
              spawnEnv = stripInheritedTmuxEnv(terminalEnv);
              const ensured =
                options.ensureZmuxSession && !(yield* resolveOnlyForSettledThread(session.threadId))
                  ? yield* ensureZmuxSession(targetDir, expectedMatch)
                  : yield* resolveZmuxSession(targetDir, expectedMatch, spawnEnv); // fork-hook: zmux-estate/settled-lane-resume-guard
              const resolved =
                options.ensureZmuxSession &&
                ensured.target &&
                ensured.target !== resumeIdentity.target
                  ? {
                      candidate: null,
                      target: null,
                      notice: `zmux: retained session ${resumeIdentity.target} now resolves as ${ensured.target}; reconcile the checkout binding before retrying`,
                    }
                  : ensured;
              managedTarget = resolved.target;
              attemptedManagedTarget = resolved.target;
              zmuxCandidate = resolved.candidate;
              if (resolved.candidate) {
                // A resolved retained identity stays retryable if attaching to
                // zmux itself fails. Only a failed re-resolution falls back to
                // a plain shell; it must never retry the retained target.
                shellCandidates = [resolved.candidate];
              }
              if (resolved.notice) {
                yield* appendSessionNotice(session, resolved.notice);
              }
            } else if (mode === "zmux") {
              const targetDir = session.worktreePath ?? session.cwd;
              const expectedMatch = session.worktreePath === null ? "workspace-main" : "worktree";
              spawnEnv = stripInheritedTmuxEnv(terminalEnv);
              const resolved = (yield* resolveOnlyForSettledThread(session.threadId))
                ? yield* resolveZmuxSession(targetDir, expectedMatch, spawnEnv)
                : yield* ensureZmuxSession(targetDir, expectedMatch); // fork-hook: zmux-estate/settled-lane-open-guard
              managedTarget = resolved.target;
              attemptedManagedTarget = resolved.target;
              zmuxCandidate = resolved.candidate;
              if (resolved.candidate) {
                shellCandidates = options.ensureZmuxSession
                  ? [resolved.candidate]
                  : [resolved.candidate, ...plainShellCandidates];
              } else if (options.ensureZmuxSession) {
                shellCandidates = [];
              }
              if (resolved.notice) {
                yield* appendSessionNotice(session, resolved.notice);
              }
            }

            const spawnResult =
              preparedRetarget ?? (yield* trySpawn(shellCandidates, spawnEnv, session));
            ptyProcess = spawnResult.process;
            startedShell = spawnResult.shellLabel;
            if (managedTarget && zmuxCandidate && spawnResult.shell === zmuxCandidate.shell) {
              session.managedSessionTarget = managedTarget;
              session.managedSessionIdentity = {
                target: managedTarget,
                candidate: zmuxCandidate,
              };
            } else if (managedTarget) {
              yield* appendSessionNotice(
                session,
                `zmux: attach failed for ${managedTarget} (plain shell)`, // fork-hook: zmux-estate/plain-shell-notice
              );
            } // fork-hook: zmux-estate/managed-spawn-identity

            const processPid = ptyProcess.pid;
            let eventsActivated = false;
            const onData = (data: string) => {
              if (!enqueueProcessEvent(session, processPid, { type: "output", data })) {
                return;
              }
              if (eventsActivated) runFork(drainProcessEvents(session, processPid));
            };
            const onExit = (event: PtyAdapter.PtyExitEvent) => {
              if (!enqueueProcessEvent(session, processPid, { type: "exit", event })) {
                return;
              }
              if (eventsActivated) runFork(drainProcessEvents(session, processPid));
            };

            let eventStamp: ReturnType<typeof advanceEventSequence> = {
              updatedAt: session.updatedAt,
              sequence: session.eventSequence,
            };
            yield* modifyManagerState((state) => {
              session.process = ptyProcess;
              session.shell = spawnResult.shell;
              session.pid = processPid;
              session.status = "running";
              session.restarting = false; // fork-hook: zmux-estate/terminal-restarting-commit
              // onExit may replay an exit immediately; accept it before subscribing.
              session.unsubscribeData = preparedRetarget
                ? preparedRetarget.unsubscribeData
                : spawnResult.process.onData(onData); // fork-hook: zmux-estate/prepared-retarget-subscribe
              session.unsubscribeExit = preparedRetarget
                ? preparedRetarget.unsubscribeExit
                : spawnResult.process.onExit(onExit); // fork-hook: zmux-estate/prepared-retarget-subscribe
              eventStamp = advanceEventSequence(session);
              return [undefined, state] as const;
            });
            preparedRetarget?.activate(onData, onExit);
            preparedRetarget?.commit();

            yield* updateManagedAttachment(
              session,
              session.managedSessionIdentity
                ? eventType === "resumed"
                  ? { type: "resume-succeeded" }
                  : { type: "managed-attached" }
                : { type: "unmanaged" },
            );

            yield* publishEvent({
              type: eventType === "resumed" ? "started" : eventType,
              threadId: session.threadId,
              terminalId: session.terminalId,
              ...(session.attachmentId ? { attachmentId: session.attachmentId } : {}),
              sequence: eventStamp.sequence,
              snapshot: snapshot(session),
            });
            // Publish startup before draining any events replayed during subscription.
            eventsActivated = true;
            if (session.processEventDrainRunning) runFork(drainProcessEvents(session, processPid));
          }),
        ),
      ),
    );

    if (startResult._tag === "Success") {
      return;
    }

    {
      const error = startResult.failure;
      if (attemptedManagedTarget && !ptyProcess) {
        yield* appendSessionNotice(
          session,
          `zmux: attach failed for ${attemptedManagedTarget}: ${error.message}`,
        );
      }
      const message = error.message;
      if (ptyProcess) {
        yield* startKillEscalation(ptyProcess, session.threadId, session.terminalId);
      }

      yield* modifyManagerState((state) => {
        cleanupProcessHandles(session);
        session.status = "error";
        session.startupError = message;
        session.restarting = false; // fork-hook: zmux-estate/terminal-restarting-commit
        session.pid = null;
        session.process = null;
        if (eventType !== "resumed") {
          session.hasRunningSubprocess = false;
          session.childCommandLabel = null;
        }
        session.pendingProcessEvents = [];
        session.pendingProcessEventIndex = 0;
        session.processEventDrainRunning = false;
        advanceEventSequence(session);
        return [undefined, state] as const;
      });
      yield* updateManagedAttachment(
        session,
        eventType === "resumed" ? { type: "resume-failed" } : { type: "unmanaged" },
      );
      yield* unregisterTerminal({
        threadId: session.threadId,
        terminalId: session.terminalId,
        ...(session.attachmentId ? { attachmentId: session.attachmentId } : {}),
      });

      yield* evictInactiveSessionsIfNeeded();

      yield* publishEvent({
        type: "error",
        threadId: session.threadId,
        terminalId: session.terminalId,
        sequence: session.eventSequence,
        message,
      });
      yield* evictInactiveSessionsIfNeeded();
      yield* Effect.logError("failed to start terminal", {
        threadId: session.threadId,
        terminalId: session.terminalId,
        cause: error,
        ...(startedShell ? { shell: startedShell } : {}),
      });
    }
  }, Effect.uninterruptible);

  const cancelManagedSuspendFiber = Effect.fn("terminal.cancelManagedSuspendFiber")(function* (
    session: TerminalSessionState,
  ): Effect.fn.Return<void> {
    const fiber = yield* modifyManagerState((state) => {
      const current = session.managedSuspendFiber;
      session.managedSuspendFiber = null;
      return [current, state] as const;
    });
    if (fiber) {
      yield* Fiber.interrupt(fiber).pipe(Effect.ignore);
    }
  });

  const suspendManagedAttachment = Effect.fn("terminal.suspendManagedAttachment")(function* (
    session: TerminalSessionState,
  ): Effect.fn.Return<void, TerminalError> {
    const suspended = yield* modifyManagerState((state) => {
      const key = toSessionKey(session.threadId, session.terminalId, session.attachmentId);
      const liveSession = state.sessions.get(key);
      const process = session.process;
      if (
        liveSession !== session ||
        session.status !== "running" ||
        session.managedAttachment.phase !== "suspended" ||
        !process ||
        !session.managedSessionIdentity
      ) {
        return [
          Option.none<{
            readonly process: PtyAdapter.PtyProcess;
            readonly event: TerminalEvent;
          }>(),
          state,
        ] as const;
      }

      cleanupProcessHandles(session);
      session.process = null;
      session.pid = null;
      session.status = "suspended";
      session.pendingHistoryControlSequence = "";
      session.pendingProcessEvents = [];
      session.pendingProcessEventIndex = 0;
      session.processEventDrainRunning = false;
      const eventStamp = advanceEventSequence(session);
      return [
        Option.some({
          process,
          event: {
            type: "activity" as const,
            threadId: session.threadId,
            terminalId: session.terminalId,
            ...(session.attachmentId ? { attachmentId: session.attachmentId } : {}),
            sequence: eventStamp.sequence,
            hasRunningSubprocess: session.hasRunningSubprocess,
            label: terminalWireLabel(session),
            attachmentStatus: "suspended" as const,
          },
        }),
        state,
      ] as const;
    });
    if (Option.isNone(suspended)) {
      yield* Effect.logDebug("skipped stale managed attachment suspension", {
        threadId: session.threadId,
        terminalId: session.terminalId,
      });
      return;
    }

    const { event, process } = suspended.value;
    yield* clearKillFiber(process);
    yield* unregisterTerminal({
      threadId: session.threadId,
      terminalId: session.terminalId,
    });
    // SIGTERM detaches the `zmux open` tmux client. The managed tmux target is
    // intentionally preserved and is never sent a kill-session operation.
    yield* startKillEscalation(process, session.threadId, session.terminalId);
    yield* persistHistory(
      session.threadId,
      session.terminalId,
      session.attachmentId,
      session.history,
    );
    yield* publishEvent(event);
    yield* evictInactiveSessionsIfNeeded();
  });

  const scheduleManagedDeadline = Effect.fn("terminal.scheduleManagedDeadline")(function* (
    session: TerminalSessionState,
    generation: number,
    delayMs: number,
    actionType: "first-attach-elapsed" | "suspend-elapsed",
  ): Effect.fn.Return<void> {
    yield* cancelManagedSuspendFiber(session);
    let fiber: Fiber.Fiber<void, never>;
    fiber = yield* Effect.sleep(delayMs).pipe(
      Effect.andThen(
        withThreadLock(
          session.threadId,
          updateManagedAttachment(session, { type: actionType, generation }),
        ),
      ),
      Effect.ignoreCause({ log: true }),
      Effect.ensuring(
        modifyManagerState((state) => {
          if (session.managedSuspendFiber === fiber) {
            session.managedSuspendFiber = null;
          }
          return [undefined, state] as const;
        }),
      ),
      Effect.forkIn(workerScope),
    );
    yield* modifyManagerState((state) => {
      session.managedSuspendFiber = fiber;
      return [undefined, state] as const;
    });
  });

  const runManagedAttachmentCommand = Effect.fn("terminal.runManagedAttachmentCommand")(function* (
    session: TerminalSessionState,
    command: ManagedAttachmentCommand,
  ): Effect.fn.Return<void, TerminalError> {
    switch (command.type) {
      case "cancel-suspend":
        yield* cancelManagedSuspendFiber(session);
        return;
      case "schedule-first-attach":
        yield* scheduleManagedDeadline(
          session,
          command.generation,
          managedAttachmentFirstAttachDeadlineMs,
          "first-attach-elapsed",
        );
        return;
      case "schedule-suspend":
        yield* scheduleManagedDeadline(
          session,
          command.generation,
          managedAttachmentSuspendGraceMs,
          "suspend-elapsed",
        );
        return;
      case "suspend":
        yield* suspendManagedAttachment(session);
        return;
      case "resume":
        yield* startSession(
          session,
          {
            cwd: session.cwd,
            worktreePath: session.worktreePath,
            cols: session.cols,
            rows: session.rows,
            ...(session.runtimeEnv ? { env: session.runtimeEnv } : {}),
          },
          "resumed",
        );
        return;
    }
  });

  const updateManagedAttachment = Effect.fn("terminal.updateManagedAttachment")(function* (
    session: TerminalSessionState,
    action: ManagedAttachmentAction,
  ): Effect.fn.Return<void, TerminalError> {
    const transition = yield* modifyManagerState((state) => {
      const transition = transitionManagedAttachment(session.managedAttachment, action);
      session.managedAttachment = transition.state;
      return [transition, state] as const;
    });
    yield* Effect.forEach(
      transition.commands,
      (command) => runManagedAttachmentCommand(session, command),
      { discard: true },
    );
  });

  const acquireManagedAttachmentDemand = Effect.fn("terminal.acquireManagedAttachmentDemand")(
    function* (
      session: TerminalSessionState,
      onAcquired: () => void,
    ): Effect.fn.Return<void, TerminalError> {
      const transition = yield* modifyManagerState((state) => {
        const transition = transitionManagedAttachment(session.managedAttachment, {
          type: "demand-added",
        });
        session.managedAttachment = transition.state;
        return [transition, state] as const;
      });
      onAcquired();
      yield* Effect.forEach(
        transition.commands,
        (command) => runManagedAttachmentCommand(session, command),
        { discard: true },
      );
    },
  );

  const releaseManagedAttachmentDemand = (
    threadId: string,
    terminalId: string,
    attachmentId?: string | null,
  ) =>
    withThreadLock(
      threadId,
      Effect.gen(function* () {
        const session = yield* getSession(threadId, terminalId, attachmentId);
        if (Option.isSome(session)) {
          yield* updateManagedAttachment(session.value, { type: "demand-removed" });
        }
      }),
    );

  const closeSession = Effect.fn("terminal.closeSession")(function* (
    threadId: string,
    terminalId: string,
    attachmentId: string | null,
    deleteHistoryOnClose: boolean,
  ) {
    const key = toSessionKey(threadId, terminalId, attachmentId);
    const session = yield* getSession(threadId, terminalId, attachmentId);

    if (Option.isSome(session)) {
      yield* cancelManagedSuspendFiber(session.value);
      yield* stopProcess(session.value);
      yield* unregisterTerminal({ threadId, terminalId });
      yield* persistHistory(threadId, terminalId, attachmentId, session.value.history);
    }

    yield* flushPersist(threadId, terminalId, attachmentId);

    const removedSequence = yield* modifyManagerState((state) => {
      closedSessionKeys.add(key);
      const live = state.sessions.get(key);
      const retained = state.retainedManagedSessions.get(key);
      if (!live && !retained) {
        return [Option.none<number>(), state] as const;
      }
      const sessions = new Map(state.sessions);
      sessions.delete(key);
      enqueueMetadataChange({ type: "removed", threadId, terminalId });
      const retainedManagedSessions = new Map(state.retainedManagedSessions);
      retainedManagedSessions.delete(key);
      return [
        Option.some((live?.eventSequence ?? retained?.eventSequence ?? -1) + 1),
        { ...state, sessions, retainedManagedSessions },
      ] as const;
    });

    if (Option.isSome(removedSequence)) {
      yield* publishEvent({
        type: "closed",
        threadId,
        terminalId,
        ...(attachmentId ? { attachmentId } : {}),
        sequence: removedSequence.value,
      });
    }

    if (deleteHistoryOnClose) {
      yield* deleteHistory(threadId, terminalId, attachmentId);
    }
  });

  const tryAcquireSubprocessInspector = Effect.fn("terminal.tryAcquireSubprocessInspector")(
    function* () {
      return yield* acquireSubprocessInspector(
        platform === "win32" ? CLOSE_IDLE_QUERY_TIMEOUT.win32 : CLOSE_IDLE_QUERY_TIMEOUT.posix,
      ).pipe(
        Effect.flatMap(({ inspector }) =>
          Effect.map(Effect.fromResult(inspector), (inspector) => ({ inspector })),
        ),
        Effect.asSome,
        Effect.catch((reason) =>
          Effect.logWarning("failed to snapshot processes for terminal subprocess activity", {
            reason,
          }).pipe(
            Effect.as(
              Option.none<{
                readonly inspector: TerminalSubprocessInspector;
              }>(),
            ),
          ),
        ),
      );
    },
  ); // fork-hook: zmux-estate/checkout-inspector

  const inspectSubprocessActivity = Effect.fn("terminal.inspectSubprocessActivity")(function* (
    session: TerminalSessionState,
    terminalPid: number,
    subprocessInspector: TerminalSubprocessInspector,
  ) {
    const inspectResult = yield* subprocessInspector(terminalPid, session.shell).pipe(
      Effect.asSome,
      Effect.catch((reason) =>
        Effect.logWarning("failed to check terminal subprocess activity", {
          threadId: session.threadId,
          terminalId: session.terminalId,
          terminalPid,
          reason,
        }).pipe(Effect.as(Option.none<TerminalSubprocessInspectResult>())),
      ),
    );

    if (Option.isNone(inspectResult)) {
      return inspectResult;
    }

    const next = inspectResult.value;
    yield* registerTerminalProcesses({
      threadId: session.threadId,
      terminalId: session.terminalId,
      processIds: next.processIds,
    });
    const nextChildLabel = next.hasRunningSubprocess ? next.childCommand : null;
    const event = yield* modifyManagerState((state) => {
      const liveSession: Option.Option<TerminalSessionState> = Option.fromNullishOr(
        state.sessions.get(
          toSessionKey(session.threadId, session.terminalId, session.attachmentId),
        ),
      );
      if (
        Option.isNone(liveSession) ||
        liveSession.value.status !== "running" ||
        liveSession.value.pid !== terminalPid ||
        (liveSession.value.hasRunningSubprocess === next.hasRunningSubprocess &&
          liveSession.value.childCommandLabel === nextChildLabel)
      ) {
        return [Option.none(), state] as const;
      }

      liveSession.value.hasRunningSubprocess = next.hasRunningSubprocess;
      liveSession.value.childCommandLabel = nextChildLabel;
      const eventStamp = advanceEventSequence(liveSession.value);

      return [
        Option.some({
          type: "activity" as const,
          threadId: liveSession.value.threadId,
          terminalId: liveSession.value.terminalId,
          ...(liveSession.value.attachmentId
            ? { attachmentId: liveSession.value.attachmentId }
            : {}),
          sequence: eventStamp.sequence,
          hasRunningSubprocess: next.hasRunningSubprocess,
          label: terminalWireLabel(liveSession.value),
        }),
        state,
      ] as const;
    });

    if (Option.isSome(event)) {
      yield* publishEvent(event.value);
    }

    return inspectResult;
  });

  // Two unchanged snapshots cover children forked just after the first snapshot.
  // Process identity prevents a restarted shell from inheriting quiet state.
  let quietSessions = new WeakMap<TerminalSessionState, QuietTerminalSession>();
  let skippedQuietTicks = 0;
  const quietSnapshotEveryTicks = (session: TerminalSessionState & { pid: number }) => {
    const quiet = quietSessions.get(session);
    if (
      quiet === undefined ||
      quiet.idleSnapshots < 2 ||
      quiet.process !== session.process ||
      quiet.mark !== terminalActivityMark(session)
    ) {
      return 1;
    }
    return quiet.processKey === null
      ? QUIET_SUBPROCESS_SNAPSHOT_EVERY_TICKS
      : STEADY_SUBPROCESS_SNAPSHOT_EVERY_TICKS;
  };

  const pollSubprocessActivity = Effect.fn("terminal.pollSubprocessActivity")(function* () {
    const state = yield* readManagerState;
    const runningSessions = [...state.sessions.values()]
      .filter(
        (session): session is TerminalSessionState & { pid: number } =>
          session.status === "running" && Number.isInteger(session.pid),
      )
      .map((session) => ({
        session,
        terminalPid: session.pid,
        process: session.process,
        mark: terminalActivityMark(session),
      }));

    if (runningSessions.length === 0) {
      return { snapshotSucceeded: true, queryElapsedMs: 0 };
    }
    const snapshotEveryTicks = Math.min(
      ...runningSessions.map(({ session }) => quietSnapshotEveryTicks(session)),
    );
    if (skippedQuietTicks < snapshotEveryTicks - 1) {
      skippedQuietTicks += 1;
      return { snapshotSucceeded: true, queryElapsedMs: 0 };
    }
    skippedQuietTicks = 0;

    const { inspector, snapshotSucceeded, queryElapsedMs } = yield* acquireSubprocessInspector(
      PROCESS_TABLE_QUERY_TIMEOUT,
    );
    if (Result.isFailure(inspector)) {
      yield* Effect.logWarning("failed to snapshot processes for terminal subprocess polling", {
        reason: inspector.failure,
      });
      quietSessions = new WeakMap();
      return { snapshotSucceeded: false, queryElapsedMs };
    }

    const subprocessInspector = inspector.success;
    const checkSubprocessActivity = Effect.fn("terminal.checkSubprocessActivity")(function* (
      candidate: (typeof runningSessions)[number],
    ) {
      const { session, terminalPid, process } = candidate;
      let mark = candidate.mark;
      const previous = quietSessions.get(session);
      quietSessions.delete(session);
      const inspectResult = yield* subprocessInspector(terminalPid, session.shell).pipe(
        Effect.asSome,
        Effect.catch((reason) =>
          Effect.logWarning("failed to check terminal subprocess activity", {
            threadId: session.threadId,
            terminalId: session.terminalId,
            terminalPid,
            reason,
          }).pipe(Effect.as(Option.none<TerminalSubprocessInspectResult>())),
        ),
      );

      if (
        Option.isNone(inspectResult) ||
        session.status !== "running" ||
        session.pid !== terminalPid ||
        session.process !== process
      ) {
        return;
      }

      const next = inspectResult.value;
      yield* registerTerminalProcesses({
        threadId: session.threadId,
        terminalId: session.terminalId,
        processIds: next.processIds,
      });
      const nextChildLabel = next.hasRunningSubprocess ? next.childCommand : null;
      const event = yield* modifyManagerState((state) => {
        const liveSession: Option.Option<TerminalSessionState> = Option.fromNullishOr(
          state.sessions.get(
            toSessionKey(session.threadId, session.terminalId, session.attachmentId),
          ),
        ); // fork-hook: zmux-estate/activity-attachment-session
        if (
          Option.isNone(liveSession) ||
          liveSession.value !== session ||
          liveSession.value.status !== "running" ||
          liveSession.value.pid !== terminalPid ||
          liveSession.value.process !== process ||
          (liveSession.value.hasRunningSubprocess === next.hasRunningSubprocess &&
            liveSession.value.childCommandLabel === nextChildLabel)
        ) {
          return [Option.none(), state] as const;
        }

        liveSession.value.hasRunningSubprocess = next.hasRunningSubprocess;
        liveSession.value.childCommandLabel = nextChildLabel;
        const eventStamp = advanceEventSequence(liveSession.value);
        // Only this poll's own event may advance the mark without waking it.
        mark += 1;

        return [
          Option.some({
            type: "activity" as const,
            threadId: liveSession.value.threadId,
            terminalId: liveSession.value.terminalId,
            ...(liveSession.value.attachmentId
              ? { attachmentId: liveSession.value.attachmentId }
              : {}), // fork-hook: zmux-estate/activity-attachment-event
            sequence: eventStamp.sequence,
            hasRunningSubprocess: next.hasRunningSubprocess,
            label: terminalWireLabel(liveSession.value),
          }),
          state,
        ] as const;
      });

      if (Option.isSome(event)) {
        yield* publishEvent(event.value);
      }

      const processKey = next.hasRunningSubprocess
        ? `${nextChildLabel}:${next.processIds.toSorted((a, b) => a - b).join(",")}`
        : null;
      if (
        snapshotSucceeded &&
        session.status === "running" &&
        session.pid === terminalPid &&
        session.process === process &&
        terminalActivityMark(session) === mark
      ) {
        quietSessions.set(session, {
          process,
          mark,
          processKey,
          idleSnapshots:
            previous?.process === process &&
            previous.mark === mark &&
            previous.processKey === processKey
              ? 2
              : 1,
        });
      }
    });

    yield* Effect.forEach(runningSessions, checkSubprocessActivity, {
      concurrency: "unbounded",
      discard: true,
    });

    return { snapshotSucceeded, queryElapsedMs };
  });

  const hasRunningSessions = readManagerState.pipe(
    Effect.map((state) =>
      [...state.sessions.values()].some((session) => session.status === "running"),
    ),
  );

  let subprocessSnapshotFailureCount = 0;
  yield* Effect.forever(
    hasRunningSessions.pipe(
      Effect.flatMap((active) =>
        active
          ? pollSubprocessActivity().pipe(
              Effect.flatMap(({ snapshotSucceeded, queryElapsedMs }) => {
                subprocessSnapshotFailureCount = snapshotSucceeded
                  ? 0
                  : Math.min(subprocessSnapshotFailureCount + 1, 30);
                const delayMs = subprocessSnapshotPollDelayMs(
                  subprocessPollIntervalMs,
                  subprocessSnapshotFailureCount,
                  queryElapsedMs,
                );
                return Effect.sleep(delayMs);
              }),
            )
          : Effect.sync(() => {
              subprocessSnapshotFailureCount = 0;
            }).pipe(Effect.flatMap(() => Effect.sleep(subprocessPollIntervalMs))),
      ),
    ),
  ).pipe(Effect.forkIn(workerScope));

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      const [sessions, pendingKills] = yield* modifyManagerState(
        (state) =>
          [
            [[...state.sessions.values()], [...state.killFibers.values()]],
            {
              ...state,
              sessions: new Map(),
              retainedManagedSessions: new Map(),
            },
          ] as const,
      );

      const cleanupSession = Effect.fn("terminal.cleanupSession")(function* (
        session: TerminalSessionState,
      ) {
        yield* cancelManagedSuspendFiber(session);
        cleanupProcessHandles(session);
        if (!session.process) return;
        yield* clearKillFiber(session.process);
        const termination = yield* terminateProcess(
          session.process,
          session.threadId,
          session.terminalId,
        ); // fork-hook: zmux-estate/kill-termination-cleanup
        if (termination !== null) {
          yield* forceKillAfterGrace(
            session.process,
            termination,
            session.threadId,
            session.terminalId,
          );
        } // fork-hook: zmux-estate/kill-termination-cleanup-grace
      });

      // Closing workerScope next would interrupt escalations of already stopped terminals.
      yield* Effect.all(
        [
          Effect.forEach(sessions, cleanupSession, { concurrency: "unbounded", discard: true }),
          Fiber.awaitAll(pendingKills),
        ],
        { concurrency: "unbounded", discard: true },
      );
    }).pipe(Effect.ignoreCause({ log: true })),
  );

  const restoreRetainedManagedSession = Effect.fn("terminal.restoreRetainedManagedSession")(
    function* (threadId: string, terminalId: string, attachmentId?: string | null) {
      const key = toSessionKey(threadId, terminalId, attachmentId);
      const retained = yield* readManagerState.pipe(
        Effect.map((state) => Option.fromNullishOr(state.retainedManagedSessions.get(key))),
      );
      if (Option.isNone(retained)) return Option.none<TerminalSessionState>();

      yield* flushPersist(threadId, terminalId, attachmentId ?? null);
      const history = yield* readHistory(threadId, terminalId, attachmentId ?? null);
      return yield* modifyManagerState((state) => {
        const current = state.retainedManagedSessions.get(key);
        if (current !== retained.value || state.sessions.has(key)) {
          return [Option.fromNullishOr(state.sessions.get(key)), state] as const;
        }

        const session: TerminalSessionState = {
          threadId: current.threadId,
          terminalId: current.terminalId,
          attachmentId: current.attachmentId,
          cwd: current.cwd,
          worktreePath: current.worktreePath,
          status: "suspended",
          restarting: false, // fork-hook: zmux-estate/terminal-restarting-init
          startupError: null,
          pid: null,
          shell: null,
          history,
          pendingHistoryControlSequence: "",
          pendingProcessEvents: [],
          pendingProcessEventIndex: 0,
          processEventDrainRunning: false,
          exitCode: null,
          exitSignal: null,
          updatedAt: current.updatedAt,
          eventSequence: current.eventSequence,
          inputCount: 0,
          cols: current.cols,
          rows: current.rows,
          process: null,
          unsubscribeData: null,
          unsubscribeExit: null,
          hasRunningSubprocess: current.hasRunningSubprocess,
          childCommandLabel: current.childCommandLabel,
          managedSessionTarget: current.managedSessionTarget,
          managedSessionIdentity: current.managedSessionIdentity,
          managedAttachment: {
            phase: "suspended",
            demand: 0,
            generation: 0,
            hasAcquiredDemand: true,
          },
          managedSuspendFiber: null,
          runtimeEnv: current.runtimeEnv,
          sessionModeFork: current.sessionModeFork, // fork-hook: zmux-estate/session-mode-retained
          stopOnSettle: current.stopOnSettle, // fork-hook: zmux-estate/retained-stop-on-settle
        };
        const sessions = new Map(state.sessions);
        sessions.set(key, session);
        const retainedManagedSessions = new Map(state.retainedManagedSessions);
        retainedManagedSessions.delete(key);
        return [Option.some(session), { ...state, sessions, retainedManagedSessions }] as const;
      });
    },
  );

  const openWithWorkspaceLease = Effect.fn("terminal.openLocked")(function* (
    requestedInput: TerminalOpenInput & LaunchEnvironmentUnset,
  ) {
    const terminalId = requestedInput.terminalId;
    yield* assertValidCwd(requestedInput.cwd);

    const sessionKey = toSessionKey(
      requestedInput.threadId,
      terminalId,
      requestedInput.attachmentId,
    ); // fork-hook: zmux-estate/open-session-key
    const input = withSharedGrid(sessionKey, requestedInput);
    const attachmentId = input.attachmentId ?? null;
    // A reopen can await history writes while its session still appears inactive.
    const existing = yield* Effect.acquireRelease(
      modifyManagerState((state) => {
        const session = state.sessions.get(sessionKey);
        if (session) reservedSessions.add(session);
        return [session, state] as const;
      }),
      (session) =>
        Effect.gen(function* () {
          if (!session) return;
          reservedSessions.delete(session);
          if (canEvictSession(session)) yield* evictInactiveSessionsIfNeeded();
        }),
    );
    if (!existing) {
      yield* flushPersist(input.threadId, terminalId, attachmentId);
      const inherited = yield* readHistory(input.threadId, terminalId, attachmentId); // fork-hook: zmux-estate/attachment-history-read
      const history = new BoundedTerminalHistory(
        historyLineLimit,
        neutralizeInheritedHistory(
          inherited.value(),
          historyLineLimit,
          Math.min(historyByteLimit, DEFAULT_MAX_TERMINAL_BUFFER_BYTES),
        ),
        historyByteLimit,
      );
      const cols = input.cols ?? DEFAULT_OPEN_COLS;
      const rows = input.rows ?? DEFAULT_OPEN_ROWS;
      const session: TerminalSessionState = {
        threadId: input.threadId,
        terminalId,
        attachmentId,
        cwd: input.cwd,
        worktreePath: input.worktreePath ?? null,
        status: "starting",
        restarting: false, // fork-hook: zmux-estate/terminal-restarting-init
        pid: null,
        history,
        pendingHistoryControlSequence: "",
        pendingProcessEvents: [],
        pendingProcessEventIndex: 0,
        processEventDrainRunning: false,
        exitCode: null,
        exitSignal: null,
        updatedAt: yield* nowIso,
        eventSequence: 0,
        inputCount: 0,
        cols,
        rows,
        process: null,
        shell: null,
        unsubscribeData: null,
        unsubscribeExit: null,
        hasRunningSubprocess: false,
        childCommandLabel: null,
        managedSessionTarget: null,
        managedSessionIdentity: null,
        managedAttachment: INITIAL_MANAGED_ATTACHMENT_LIFECYCLE,
        managedSuspendFiber: null,
        runtimeEnv: normalizedRuntimeEnv(input.env),
        runtimeUnsetEnv: normalizedRuntimeUnsetEnv(input.unsetEnv, platform),
        stopOnSettle: input.stopOnSettle ?? false,
        startupError: null,
        sessionModeFork: input.sessionModeFork ?? null, // fork-hook: zmux-estate/session-mode-open-state
      };

      const createdSession = session;
      // Once the session is visible as starting, finish startup even if the opener disconnects.
      yield* modifyManagerState((state) => {
        const sessions = new Map(state.sessions);
        sessions.set(sessionKey, createdSession);
        closedSessionKeys.delete(sessionKey);
        const retainedManagedSessions = new Map(state.retainedManagedSessions);
        retainedManagedSessions.delete(sessionKey);
        return [undefined, { ...state, sessions, retainedManagedSessions }] as const;
      }).pipe(
        Effect.andThen(() =>
          startSession(
            session,
            {
              ...(attachmentId ? { attachmentId } : {}),
              cwd: input.cwd,
              ...(input.worktreePath !== undefined ? { worktreePath: input.worktreePath } : {}),
              cols,
              rows,
            },
            "started",
          ),
        ),
        Effect.uninterruptible,
      );
      return session;
    }

    const liveSession = existing;
    if (input.stopOnSettle !== undefined) liveSession.stopOnSettle = input.stopOnSettle;
    const nextRuntimeEnv = normalizedRuntimeEnv(input.env);
    const nextRuntimeUnsetEnv = normalizedRuntimeUnsetEnv(input.unsetEnv, platform);
    const currentRuntimeEnv = liveSession.runtimeEnv;
    const targetCols = input.cols ?? liveSession.cols;
    const targetRows = input.rows ?? liveSession.rows;
    const runtimeEnvChanged =
      !Equal.equals(currentRuntimeEnv, nextRuntimeEnv) ||
      liveSession.runtimeUnsetEnv.join("\0") !== nextRuntimeUnsetEnv.join("\0");
    const nextWorktreePath =
      input.worktreePath !== undefined ? (input.worktreePath ?? null) : liveSession.worktreePath;
    const launchContextChanged =
      liveSession.cwd !== input.cwd ||
      runtimeEnvChanged ||
      liveSession.worktreePath !== nextWorktreePath;
    const nextStartInput: TerminalStartInput = {
      cwd: input.cwd,
      worktreePath: nextWorktreePath,
      cols: targetCols,
      rows: targetRows,
      ...(input.env ? { env: input.env } : {}),
    };
    if (launchContextChanged) {
      yield* stopProcess(liveSession);
      liveSession.cwd = input.cwd;
      liveSession.worktreePath = nextWorktreePath;
      liveSession.runtimeEnv = nextRuntimeEnv;
      liveSession.runtimeUnsetEnv = nextRuntimeUnsetEnv;
      liveSession.history.clear();
      liveSession.pendingHistoryControlSequence = "";
      liveSession.pendingProcessEvents = [];
      liveSession.pendingProcessEventIndex = 0;
      liveSession.processEventDrainRunning = false;
      yield* persistHistory(liveSession.threadId, liveSession.terminalId, liveSession.history);
    } else if (liveSession.status === "exited" || liveSession.status === "error") {
      liveSession.runtimeEnv = nextRuntimeEnv;
      liveSession.runtimeUnsetEnv = nextRuntimeUnsetEnv;
      liveSession.worktreePath = nextWorktreePath;
      liveSession.history.clear();
      liveSession.pendingHistoryControlSequence = "";
      liveSession.pendingProcessEvents = [];
      liveSession.pendingProcessEventIndex = 0;
      liveSession.processEventDrainRunning = false;
      yield* persistHistory(
        liveSession.threadId,
        liveSession.terminalId,
        liveSession.attachmentId,
        liveSession.history,
      );
    }

    if (!liveSession.process) {
      yield* startSession(
        liveSession,
        {
          cwd: input.cwd,
          worktreePath: liveSession.worktreePath,
          cols: targetCols,
          rows: targetRows,
        },
        "started",
      );
      return liveSession;
    }

    if (liveSession.cols !== targetCols || liveSession.rows !== targetRows) {
      yield* resizeSession(liveSession, liveSession.process, targetCols, targetRows);
    }

    return liveSession;
  });

  const openLocked = (
    input: TerminalOpenInput & LaunchEnvironmentUnset,
    supportsSnapshotSequenceState?: boolean,
  ) =>
    withWorkspaceLease(
      path.resolve(input.worktreePath ?? input.cwd),
      openWithWorkspaceLease(input).pipe(
        Effect.scoped,
        Effect.map((session) => snapshot(session, supportsSnapshotSequenceState)),
      ),
    );

  const open: TerminalManager["Service"]["open"] = (input, options) =>
    withThreadLock(
      input.threadId,
      resolveLaunchInputEnvironment(input).pipe(
        Effect.flatMap(openLocked),
        options?.closeOnInterrupt
          ? Effect.onInterrupt(() =>
              closeSession(input.threadId, input.terminalId, false).pipe(Effect.ignore),
            )
          : (effect) => effect,
      ),
    );

  const getShell = Effect.fn("terminal.getShell")(function* (input: TerminalObserveInput) {
    const session = yield* requireSession(input.threadId, input.terminalId, input.attachmentId); // fork-hook: zmux-estate/get-shell-attachment
    if (session.status !== "running" || session.shell === null) {
      return yield* new TerminalNotRunningError(input);
    }
    return session.shell;
  });

  const openOrAttachForStream = Effect.fnUntraced(function* (
    requestedInput: TerminalAttachInput,
    onAttachmentAcquired: () => void,
  ) {
    const terminalId = requestedInput.terminalId;
    const input = withSharedGrid(
      toSessionKey(requestedInput.threadId, terminalId, requestedInput.attachmentId),
      requestedInput,
    );
    let existing = yield* getSession(input.threadId, terminalId, input.attachmentId);
    if (Option.isNone(existing)) {
      existing = yield* restoreRetainedManagedSession(
        input.threadId,
        terminalId,
        input.attachmentId,
      );
    }

    if (Option.isNone(existing)) {
      if (input.resume && closedSessionKeys.has(toSessionKey(input.threadId, terminalId))) {
        return null;
      }
      if (!input.cwd) {
        return yield* new TerminalSessionLookupError({
          threadId: input.threadId,
          terminalId,
        });
      }

      const resolvedInput = yield* resolveLaunchInputEnvironment({
        ...input,
        terminalId,
        cwd: input.cwd,
      });
      yield* Effect.uninterruptible(openLocked(resolvedInput));
      existing = yield* getSession(input.threadId, terminalId, input.attachmentId);
      if (Option.isNone(existing)) {
        return yield* new TerminalSessionLookupError({
          threadId: input.threadId,
          terminalId,
        });
      }
    }

    const session = existing.value;
    const targetCols = input.cols ?? session.cols;
    const targetRows = input.rows ?? session.rows;
    if (
      !session.process &&
      (session.managedAttachment.phase === "suspended" ||
        session.managedAttachment.phase === "resume-failed") &&
      (session.cols !== targetCols || session.rows !== targetRows)
    ) {
      const resizedAt = yield* nowIso;
      yield* modifyManagerState((state) => {
        session.cols = targetCols;
        session.rows = targetRows;
        session.updatedAt = resizedAt;
        return [undefined, state] as const;
      });
    }
    yield* acquireManagedAttachmentDemand(session, onAttachmentAcquired);

    if (!input.resume && !session.process && input.cwd && input.restartIfNotRunning === true) {
      const resolvedInput = yield* resolveLaunchInputEnvironment({
        ...input,
        terminalId,
        cwd: input.cwd,
      });
      yield* Effect.uninterruptible(openLocked(resolvedInput));
    }

    if (
      session.process &&
      session.status === "running" &&
      (session.cols !== targetCols || session.rows !== targetRows)
    ) {
      yield* resizeSession(session, session.process, targetCols, targetRows);
    }

    // Resuming replays the original attach input, which can predate a newer setting.
    if (!input.resume && input.stopOnSettle !== undefined) {
      session.stopOnSettle = input.stopOnSettle;
    }
    return snapshot(session, input.supportsSnapshotSequenceState);
  }); // fork-hook: zmux-estate/stream-attachment-open-or-attach

  const listMetadata = readManagerState.pipe(
    Effect.map((state) =>
      [...state.sessions.values()]
        .map(summary)
        .sort(
          (left, right) =>
            right.updatedAt.localeCompare(left.updatedAt) ||
            left.threadId.localeCompare(right.threadId) ||
            left.terminalId.localeCompare(right.terminalId),
        ),
    ),
  );

  const subscribe: TerminalManager["Service"]["subscribe"] = (listener, registerCleanup) =>
    Effect.sync(() => {
      terminalEventListeners.add(listener);
      const stop = () => {
        terminalEventListeners.delete(listener);
      };
      // Transfer ownership before an interrupt can discard the returned handle.
      registerCleanup?.(stop);
      return stop;
    });

  // Subscribe after taking the lock so contention cannot accumulate an unbounded replay.
  // Snapshot listeners run under that lock and must not block.
  const streamSession = (
    input: TerminalObserveInput,
    initial:
      | Effect.Effect<TerminalSessionSnapshot | null, TerminalError>
      | ((
          onAttachmentAcquired: () => void,
        ) => Effect.Effect<TerminalSessionSnapshot | null, TerminalError>), // fork-hook: zmux-estate/stream-attachment-initial
    listener: (event: TerminalAttachStreamEvent) => Effect.Effect<void>,
    registerCleanup?: (stop: () => void) => void,
  ) => {
    let unsubscribe: (() => void) | null = null;
    let attachmentAcquired = false;
    let released = false;

    const release = () => {
      unsubscribe?.();
      unsubscribe = null;
      if (!attachmentAcquired || released) return;
      released = true;
      runFork(releaseManagedAttachmentDemand(input.threadId, input.terminalId, input.attachmentId));
    };

    return Effect.gen(function* () {
      const bufferedEvents: TerminalEvent[] = [];
      let deliverLive = false;
      let snapshotFloor: number | null = null;

      yield* subscribe(
        (event) => {
          if (
            event.threadId !== input.threadId ||
            event.terminalId !== input.terminalId ||
            (event.attachmentId ?? null) !== (input.attachmentId ?? null)
          ) {
            return Effect.void;
          }

          if (!deliverLive) {
            bufferedEvents.push(event);
            return Effect.void;
          }

          // Fanout can finish after a snapshot that already includes the event.
          // Keep only its sequence, not its history, until the session changes.
          if (snapshotFloor !== null) {
            if (
              event.type === "started" ||
              event.type === "restarted" ||
              event.type === "error" ||
              event.type === "closed"
            ) {
              snapshotFloor = null;
            } else if (typeof event.sequence === "number" && event.sequence <= snapshotFloor) {
              return Effect.void;
            }
          }

          const attachEvent = terminalEventToAttachEvent(event);
          return listener(attachEvent);
        },
        (cleanup) => {
          unsubscribe = cleanup;
          registerCleanup?.(release); // fork-hook: zmux-estate/stream-release-attachment
        },
      );

      const initialSnapshot = yield* Effect.isEffect(initial)
        ? initial
        : initial(() => {
            attachmentAcquired = true;
          }); // fork-hook: zmux-estate/stream-attachment-acquired

      yield* listener(
        initialSnapshot === null
          ? { type: "closed", threadId: input.threadId, terminalId: input.terminalId }
          : { type: "snapshot", snapshot: initialSnapshot },
      );

      for (const event of bufferedEvents) {
        if (initialSnapshot !== null && isDuplicateAttachSnapshotEvent(event, initialSnapshot)) {
          continue;
        }

        const attachEvent = terminalEventToAttachEvent(event);
        yield* listener(attachEvent);
      }
      // The live listener keeps this closure, so release replayed output.
      bufferedEvents.length = 0;

      snapshotFloor = initialSnapshot?.sequence ?? null;
      deliverLive = true;
      return release;
    }).pipe(
      (effect) => withThreadLock(input.threadId, effect),
      Effect.onError(() =>
        Effect.gen(function* () {
          unsubscribe?.();
          unsubscribe = null;
          if (attachmentAcquired && !released) {
            released = true;
            yield* releaseManagedAttachmentDemand(
              input.threadId,
              input.terminalId,
              input.attachmentId,
            );
          }
        }).pipe(Effect.ignoreCause({ log: true })),
      ), // fork-hook: zmux-estate/stream-release-attachment
    );
  };

  /** Retains `viewer` and returns its release, which runs at most once. */
  const retainViewerOnce = (
    input: TerminalObserveInput,
    viewer: string,
    grid: TerminalGrid | null,
  ) => {
    const sessionKey = toSessionKey(input.threadId, input.terminalId, input.attachmentId); // fork-hook: zmux-estate/shared-grid-viewer-key
    retainViewer(sessionKey, viewer, grid);
    let retained = true;
    return () => {
      if (!retained) return;
      retained = false;
      if (releaseViewer(sessionKey, viewer)) {
        runFork(
          withThreadLock(
            input.threadId,
            applySharedGrid(input.threadId, input.terminalId, input.attachmentId),
          ),
        ); // fork-hook: zmux-estate/shared-grid-viewer-release
      }
    };
  };

  const attachStream: TerminalManager["Service"]["attachStream"] = (
    input,
    listener,
    registerCleanup,
    viewerId,
  ) => {
    const viewer = viewerId ?? `stream:${++anonymousViewerCount}`;
    let detach = () => {};
    const initial = (onAttachmentAcquired: () => void) =>
      Effect.suspend(() => {
        detach = retainViewerOnce(
          input,
          viewer,
          input.cols !== undefined && input.rows !== undefined
            ? { cols: input.cols, rows: input.rows }
            : null,
        );
        return openOrAttachForStream(input, onAttachmentAcquired);
      }); // fork-hook: zmux-estate/stream-attachment-open
    return streamSession(
      input,
      initial,
      listener,
      registerCleanup &&
        ((stop) =>
          registerCleanup(() => {
            stop();
            detach();
          })),
    ).pipe(
      Effect.map((stop) => () => {
        stop();
        detach();
      }),
      Effect.onError(() => Effect.sync(detach)),
    );
  };

  const observeStream: TerminalManager["Service"]["observeStream"] = (
    input,
    listener,
    registerCleanup,
  ) =>
    streamSession(
      input,
      requireSession(input.threadId, input.terminalId).pipe(
        Effect.map((session) => snapshot(session, input.supportsSnapshotSequenceState)),
      ),
      listener,
      registerCleanup,
    );

  const resyncStream: TerminalManager["Service"]["resyncStream"] = (
    input,
    listener,
    registerCleanup,
  ) =>
    streamSession(
      input,
      getSession(input.threadId, input.terminalId).pipe(
        Effect.map((session) =>
          Option.isSome(session)
            ? snapshot(session.value, input.supportsSnapshotSequenceState)
            : null,
        ),
      ),
      listener,
      registerCleanup,
    );

  const attachOutputStream: TerminalManager["Service"]["attachOutputStream"] = (
    input,
    viewerId,
  ) => {
    const { maxHistoryBytes, supportsSnapshotSequenceState } = input;
    const retained = (listener: (event: TerminalAttachStreamEvent) => Effect.Effect<void>) =>
      maxHistoryBytes === undefined
        ? listener
        : (event: TerminalAttachStreamEvent) => {
            if (!("snapshot" in event)) return listener(event);
            const retained = retainTerminalSnapshotHistory(event.snapshot.history, maxHistoryBytes);
            return listener({
              ...event,
              snapshot: {
                ...event.snapshot,
                ...(supportsSnapshotSequenceState ? retained : { history: retained.history }),
              },
            });
          };
    const sessionKey = toSessionKey(input.threadId, input.terminalId);
    let behind = false;
    let ended = false;
    const setBehind = (value: boolean) => {
      if (ended || behind === value) return;
      behind = value;
      const viewer = terminalViewers.get(sessionKey)?.get(viewerId);
      if (!viewer) return;
      viewer.behindStreams += value ? 1 : -1;
    };
    // The output queue stops a subscription when it overflows or the stream ends; the viewer is
    // live again once it pulls far enough to start the resync. Ending only marks it behind until
    // the release below, and ownership moves only when another viewer answers meanwhile.
    const stopsBehind = (registerCleanup: (stop: () => void) => void) => (stop: () => void) =>
      registerCleanup(() => {
        stop();
        setBehind(true);
      });
    return Stream.unwrap(
      Effect.acquireRelease(
        Effect.sync(() => retainViewerOnce(input, viewerId, null)),
        (release) =>
          Effect.sync(() => {
            setBehind(false);
            ended = true;
            release();
          }),
      ).pipe(
        Effect.as(
          terminalOutputStream(
            (listener, registerCleanup) =>
              attachStream(input, retained(listener), stopsBehind(registerCleanup), viewerId),
            (listener, registerCleanup) =>
              Effect.suspend(() => {
                setBehind(false);
                return resyncStream(input, retained(listener), stopsBehind(registerCleanup));
              }),
          ),
        ),
      ),
    );
  };

  const subscribeMetadata: TerminalManager["Service"]["subscribeMetadata"] = (listener) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const queue = yield* Queue.dropping<TerminalMetadataChange>(
          MAX_PENDING_TERMINAL_METADATA_CHANGES,
        );
        let needsSnapshot = false;
        const offer = (change: TerminalMetadataChange) => {
          if (!Queue.offerUnsafe(queue, change)) needsSnapshot = true;
        };
        const stop = () => {
          metadataListeners.delete(offer);
          Queue.shutdownUnsafe(queue);
        };
        metadataListeners.add(offer);

        // Buffer changes during snapshot delivery and drain them before later arrivals.
        const snapshot = listMetadata.pipe(
          Effect.flatMap((terminals) => listener({ type: "snapshot", terminals, managerId })),
        );

        yield* restore(snapshot).pipe(Effect.onError(() => Effect.sync(stop)));
        const recover = Queue.clear(queue).pipe(
          Effect.andThen(
            Effect.suspend(() => {
              // Drops before this point are covered by the snapshot. Later drops require another.
              needsSnapshot = false;
              return snapshot;
            }),
          ),
          Effect.onError(() =>
            Effect.sync(() => {
              needsSnapshot = true;
            }),
          ),
        );
        const deliverChange = ({ type, threadId, terminalId }: TerminalMetadataChange) =>
          getSession(threadId, terminalId).pipe(
            Effect.flatMap((session) => {
              if (type === "removed") {
                return Option.isNone(session)
                  ? listener({ type: "remove", threadId, terminalId })
                  : Effect.void;
              }
              return Option.isSome(session)
                ? listener({ type: "upsert", terminal: summary(session.value) })
                : Effect.void;
            }),
          );
        const delivery = Queue.take(queue).pipe(
          Effect.flatMap((change) =>
            (needsSnapshot ? recover : deliverChange(change)).pipe(
              Effect.ignoreCause({ log: true }),
            ),
          ),
        );

        const worker = yield* Effect.forever(delivery).pipe(
          Effect.ensuring(Effect.sync(stop)),
          Effect.interruptible,
          Effect.forkIn(workerScope),
        );
        return () => {
          worker.interruptUnsafe();
          stop();
        };
      }),
    );

  const writeInput = Effect.fnUntraced(function* (
    input: TerminalWriteInput,
    viewerId: string | undefined,
    hold: { release?: (written: boolean) => void },
    canWrite: Effect.Effect<boolean> | undefined,
  ) {
    const terminalId = input.terminalId;
    const phase = input.bracketedPaste ?? input.plainWrite;
    const bracketed = input.bracketedPaste !== undefined;
    const found = yield* getSession(input.threadId, terminalId, input.attachmentId); // fork-hook: zmux-estate/terminal-write-lookup
    if (Option.isNone(found)) {
      if (input.expectedPid !== undefined) return yield* new TerminalProcessChangedError();
      return yield* new TerminalSessionLookupError({ threadId: input.threadId, terminalId });
    }
    const session = found.value;
    const process = session.process;
    if (
      input.expectedPid !== undefined &&
      (process?.pid !== input.expectedPid || session.status !== "running")
    ) {
      return yield* new TerminalProcessChangedError();
    }
    if (!process || session.status !== "running") {
      if (session.status === "exited") return;
      return yield* new TerminalNotRunningError({
        threadId: input.threadId,
        terminalId,
      });
    }
    if (input.reply && !acceptsQueryReply(toSessionKey(input.threadId, terminalId), viewerId)) {
      return;
    }
    const writeError = (cause: unknown) =>
      new TerminalWriteError({
        threadId: input.threadId,
        terminalId,
        terminalPid: process.pid,
        cause,
      });
    const writeData = (data: string, binary?: boolean) =>
      Effect.try({
        try: () => {
          session.inputCount += 1;
          process.write(PtyAdapter.ptyInput(data, binary));
        },
        catch: writeError,
      });
    if (
      phase &&
      (viewerId === undefined || input.binary || input.reply || (bracketed && input.plainWrite))
    ) {
      return yield* writeError("Invalid split terminal write");
    }
    if (phase === "continue" || phase === "end" || phase === "abort") {
      const paste = activePastes.get(process);
      if (!paste || paste.owner !== viewerId || paste.bracketed !== bracketed) {
        if (phase === "abort") return;
        return yield* writeError("Split terminal write is no longer active");
      }
      if (
        bracketed &&
        phase === "end" &&
        !(paste.trailingData + input.data).endsWith(TERMINAL_BRACKETED_PASTE_END)
      ) {
        return yield* writeError("Missing end of bracketed paste");
      }
      paste.lastWrite = clock.currentTimeMillisUnsafe();
      if (phase === "continue") {
        yield* writeData(input.data);
        paste.trailingData = (paste.trailingData + input.data).slice(-pasteEndOverlap);
        return;
      }
      if (phase !== "abort" || bracketed) {
        yield* writeData(phase === "abort" ? TERMINAL_BRACKETED_PASTE_END : input.data);
      }
      return releasePaste(process);
    }

    // A command can reach a new shell before its line editor reads raw. Only a line the kernel
    // would cut waits for that, so a startup prompt can still be answered.
    if (!input.reply && canonicalLineBytes !== undefined) {
      // Input after a held line that has no Enter yet continues that line, so it keeps its place.
      let held = heldLines.get(process);
      // Ctrl+C or Ctrl+D cancels the held line and reaches the shell at once.
      if (held && /[\x03\x04]/.test(input.data)) {
        Deferred.doneUnsafe(held.cancel, Effect.void);
        held = undefined;
      }
      while (held) {
        const written = yield* Deferred.await(held.written);
        if (session.process !== process || session.status !== "running") {
          return yield* new TerminalNotRunningError({ threadId: input.threadId, terminalId });
        }
        if (!written) return;
        held = heldLines.get(process);
      }
      const overlong = exceedsCanonicalLine(input.data);
      const raw =
        firstInputs.get(process) ??
        (overlong || !watchedInputs.has(process) ? yield* watchRawInput(session, process) : true);
      if (overlong && raw !== true) {
        // A split write's first chunk stays cancellable even when it happens to end a line.
        const line =
          /[\r\n]$/.test(input.data) && phase !== "start"
            ? undefined
            : { written: Deferred.makeUnsafe<boolean>(), cancel: Deferred.makeUnsafe<void>() };
        if (line) {
          heldLines.set(process, line);
          hold.release = (written) => {
            if (heldLines.get(process) === line) heldLines.delete(process);
            Deferred.doneUnsafe(line.written, Effect.succeed(written));
          };
        }
        const ready = yield* line
          ? Effect.raceFirst(
              Deferred.await(raw),
              Deferred.await(line.cancel).pipe(Effect.as("cancelled" as const)),
            )
          : Deferred.await(raw);
        if (ready === "cancelled") {
          return yield* writeError("Input cancelled before the shell was ready");
        }
        if (session.process !== process || session.status !== "running") {
          return yield* new TerminalNotRunningError({ threadId: input.threadId, terminalId });
        }
        if (!ready) {
          return yield* writeError("The shell reads whole lines and would cut this input");
        }
      }
    }

    // A write that waits for a paste belongs to the same PTY even if its session restarts.
    while (true) {
      const active = activePastes.get(process);
      if (active) {
        if (phase === "start" && active.owner === viewerId) {
          return yield* writeError("Split terminal write already active");
        }
        yield* Deferred.await(active.finished);
        if (session.process !== process || session.status !== "running") {
          return yield* new TerminalNotRunningError({ threadId: input.threadId, terminalId });
        }
        continue;
      }
      if (canWrite === undefined) break;
      if (!(yield* canWrite)) return false;
      if (session.process !== process || session.status !== "running") {
        return yield* new TerminalProcessChangedError();
      }
      if (!activePastes.has(process)) break;
    }
    if (phase !== "start" || viewerId === undefined) {
      yield* writeData(input.data, input.binary);
      return true;
    }
    if (bracketed && !input.data.startsWith(TERMINAL_BRACKETED_PASTE_START)) {
      return yield* writeError("Missing start of bracketed paste");
    }

    const paste = {
      owner: viewerId,
      bracketed,
      finished: Deferred.makeUnsafe<void>(),
      lastWrite: clock.currentTimeMillisUnsafe(),
      trailingData: input.data.slice(-pasteEndOverlap),
    };
    // A disconnected sender cannot close its bracket. Close it on the original PTY
    // before releasing queued input, even when the rest of the paste never arrives.
    yield* Effect.uninterruptible(
      Effect.gen(function* () {
        yield* writeData(input.data);
        activePastes.set(process, paste);
        yield* Effect.gen(function* () {
          while (activePastes.get(process) === paste && session.process === process) {
            const remaining = paste.lastWrite + pasteIdleMillis - clock.currentTimeMillisUnsafe();
            if (remaining <= 0) {
              if (bracketed) {
                yield* writeData(TERMINAL_BRACKETED_PASTE_END).pipe(
                  Effect.ignoreCause({ log: true }),
                );
              }
              break;
            }
            const finished = yield* Deferred.await(paste.finished).pipe(
              Effect.timeoutOption(Duration.millis(remaining)),
            );
            if (Option.isSome(finished)) return;
          }
          if (activePastes.get(process) === paste) releasePaste(process);
        }).pipe(Effect.interruptible, Effect.forkIn(workerScope));
      }),
    );
  });

  const performWrite = Effect.fn("terminal.write")(function* (
    input: TerminalWriteInput,
    viewerId?: string,
    canWrite?: Effect.Effect<boolean>,
  ) {
    const hold: { release?: (written: boolean) => void } = {};
    // A held line lets later input through only once it is written or has failed.
    return yield* writeInput(input, viewerId, hold, canWrite).pipe(
      Effect.onExit((exit) =>
        Effect.sync(() => hold.release?.(Exit.isSuccess(exit) && exit.value !== false)),
      ),
    );
  });
  const write: TerminalManager["Service"]["write"] = (input, viewerId) =>
    performWrite(input, viewerId).pipe(Effect.asVoid);
  const writeAuthorized: TerminalManager["Service"]["writeAuthorized"] = (input, canWrite) =>
    performWrite(input, undefined, canWrite).pipe(Effect.map((result) => result === true));

  const resizeLocked = Effect.fn("terminal.resize")(function* (
    input: TerminalResizeInput,
    viewerId: string | undefined,
  ) {
    const sessionKey = toSessionKey(input.threadId, input.terminalId, input.attachmentId); // fork-hook: zmux-estate/shared-grid-resize-key
    const viewer =
      viewerId === undefined ? undefined : terminalViewers.get(sessionKey)?.get(viewerId);
    if (viewer) {
      viewer.grid = { cols: input.cols, rows: input.rows };
      return yield* applySharedGrid(input.threadId, input.terminalId, input.attachmentId); // fork-hook: zmux-estate/shared-grid-resize
    }
    // A caller that is not attached cannot override the viewers that are.
    if (sharedViewerGrid(sessionKey)) return;
    const session = yield* getSession(input.threadId, input.terminalId, input.attachmentId); // fork-hook: zmux-estate/shared-grid-resize-session
    if (Option.isNone(session)) {
      return;
    }
    const process = session.value.process;
    if (
      !process ||
      session.value.status !== "running" ||
      (session.value.cols === input.cols && session.value.rows === input.rows)
    ) {
      return;
    }
    yield* resizeSession(session.value, process, input.cols, input.rows);
  });

  const resize: TerminalManager["Service"]["resize"] = (input, viewerId) =>
    withThreadLock(input.threadId, resizeLocked(input, viewerId));

  const clear: TerminalManager["Service"]["clear"] = (input) =>
    withThreadLock(
      input.threadId,
      Effect.gen(function* () {
        const terminalId = input.terminalId;
        const session = yield* requireSession(input.threadId, terminalId, input.attachmentId);
        let queuedExit: PendingProcessEvent | undefined;
        // Discard pre-clear output while keeping the parser in sync with the PTY.
        for (const event of session.pendingProcessEvents.slice(session.pendingProcessEventIndex)) {
          if (event?.type === "exit") {
            queuedExit = event;
            session.pendingHistoryControlSequence = "";
            break;
          }
          if (event?.type === "output") {
            session.pendingHistoryControlSequence = sanitizeTerminalHistoryChunk(
              session.pendingHistoryControlSequence,
              event.data,
            ).pendingControlSequence;
          }
        }
        // Controls embedded in an unfinished CSI have already run before the clear.
        if (session.pendingHistoryControlSequence.startsWith("\u001b[")) {
          session.pendingHistoryControlSequence = session.pendingHistoryControlSequence.replace(
            /[\x00-\x0f]/g,
            "",
          );
        }
        session.history.clear();
        session.pendingProcessEvents = queuedExit ? [queuedExit] : [];
        session.pendingProcessEventIndex = 0;
        const eventStamp = advanceEventSequence(session);
        const pendingControlSequence = unfinishedSequenceReplay(
          session.pendingHistoryControlSequence,
        );
        // A drain waits for the key to go idle, which never happens while the shell keeps
        // printing; every reader of the file flushes it first.
        yield* persistWorker.enqueue(
          toSessionKey(input.threadId, terminalId, session.attachmentId),
          {
            history: session.history,
            immediate: true,
          },
        ); // fork-hook: zmux-estate/clear-attachment-history
        yield* publishEvent({
          type: "cleared",
          threadId: input.threadId,
          terminalId,
          ...(session.attachmentId ? { attachmentId: session.attachmentId } : {}),
          sequence: eventStamp.sequence,
          ...(pendingControlSequence === "" ? {} : { pendingControlSequence }),
        });
      }),
    );

  const close: TerminalManager["Service"]["close"] = (input) =>
    withThreadLock(
      input.threadId,
      Effect.gen(function* () {
        if (input.terminalId) {
          yield* closeSession(
            input.threadId,
            input.terminalId,
            input.attachmentId ?? null,
            input.deleteHistory === true,
          );
          return;
        }

        const threadSessions = (yield* sessionsForThread(input.threadId)).filter(
          (session) =>
            input.attachmentId === undefined || session.attachmentId === input.attachmentId,
        );
        const retainedSessions = yield* readManagerState.pipe(
          Effect.map((state) =>
            [...state.retainedManagedSessions.values()].filter(
              (session) =>
                session.threadId === input.threadId &&
                (input.attachmentId === undefined || session.attachmentId === input.attachmentId),
            ),
          ),
        );
        const attachments = new Map<
          string,
          Pick<RetainedManagedSessionIdentity, "terminalId" | "attachmentId">
        >([
          ...threadSessions.map(
            (session) =>
              [
                toSessionKey(session.threadId, session.terminalId, session.attachmentId),
                session,
              ] as const,
          ),
          ...retainedSessions.map(
            (session) =>
              [
                toSessionKey(session.threadId, session.terminalId, session.attachmentId),
                session,
              ] as const,
          ),
        ]);
        yield* Effect.forEach(
          attachments.values(),
          (session) =>
            closeSession(input.threadId, session.terminalId, session.attachmentId, false),
          { discard: true },
        );

        if (input.deleteHistory && input.attachmentId === undefined) {
          yield* deleteAllHistoryForThread(input.threadId);
        }
      }),
    );

  const closeIdle: TerminalManager["Service"]["closeIdle"] = (input) =>
    withThreadLock(
      input.threadId,
      Effect.gen(function* () {
        const running = (yield* sessionsForThread(input.threadId)).filter(
          (session): session is TerminalSessionState & { pid: number } =>
            session.status === "running" &&
            Number.isInteger(session.pid) &&
            (input.terminalId === undefined || session.terminalId === input.terminalId),
        );
        if (running.length === 0) return;
        const marks = new Map(
          running.map((session) => [session.terminalId, terminalActivityMark(session)]),
        );
        // Inspect now so commands started after the last poll still protect their terminals.
        const { inspector: inspectorResult } = yield* acquireSubprocessInspector(
          platform === "win32" ? CLOSE_IDLE_QUERY_TIMEOUT.win32 : CLOSE_IDLE_QUERY_TIMEOUT.posix,
        );
        const inspector = yield* Effect.fromResult(inspectorResult);
        yield* Effect.forEach(
          running,
          (session) =>
            inspector(session.pid, session.shell).pipe(
              Effect.flatMap(
                (result) =>
                  result.hasRunningSubprocess ||
                  terminalActivityMark(session) !== marks.get(session.terminalId)
                    ? Effect.void
                    : closeSession(input.threadId, session.terminalId, session.attachmentId, false), // fork-hook: zmux-estate/close-idle-attachment
              ),
            ),
          { discard: true },
        );
      }),
    ).pipe(
      Effect.catch((error) =>
        Effect.logWarning("failed to close idle terminals", {
          threadId: input.threadId,
          error: error.message,
        }),
      ),
    );

  const closeOnSettle = Effect.fn("terminal.closeOnSettle")(function* (input: {
    readonly threadId: string;
  }) {
    yield* withThreadLock(
      input.threadId,
      Effect.gen(function* () {
        const sessions = yield* sessionsForThread(input.threadId);
        yield* Effect.forEach(
          sessions.filter((session) => session.stopOnSettle),
          (session) =>
            closeSession(input.threadId, session.terminalId, session.attachmentId, false), // fork-hook: zmux-estate/close-on-settle-attachment
          { discard: true },
        );
      }),
    );
    yield* closeIdle(input);
  });

  const hasActiveSubprocess = Effect.fn("terminal.hasActiveSubprocess")(function* (input: {
    readonly threadId: string;
  }) {
    // Settling closes stopOnSettle sessions, so their work must not hold settlement back.
    const running = (yield* sessionsForThread(input.threadId)).filter(
      (session): session is TerminalSessionState & { pid: number } =>
        session.status === "running" && Number.isInteger(session.pid) && !session.stopOnSettle,
    );
    if (running.length === 0) return false;
    const { inspector } = yield* acquireSubprocessInspector(
      platform === "win32" ? CLOSE_IDLE_QUERY_TIMEOUT.win32 : CLOSE_IDLE_QUERY_TIMEOUT.posix,
    );
    // A failed process query falls back to the last poll's answer.
    const isActive = (session: (typeof running)[number]) =>
      Result.isFailure(inspector)
        ? Effect.succeed(session.hasRunningSubprocess)
        : inspector.success(session.pid, session.shell).pipe(
            Effect.map((result) => result.hasRunningSubprocess),
            Effect.orElseSucceed(() => session.hasRunningSubprocess),
          );
    return Option.isSome(yield* Effect.findFirst(running, isActive));
  });
  const releaseSettledManagedAttachments = makeSettlementAttachmentReleaseFork({
    sessionsForThread,
    suspend: (session) => updateManagedAttachment(session, { type: "settle-released" }),
    withThreadLock,
    processKillGraceMs,
  }); // fork-hook: zmux-estate/settled-lane-release-implementation

  const closeSettledManagedAttachments = makeSettledSessionCloseFork({
    viewers: readManagerState.pipe(
      Effect.map((state) => [
        ...state.sessions.values(),
        ...state.retainedManagedSessions.values(),
      ]),
    ),
    close: (viewer) =>
      close({
        threadId: viewer.threadId,
        terminalId: viewer.terminalId,
        ...(viewer.attachmentId ? { attachmentId: viewer.attachmentId } : {}),
        deleteHistory: true,
      }),
  }); // fork-hook: zmux-estate/settled-lane-close-implementation

  return TerminalManager.of({
    open,
    getShell,
    attachStream,
    attachOutputStream,
    observeStream,
    resyncStream,
    write,
    writeAuthorized,
    resize,
    clear,
    close,
    closeIdle,
    closeOnSettle,
    hasActiveSubprocess,
    releaseSettledManagedAttachments, // fork-hook: zmux-estate/settled-lane-release-service
    closeSettledManagedAttachments, // fork-hook: zmux-estate/settled-lane-close-service
    subscribe,
    listMetadata,
    subscribeMetadata,
  });
});

export const layer = (deriveConfigMap: typeof deriveProviderInstanceConfigMap) =>
  Layer.effect(TerminalManager, make(deriveConfigMap)).pipe(Layer.provide(ProcessRunner.layer));
