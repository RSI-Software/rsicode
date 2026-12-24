import type { ColleagueFork } from "@t3tools/contracts/collaborator.fork";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { createColleagueAttacherFork } from "./colleagueAttach.fork";

const jordan = {
  subject: "colleague:jordan",
  name: "Jordan",
  environmentId: EnvironmentId.make("jordan"),
  url: "http://jordan.test",
  savedAt: "2026-11-27T00:00:00.000Z",
  threadIds: [],
} as unknown as ColleagueFork;
const list = [jordan];
const none = new Set<EnvironmentId>();

describe("createColleagueAttacherFork", () => {
  it("pairs a refused colleague again only after a merge there changed my subject", async () => {
    const saved: string[] = [];
    const attachColleagues = createColleagueAttacherFork(new Map(), (_, subject) =>
      saved.push(subject),
    );
    const attempts: string[] = [];
    const jordanHere = new Set([jordan.environmentId]);
    const run = (theirSubject: string, known: ReadonlySet<EnvironmentId>, retry: number) =>
      attachColleagues({
        colleagues: [{ ...jordan, theirSubject }],
        known,
        refused: known,
        retry,
        attach: async (colleague) => attempts.push(colleague.theirSubject!) > 0,
      });

    await run("me:laptop", none, 0);
    expect(attempts).toEqual(["me:laptop"]);

    // Jordan revoked this device: the same subject, so it stays revoked.
    await run("me:laptop", jordanHere, 1);
    expect(attempts).toEqual(["me:laptop"]);

    // A merge at Jordan's moved me to another subject and ended this pairing.
    await run("me:desk", jordanHere, 2);
    expect(attempts).toEqual(["me:laptop", "me:desk"]);
    expect(saved).toEqual(["me:laptop", "me:desk"]);
  });

  it("leaves a refused colleague alone when the server sends no subject", async () => {
    const attachColleagues = createColleagueAttacherFork(new Map(), () => {});
    const attempts: string[] = [];
    const jordanHere = new Set([jordan.environmentId]);
    await attachColleagues({
      colleagues: list,
      known: jordanHere,
      refused: jordanHere,
      retry: 0,
      attach: async (colleague) => attempts.push(colleague.name) > 0,
    });
    expect(attempts).toEqual([]);
  });

  it("tries an unattached colleague again on the next retry, with the same list", async () => {
    const attachColleagues = createColleagueAttacherFork(new Map(), () => {});
    const attempts: string[] = [];
    const run = (retry: number) =>
      attachColleagues({
        colleagues: list,
        known: none,
        refused: none,
        retry,
        attach: async (colleague) => attempts.push(colleague.name) > 0,
      });

    await run(0);
    await run(0);
    expect(attempts).toEqual(["Jordan"]);

    await run(1);
    expect(attempts).toEqual(["Jordan", "Jordan"]);
  });

  it("keeps one attach in flight per colleague", async () => {
    const attachColleagues = createColleagueAttacherFork(new Map(), () => {});
    const attempts: Array<() => void> = [];
    const run = (colleagues: ReadonlyArray<ColleagueFork>, retry: number) =>
      attachColleagues({
        colleagues,
        known: none,
        refused: none,
        retry,
        attach: () => new Promise<boolean>((resolve) => attempts.push(() => resolve(true))),
      });

    const first = run(list, 0);
    void run([...list], 1);
    expect(attempts).toHaveLength(1);

    attempts[0]!();
    await first;
    void run(list, 1);
    expect(attempts).toHaveLength(2);
  });
});
