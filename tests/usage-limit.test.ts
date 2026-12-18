import { describe, expect, it } from "vitest";
import { claudeUsageLimit, tirionUsageLimit } from "../src/integrations/usage-limit.js";

describe("claudeUsageLimit", () => {
  it.each([
    { status: 429, type: null, message: "slow down" },
    { status: null, type: "rate_limit_error", message: "" },
    { status: undefined, type: undefined, message: "You've hit your weekly limit" },
    { status: null, type: null, message: "Claude usage limit reached" },
  ])("recognises %o", (failure) => {
    expect(claudeUsageLimit(failure)).toMatchObject({ code: "USAGE_LIMIT", source: "claude" });
  });

  it("does not mistake the observed unknown-model failure for a limit", () => {
    const message = "There's an issue with the selected model (no-such-model). It may not exist.";
    expect(claudeUsageLimit({ status: 404, type: "not_found_error", message })).toBeUndefined();
  });
});

describe("tirionUsageLimit", () => {
  it("keeps only the line that names the limit", () => {
    const error = tirionUsageLimit("tirion: session x\nerror: quota exhausted; resets in 2h (04:00)\nmore");
    expect(error?.detail).toBe("error: quota exhausted; resets in 2h (04:00)");
  });

  it("ignores other failures", () => {
    expect(tirionUsageLimit("permission: shell, denied under fail-on-ask")).toBeUndefined();
  });
});
