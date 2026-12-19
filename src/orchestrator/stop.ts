import { existsSync } from "node:fs";
import { join } from "node:path";
import { StopRequestedError } from "../errors.js";

export interface StopWatcher {
  /** Why the crew should stop, or undefined. Checked between steps, never in the middle of one. */
  check(): StopRequestedError | undefined;
  dispose(): void;
}

/** A file named STOP in the repo root, or SIGINT or SIGTERM, asks the crew to finish the current step and exit. */
export function watchForStop(rootDir: string, proc: Pick<NodeJS.Process, "on" | "off"> = process): StopWatcher {
  let signalled = false;
  const onSignal = () => {
    signalled = true;
  };
  proc.on("SIGINT", onSignal);
  proc.on("SIGTERM", onSignal);
  return {
    check: () => {
      if (signalled) return new StopRequestedError("signal");
      return existsSync(join(rootDir, "STOP")) ? new StopRequestedError("stop_file") : undefined;
    },
    dispose: () => {
      proc.off("SIGINT", onSignal);
      proc.off("SIGTERM", onSignal);
    },
  };
}
