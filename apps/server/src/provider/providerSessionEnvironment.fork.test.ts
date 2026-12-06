import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { it } from "@effect/vitest";
import type { ProjectId, ThreadId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import { ChildProcessSpawner } from "effect/process";
import { describe, expect } from "vite-plus/test";

import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import type { ProviderAdapterV2SessionRuntime } from "@t3tools/provider-core/server/ProviderAdapter";
import {
  codexThreadIdentityConfig,
  providerSessionIdentity,
  providerSessionProjectId,
  stripInheritedProviderEnvironment,
  withoutProviderSessionIdentity,
  withProviderSessionIdentity,
  withSessionIdentityWhenKnown,
  attachThreadProjects,
} from "@t3tools/provider-core/server/providerSessionEnvironment.fork";

const threadId = "thread-1" as ThreadId;
const projectId = "project-1" as ProjectId;
const leaked = {
  PATH: "/bin",
  T3CODE_PROJECT_ID: "parent-project",
  T3CODE_THREAD_ID: "parent-thread",
};

describe("provider session identity helpers", () => {
  it("removes both ids from a process every thread shares", () => {
    expect(withoutProviderSessionIdentity(leaked)).toEqual({ PATH: "/bin" });
  });

  it("leaves a spawn without a session as built", () => {
    const original = { ...leaked };
    expect(withSessionIdentityWhenKnown(leaked, undefined)).toBe(leaked);
    expect(withSessionIdentityWhenKnown(leaked, { threadId })).toEqual({
      PATH: "/bin",
      T3CODE_THREAD_ID: "thread-1",
    });
    expect(withSessionIdentityWhenKnown(leaked, { threadId, projectId })).toEqual({
      PATH: "/bin",
      T3CODE_PROJECT_ID: "project-1",
      T3CODE_THREAD_ID: "thread-1",
    });
    expect(leaked).toEqual(original);
  });

  it("falls back to the server process environment", () => {
    const env = withProviderSessionIdentity(undefined, { threadId });
    expect(env.PATH).toBe(process.env.PATH);
    expect(env.T3CODE_THREAD_ID).toBe("thread-1");
  });

  it("picks only the identity from a session input", () => {
    expect(
      providerSessionIdentity({ threadId, projectId, providerSessionId: "session-1" } as never),
    ).toEqual({ threadId, projectId });
  });
});

describe("stripInheritedProviderEnvironment", () => {
  it.effect(
    "drops inherited session ids, server runtime, and desktop launcher settings from the server environment",
    () =>
      Effect.gen(function* () {
        const environment: NodeJS.ProcessEnv = {
          ...leaked,
          T3CODE_PORT: "3773",
          T3CODE_HOST: "127.0.0.1",
          T3CODE_MODE: "web",
          T3CODE_NO_BROWSER: "true",
          T3CODE_HOME: "/home/user/.t3",
          T3CODE_DESKTOP_REMOTE_DEBUGGING_PORT: "9222",
          T3CODE_DESKTOP_USER_DATA_DIR: "/desktop/data",
          T3CODE_DESKTOP_DEVTOOLS: "0",
          T3CODE_DESKTOP_FUTURE_FLAG: "",
          t3code_desktop_windows_case: "1",
          T3CODE_DESKTOP: "not-prefixed",
          ANTHROPIC_API_KEY: "test-key",
        };
        yield* stripInheritedProviderEnvironment.pipe(
          Effect.provideService(HostProcess.Environment, environment),
        );
        expect(environment).toEqual({
          PATH: "/bin",
          T3CODE_HOME: "/home/user/.t3",
          T3CODE_DESKTOP: "not-prefixed",
          ANTHROPIC_API_KEY: "test-key",
        });
      }),
  );
});

describe("providerSessionProjectId", () => {
  const projections = <E>(shell: Effect.Effect<{ readonly projectId: ProjectId } | null, E>) => ({
    getThreadShell: () => shell,
  });

  it.effect("reads the owning project from the thread shell", () =>
    Effect.gen(function* () {
      expect(
        yield* providerSessionProjectId(projections(Effect.succeed({ projectId })), threadId),
      ).toEqual({ projectId });
    }),
  );

  it.effect("opens without a project when the thread is missing or unreadable", () =>
    Effect.gen(function* () {
      expect(yield* providerSessionProjectId(projections(Effect.succeed(null)), threadId)).toEqual(
        {},
      );
      expect(
        yield* providerSessionProjectId(projections(Effect.fail("projection down")), threadId),
      ).toEqual({});
    }),
  );
});

describe("codexThreadIdentityConfig", () => {
  it("sets both ids for the thread's shell commands", () => {
    expect(codexThreadIdentityConfig({ threadId, projectId })).toEqual({
      shell_environment_policy: {
        set: { T3CODE_PROJECT_ID: "project-1", T3CODE_THREAD_ID: "thread-1" },
      },
    });
  });

  it("sets only the thread id when the project is unknown, and nothing without a thread", () => {
    expect(codexThreadIdentityConfig({ threadId })).toEqual({
      shell_environment_policy: { set: { T3CODE_THREAD_ID: "thread-1" } },
    });
    expect(codexThreadIdentityConfig({})).toEqual({});
  });
});

describe("attachThreadProjects", () => {
  type Runtime = Pick<
    ProviderAdapterV2SessionRuntime,
    "providerSession" | "ensureThread" | "resumeThread" | "forkThread" | "rollbackThread"
  >;
  const otherThreadId = "thread-2" as ThreadId;
  const providerThread = (appThreadId: ThreadId | null) => ({ appThreadId }) as never;

  // One shared runtime, two threads from different projects, one thread unknown.
  const makeRuntime = () => {
    const seen: Array<{ readonly call: string; readonly projectId: unknown }> = [];
    const record = (call: string) => (input: { readonly projectId?: unknown }) => {
      seen.push({ call, projectId: input.projectId });
      return Effect.succeed(null);
    };
    const runtime = {
      providerSession: { extensionStatuses: [] },
      ensureThread: record("ensure"),
      resumeThread: record("resume"),
      forkThread: record("fork"),
      rollbackThread: record("rollback"),
    } as unknown as Runtime;
    const projections = {
      getThreadShell: (id: ThreadId) => Effect.succeed(id === threadId ? { projectId } : null),
    };
    attachThreadProjects(projections, runtime);
    return { seen, runtime };
  };

  it.effect("gives each thread call its own thread's project", () =>
    Effect.gen(function* () {
      const { seen, runtime } = makeRuntime();
      yield* runtime.ensureThread({ threadId } as never);
      yield* runtime.resumeThread({ providerThread: providerThread(threadId) } as never);
      yield* runtime.forkThread({ targetThreadId: threadId } as never);
      yield* runtime.rollbackThread({ providerThread: providerThread(threadId) } as never);
      expect(seen).toEqual([
        { call: "ensure", projectId },
        { call: "resume", projectId },
        { call: "fork", projectId },
        { call: "rollback", projectId },
      ]);
    }),
  );

  it.effect("passes no project for an unknown thread or one without an app thread", () =>
    Effect.gen(function* () {
      const { seen, runtime } = makeRuntime();
      yield* runtime.ensureThread({ threadId: otherThreadId, projectId } as never);
      yield* runtime.resumeThread({ providerThread: providerThread(null), projectId } as never);
      yield* runtime.forkThread({ targetThreadId: otherThreadId, projectId } as never);
      yield* runtime.rollbackThread({
        providerThread: providerThread(otherThreadId),
        projectId,
      } as never);
      expect(seen).toEqual([
        { call: "ensure", projectId: undefined },
        { call: "resume", projectId: undefined },
        { call: "fork", projectId: undefined },
        { call: "rollback", projectId: undefined },
      ]);
    }),
  );
});

describe("AcpSessionRuntime spawn environment", () => {
  // The server itself was launched from a tmux pane inside another T3-hosted agent.
  const ambient = {
    TMUX: "/tmp/tmux-1000/default,1,0",
    T3CODE_THREAD_ID: "ambient-thread",
    LD_LIBRARY_PATH: "/tmp/.mount-fixture/usr/lib",
  };
  // The runtime spreads the real process environment, so the test must set it.
  const applyAmbientEnvironment = () => {
    const previous = Object.fromEntries(
      Object.keys(ambient).map((name) => [name, process.env[name]]),
    );
    Object.assign(process.env, ambient);
    return () => {
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    };
  };
  const withAmbientEnvironment = Effect.acquireRelease(
    Effect.sync(applyAmbientEnvironment),
    (restore) => Effect.sync(restore),
  );

  const captureSpawnEnv = (options: Partial<AcpSessionRuntime.AcpSessionRuntimeOptions>) =>
    Effect.gen(function* () {
      yield* withAmbientEnvironment;
      let captured: NodeJS.ProcessEnv | undefined;
      const spawner = ChildProcessSpawner.make((command) => {
        captured = (
          command as unknown as { readonly options: { readonly env?: NodeJS.ProcessEnv } }
        ).options.env;
        return Effect.fail(
          PlatformError.systemError({
            _tag: "NotFound",
            module: "ChildProcess",
            method: "spawn",
            description: "captured",
          }),
        );
      });
      yield* AcpSessionRuntime.make({
        spawn: {
          command: process.execPath,
          args: [],
          env: leaked,
        },
        cwd: process.cwd(),
        clientInfo: { name: "t3-test", version: "0.0.0" },
        ...options,
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.ignore,
      );
      return captured;
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

  it.effect("gives a session agent its own identity over a leaked one", () =>
    Effect.gen(function* () {
      const env = yield* captureSpawnEnv({ sessionIdentity: { threadId, projectId } });
      expect(env?.T3CODE_PROJECT_ID).toBe("project-1");
      expect(env?.T3CODE_THREAD_ID).toBe("thread-1");
      expect(env?.PATH).toBe("/bin");
      expect(env).not.toHaveProperty("TMUX");
    }),
  );

  it.effect("removes a leaked id the session does not know", () =>
    Effect.gen(function* () {
      const env = yield* captureSpawnEnv({ sessionIdentity: { threadId } });
      expect(env?.T3CODE_THREAD_ID).toBe("thread-1");
      expect(env).not.toHaveProperty("T3CODE_PROJECT_ID");
    }),
  );

  it.effect("keeps a spawn without a session as its caller built it", () =>
    Effect.gen(function* () {
      const env = yield* captureSpawnEnv({});
      expect(env?.T3CODE_THREAD_ID).toBe("parent-thread");
      expect(env).not.toHaveProperty("LD_LIBRARY_PATH");
      const extended = yield* captureSpawnEnv({
        spawn: { command: process.execPath, args: [], env: leaked, extendEnv: true },
      });
      expect(extended?.LD_LIBRARY_PATH).toBe(ambient.LD_LIBRARY_PATH);
    }),
  );
});
