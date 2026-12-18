import { describe, expect, it } from "vitest";
import {
  BudgetExceededError,
  ConfigError,
  DebtShiftError,
  ExternalServiceError,
  GuardBlockedError,
  StopRequestedError,
  USAGE_LIMIT_RETRY_MINUTES,
  UsageLimitError,
} from "../src/errors.js";

describe("errors", () => {
  it.each([
    [new ConfigError(["a: bad", "b: bad"]), "CONFIG_INVALID", "invalid configuration: a: bad; b: bad"],
    [new ExternalServiceError("github", "HTTP 500", { status: 500 }), "EXTERNAL_SERVICE", "github: HTTP 500"],
    [new GuardBlockedError("repo_safety", "x:1"), "GUARD_BLOCKED", "repo_safety: x:1"],
    [new BudgetExceededError("tirion_minutes", 118, 120), "BUDGET_EXCEEDED", "tirion_minutes used=118 limit=120"],
    [new StopRequestedError("signal"), "STOP_REQUESTED", "stop requested by signal"],
    [new UsageLimitError("tirion", "resets in 2h"), "USAGE_LIMIT", "usage_limit from tirion: resets in 2h"],
  ])("%s has its code and reason", (error, code, reason) => {
    expect(error).toBeInstanceOf(DebtShiftError);
    expect(error).toMatchObject({ code, reason, message: reason, name: error.constructor.name });
  });

  it("keeps the cause", () => {
    const cause = new Error("inner");
    expect(new UsageLimitError("claude", "x", { cause }).cause).toBe(cause);
    expect(USAGE_LIMIT_RETRY_MINUTES).toBe(15);
  });
});
