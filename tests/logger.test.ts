import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRunLogger } from "../src/logging/logger.js";
import { createRedactor } from "../src/logging/redact.js";
import { tempDir } from "./helpers.js";

const SECRET = "very-secret-value";
const open = (runsDir: string, runDate = "2026-12-20") =>
  createRunLogger({ runsDir, runDate, runId: "r-20261220", redactor: createRedactor([SECRET], "/home/me") });
const lines = (dir: string, file: string) => readFileSync(join(dir, file), "utf8").trimEnd().split("\n");

describe("createRunLogger", () => {
  it("writes the same redacted event to both files", () => {
    const logger = open(tempDir());
    logger.log({ level: "WARN", agent: "orch", event: "PAUSE", reason: "usage_limit", data: { note: SECRET } });
    const event = JSON.parse(lines(logger.dir, "events.jsonl")[0] ?? "") as Record<string, unknown>;
    expect(event).toMatchObject({ event: "PAUSE", runId: "r-20261220", data: { note: "[redacted]" } });
    expect(lines(logger.dir, "night.log")[0]).toMatch(/ WARN {2}orch {2}PAUSE note=\[redacted\] reason=usage_limit$/);
  });

  it("rejects an invalid event, such as a PAUSE without a reason", () => {
    const logger = open(tempDir());
    expect(() => logger.log({ level: "INFO", agent: "orch", event: "PAUSE" })).toThrow(/check: reason/);
    expect(readFileSync(join(logger.dir, "events.jsonl"), "utf8")).toBe("");
  });

  it("keeps earlier lines after a restart and ends a half-written one", () => {
    const runs = tempDir();
    const first = open(runs);
    first.log({ level: "INFO", agent: "run", event: "START" });
    appendFileSync(join(first.dir, "events.jsonl"), '{"ts":"cut');
    open(runs).log({ level: "INFO", agent: "run", event: "RESUME" });
    const events = lines(first.dir, "events.jsonl");
    expect(events).toHaveLength(3);
    expect(JSON.parse(events[2] ?? "")).toMatchObject({ event: "RESUME" });
    expect(lines(first.dir, "night.log")).toHaveLength(2);
  });

  it("refuses a run date that is not a date", () => {
    expect(() => open(tempDir(), "../x")).toThrow(/YYYY-MM-DD/);
  });
});
