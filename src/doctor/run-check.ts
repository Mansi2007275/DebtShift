import { DebtShiftError, UsageLimitError } from "../errors.js";
import { fail, warn, type CheckContext, type CheckOutcome, type CheckResult } from "./types.js";

function describe(error: unknown): CheckOutcome {
  if (error instanceof UsageLimitError) return warn(error.reason);
  if (error instanceof DebtShiftError) return fail(error.reason);
  return fail(error instanceof Error ? error.message : "unknown error");
}

/** Runs one check. A check that throws becomes a row in the table and never stops the others. */
export async function runCheck(
  context: CheckContext,
  target: string,
  check: string,
  body: () => CheckOutcome | Promise<CheckOutcome>,
): Promise<CheckResult> {
  context.onStart(target, check);
  try {
    return { target, check, ...(await body()) };
  } catch (error) {
    return { target, check, ...describe(error) };
  }
}
