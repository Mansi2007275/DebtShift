/** Base class. `reason` is a short sentence that ends up in logs and reports, so it must never hold a secret. */
export class DebtShiftError extends Error {
  readonly code: string;
  readonly reason: string;

  constructor(code: string, reason: string, options?: ErrorOptions) {
    super(reason, options);
    this.name = new.target.name;
    this.code = code;
    this.reason = reason;
  }
}

export class ConfigError extends DebtShiftError {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super("CONFIG_INVALID", `invalid configuration: ${problems.join("; ")}`);
    this.problems = problems;
  }
}

export type ServiceName = "sonarqube" | "github" | "discord" | "git" | "claude" | "tirion" | "process";

export interface ServiceErrorOptions extends ErrorOptions {
  readonly status?: number;
  /** True only when repeating the call is safe and could help. */
  readonly retryable?: boolean;
  /** How long the service asked us to wait. */
  readonly retryAfterMs?: number;
}

export class ExternalServiceError extends DebtShiftError {
  readonly service: ServiceName;
  readonly status: number | undefined;
  readonly retryable: boolean;
  readonly retryAfterMs: number | undefined;

  constructor(service: ServiceName, detail: string, options?: ServiceErrorOptions) {
    super("EXTERNAL_SERVICE", `${service}: ${detail}`, options);
    this.service = service;
    this.status = options?.status;
    this.retryable = options?.retryable ?? false;
    this.retryAfterMs = options?.retryAfterMs;
  }
}

export class GuardBlockedError extends DebtShiftError {
  readonly rule: string;

  constructor(rule: string, detail: string, options?: ErrorOptions) {
    super("GUARD_BLOCKED", `${rule}: ${detail}`, options);
    this.rule = rule;
  }
}

export class BudgetExceededError extends DebtShiftError {
  readonly budget: string;
  readonly used: number;
  readonly limit: number;

  constructor(budget: string, used: number, limit: number) {
    super("BUDGET_EXCEEDED", `${budget} used=${used} limit=${limit}`);
    this.budget = budget;
    this.used = used;
    this.limit = limit;
  }
}

export class StopRequestedError extends DebtShiftError {
  readonly source: "stop_file" | "signal";

  constructor(source: "stop_file" | "signal") {
    super("STOP_REQUESTED", `stop requested by ${source}`);
    this.source = source;
  }
}

/** How often the Orchestrator tries again after a usage limit. Not configurable on purpose. */
export const USAGE_LIMIT_RETRY_MINUTES = 15;

/**
 * The shared Claude plan refused work. This is not a job failure: the Orchestrator pauses and never skips.
 * Retry helpers must rethrow it at once.
 */
export class UsageLimitError extends DebtShiftError {
  readonly source: "claude" | "tirion";
  readonly detail: string;

  constructor(source: "claude" | "tirion", detail: string, options?: ErrorOptions) {
    super("USAGE_LIMIT", `usage_limit from ${source}: ${detail}`, options);
    this.source = source;
    this.detail = detail;
  }
}
