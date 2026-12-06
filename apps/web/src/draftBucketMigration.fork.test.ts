import { MemoryStorage as Storage } from "./testStorage.fork";
import { describe, expect, it } from "vite-plus/test";

import { migrateDraftBuckets } from "./draftBucketMigration.fork";

const KEY = "t3code:composer-drafts:v1";
const PROJECT_KEY = `${KEY}:project:env-1:project%20one`;
const WINDOW_KEY = `${KEY}:window:token-1`;

const bucket = (state: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ state, version: 9, ...extra });

const read = (storage: Storage, key: string) => JSON.parse(storage.getItem(key) ?? "null");

describe("migrateDraftBuckets", () => {
  it("finds an old window-scoped unsent draft under the shared key", () => {
    const storage = new Storage();
    storage.setItem(
      KEY,
      bucket({
        draftsByThreadKey: { "thread:a": { prompt: "thread text" } },
        stickyActiveProvider: "codex",
      }),
    );
    storage.setItem(
      WINDOW_KEY,
      bucket(
        {
          draftsByThreadKey: { "draft:s1": { prompt: "window text" } },
          draftThreadsByThreadKey: { "draft:s1": { projectId: "p1" } },
          logicalProjectDraftThreadKeyByLogicalProjectKey: { p1: "draft:s1" },
        },
        { touchedAt: 42, restorable: true },
      ),
    );

    migrateDraftBuckets(storage, KEY);

    expect(storage.getItem(WINDOW_KEY)).toBeNull();
    expect(read(storage, KEY)).toEqual({
      state: {
        draftsByThreadKey: {
          "thread:a": { prompt: "thread text" },
          "draft:s1": { prompt: "window text" },
        },
        draftThreadsByThreadKey: { "draft:s1": { projectId: "p1" } },
        logicalProjectDraftThreadKeyByLogicalProjectKey: { p1: "draft:s1" },
        stickyActiveProvider: "codex",
      },
      version: 9,
    });
  });

  it("folds project and project-window buckets in; existing entries win", () => {
    const storage = new Storage();
    storage.setItem(KEY, bucket({ draftsByThreadKey: { "thread:shared": { prompt: "base" } } }));
    storage.setItem(
      PROJECT_KEY,
      bucket(
        {
          draftsByThreadKey: {
            "thread:shared": { prompt: "project copy" },
            "thread:b": { prompt: "b" },
          },
        },
        { version: 8 },
      ),
    );
    storage.setItem(
      `${PROJECT_KEY}:window:token-2`,
      bucket({ draftsByThreadKey: { "draft:s2": { prompt: "s2" } } }),
    );

    migrateDraftBuckets(storage, KEY);

    expect(storage.length).toBe(1);
    expect(read(storage, KEY)).toMatchObject({
      state: {
        draftsByThreadKey: {
          "thread:shared": { prompt: "base" },
          "thread:b": { prompt: "b" },
          "draft:s2": { prompt: "s2" },
        },
      },
      version: 8,
    });
  });

  it("leaves an unreadable bucket in place", () => {
    const storage = new Storage();
    storage.setItem(WINDOW_KEY, "{not json");

    migrateDraftBuckets(storage, KEY);

    expect(storage.getItem(WINDOW_KEY)).toBe("{not json");
    expect(storage.getItem(KEY)).toBeNull();
  });

  it("keeps the source when the shared write fails", () => {
    const storage = new Storage();
    storage.setItem(WINDOW_KEY, bucket({ draftsByThreadKey: { "draft:s1": { prompt: "a" } } }));
    const failing = {
      get length() {
        return storage.length;
      },
      key: (index: number) => storage.key(index),
      getItem: (key: string) => storage.getItem(key),
      removeItem: (key: string) => storage.removeItem(key),
      setItem: () => {
        throw new Error("quota");
      },
    };

    migrateDraftBuckets(failing, KEY);

    expect(read(storage, WINDOW_KEY).state.draftsByThreadKey).toEqual({
      "draft:s1": { prompt: "a" },
    });
  });
});
