import { describe, expect, it } from "vitest";
import { ExternalServiceError, UsageLimitError } from "../src/errors.js";
import { backoffMs, MAX_SERVER_WAIT_MS, withRetry } from "../src/integrations/retry.js";
import { callLogTo } from "../src/logging/call-log.js";
import type { LogInput } from "../src/logging/logger.js";
import { fastRetry } from "./helpers.js";

const flaky = (retryAfterMs?: number) =>
  new ExternalServiceError("github", "HTTP 503", {
    status: 503,
    retryable: true,
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
  });

/** Fails with each error in turn, then answers "ok". */
function failing(...errors: Error[]) {
  let calls = 0;
  const call = () => {
    const error = errors[calls++];
    return error === undefined ? Promise.resolve("ok") : Promise.reject(error);
  };
  return { call, count: () => calls };
}

describe("withRetry", () => {
  it("backs off exponentially and logs every attempt", async () => {
    const retry = fastRetry();
    const { call } = failing(flaky(), flaky(), flaky());
    await expect(withRetry("github", "x", retry.deps, call)).resolves.toBe("ok");
    expect(retry.waits).toEqual([500, 1000, 2000]);
    expect(retry.records.map((r) => [r.attempt, r.ok, r.status])).toEqual([
      [1, false, 503],
      [2, false, 503],
      [3, false, 503],
      [4, true, undefined],
    ]);
  });

  it("gives up after 3 retries with the last error", async () => {
    const retry = fastRetry();
    const { call, count } = failing(flaky(), flaky(), flaky(), flaky(), flaky());
    await expect(withRetry("github", "x", retry.deps, call)).rejects.toThrow("HTTP 503");
    expect(count()).toBe(4);
  });

  it("waits as long as the service asks, unless that is too long", async () => {
    const retry = fastRetry();
    await withRetry("github", "x", retry.deps, failing(flaky(7_000)).call);
    expect(retry.waits).toEqual([7_000]);
    const { call, count } = failing(flaky(MAX_SERVER_WAIT_MS + 1));
    await expect(withRetry("github", "x", retry.deps, call)).rejects.toThrow();
    expect(count()).toBe(1);
  });

  it.each([new UsageLimitError("tirion", "resets in 2h"), new ExternalServiceError("git", "no"), new Error("bug")])(
    "never repeats %s",
    async (error) => {
      const { call, count } = failing(error);
      await expect(withRetry("tirion", "x", fastRetry().deps, call)).rejects.toBe(error);
      expect(count()).toBe(1);
    },
  );

  it("adds jitter and has an upper limit", () => {
    expect(backoffMs(1, () => 0)).toBe(500);
    expect(backoffMs(1, () => 0.999)).toBe(1000);
    expect(backoffMs(20, () => 0.999)).toBeLessThanOrEqual(30_000);
  });
});

describe("callLogTo", () => {
  it("turns an attempt into a log event", () => {
    const events: LogInput[] = [];
    const log = callLogTo({ log: (event) => void events.push(event) }, "fixer", "t");
    log({ service: "git", operation: "push", attempt: 1, ok: false, durationMs: 5, reason: "git: no", retryInMs: 500 });
    callLogTo(
      { log: (event) => void events.push(event) },
      "orch",
    )({
      service: "git",
      operation: "push",
      attempt: 2,
      ok: true,
      durationMs: 5,
    });
    expect(events[0]).toEqual({
      level: "WARN",
      agent: "fixer",
      event: "CALL",
      targetId: "t",
      reason: "git: no",
      data: { service: "git", operation: "push", attempt: 1, ok: false, durationMs: 5, retryInMs: 500 },
    });
    expect(events[1]).toMatchObject({ level: "INFO", agent: "orch" });
  });
});
