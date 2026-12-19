import { UsageLimitError } from "../errors.js";

const CLAUDE_WORDS = /usage limit|rate limit|quota exhausted|hit your .*limit/i;
const TIRION_WORDS = /quota exhausted|rate limited|usage limit/i;
const MAX_DETAIL = 200;

const brief = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, MAX_DETAIL);

export interface ClaudeFailure {
  readonly status: number | null | undefined;
  readonly type: string | null | undefined;
  readonly message: string;
}

/** Call this for failed results only: an ordinary answer may contain the words "rate limit". */
export function claudeUsageLimit(failure: ClaudeFailure): UsageLimitError | undefined {
  const limited = failure.status === 429 || failure.type === "rate_limit_error" || CLAUDE_WORDS.test(failure.message);
  return limited ? new UsageLimitError("claude", brief(failure.message)) : undefined;
}

/** Call this for failed runs only. `output` is the error field and stderr, never the answer. */
export function tirionUsageLimit(output: string): UsageLimitError | undefined {
  // Tirion also prints "rate limited · retrying in 2s" for a short wait that it handles itself.
  const line = output.split("\n").find((text) => TIRION_WORDS.test(text) && !/retrying in/i.test(text));
  return line === undefined ? undefined : new UsageLimitError("tirion", brief(line));
}
