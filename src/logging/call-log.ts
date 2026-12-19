import type { CallLog } from "../integrations/retry.js";
import type { LogInput, RunLogger } from "./logger.js";

/** Writes every attempt of an external call to the run log. The logger redacts it. */
export function callLogTo(logger: Pick<RunLogger, "log">, agent: LogInput["agent"], targetId?: string): CallLog {
  return ({ ok, reason, ...data }) =>
    logger.log({
      level: ok ? "INFO" : "WARN",
      agent,
      event: "CALL",
      data: { ...data, ok },
      ...(reason === undefined ? {} : { reason }),
      ...(targetId === undefined ? {} : { targetId }),
    });
}
