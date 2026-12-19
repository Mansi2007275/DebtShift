import { describe, expect, it } from "vitest";
import type { MemoryRecord } from "@future-agi/omega-memory";
import { LearningStore, type MemoryBackend } from "../src/memory/learning.js";

function fakeBackend(): MemoryBackend & { records: MemoryRecord[] } {
  const records: MemoryRecord[] = [];
  let nextId = 0;
  return {
    records,
    put(given) {
      const record: MemoryRecord = { ...given, id: `mem_${String(nextId++)}`, createdAt: "t", updatedAt: "t" };
      records.push(record);
      return Promise.resolve(record);
    },
    list() {
      return Promise.resolve(records);
    },
    update(id, patch) {
      const index = records.findIndex((r) => r.id === id);
      const current = records[index];
      if (index === -1 || current === undefined) return Promise.resolve(undefined);
      const updated: MemoryRecord = { ...current, ...patch, updatedAt: "t2" };
      records[index] = updated;
      return Promise.resolve(updated);
    },
  };
}

describe("LearningStore", () => {
  it("starts a rule at zero and accumulates every outcome", async () => {
    const store = new LearningStore({ filePath: "unused", workspaceId: "t1", store: fakeBackend() });
    expect(await store.statsOf("r1")).toEqual({ ready: 0, skipped: 0, mergedByHuman: 0, closedByHuman: 0 });
    await store.recordOutcome("r1", "skipped");
    await store.recordOutcome("r1", "skipped");
    await store.recordOutcome("r1", "ready");
    expect(await store.statsOf("r1")).toEqual({ ready: 1, skipped: 2, mergedByHuman: 0, closedByHuman: 0 });
  });

  it("writes one record per rule and updates it in place, not a growing pile", async () => {
    const backend = fakeBackend();
    const store = new LearningStore({ filePath: "unused", workspaceId: "t1", store: backend });
    await store.recordOutcome("r1", "skipped");
    await store.recordOutcome("r1", "skipped");
    await store.recordOutcome("r2", "ready");
    expect(backend.records).toHaveLength(2);
  });

  it("failedTwice is true once a rule has been skipped twice, not before", async () => {
    const store = new LearningStore({ filePath: "unused", workspaceId: "t1", store: fakeBackend() });
    expect(await store.failedTwice("r1")).toBe(false);
    await store.recordOutcome("r1", "skipped");
    expect(await store.failedTwice("r1")).toBe(false);
    await store.recordOutcome("r1", "skipped");
    expect(await store.failedTwice("r1")).toBe(true);
  });

  it("the skip-list holds every rule a human has closed at least once", async () => {
    const store = new LearningStore({ filePath: "unused", workspaceId: "t1", store: fakeBackend() });
    await store.recordOutcome("r1", "closed_by_human");
    await store.recordOutcome("r2", "merged_by_human");
    expect(await store.skipList()).toEqual(["r1"]);
  });

  it("keeps one target's rules apart from another's", async () => {
    const backend = fakeBackend();
    const a = new LearningStore({ filePath: "unused", workspaceId: "a", store: backend });
    const b = new LearningStore({ filePath: "unused", workspaceId: "b", store: backend });
    await a.recordOutcome("r1", "skipped");
    await a.recordOutcome("r1", "skipped");
    expect(await a.failedTwice("r1")).toBe(true);
    expect(await b.failedTwice("r1")).toBe(false);
  });
});
