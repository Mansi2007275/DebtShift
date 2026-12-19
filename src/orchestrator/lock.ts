import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { DebtShiftError } from "../errors.js";

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means that the process exists and belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export interface RunLock {
  /** True when a dead process had left its lock behind, which means the last run did not end cleanly. */
  readonly tookOverFromCrash: boolean;
  release(): void;
}

/**
 * One process at a time may work on a night. This is what makes it safe to take over a step that the journal shows
 * as started: its process is dead.
 */
export function acquireRunLock(path: string, pid = process.pid): RunLock {
  mkdirSync(dirname(path), { recursive: true });
  let tookOver = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = openSync(path, "wx");
      writeSync(fd, String(pid));
      closeSync(fd);
      return {
        tookOverFromCrash: tookOver,
        release: () => {
          try {
            if (readFileSync(path, "utf8") === String(pid)) rmSync(path, { force: true });
          } catch {
            // Already gone.
          }
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const owner = Number.parseInt(readFileSync(path, "utf8"), 10);
    if (Number.isInteger(owner) && owner !== pid && isAlive(owner)) {
      throw new DebtShiftError("RUN_LOCKED", `another DebtShift process (${owner}) is already working on this night`);
    }
    tookOver = true;
    rmSync(path, { force: true });
  }
  throw new DebtShiftError("RUN_LOCKED", "the run lock could not be taken");
}
