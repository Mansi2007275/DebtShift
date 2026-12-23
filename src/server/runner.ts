import { spawn } from "node:child_process";
import { isPidAlive, killPidTree, resolveTool } from "../integrations/process.js";
import type { ActionResponse } from "./lib/api-types.js";

/** Never handed to the night process. The night reads them from .env itself, and its Tirion child never sees them. */
export const WITHHELD_ENV = ["GITHUB_TOKEN", "SONAR_TOKEN", "DISCORD_WEBHOOK_URL"] as const;

export function safeChildEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  for (const name of WITHHELD_ENV) delete out[name];
  return out;
}

export interface SpawnedNight {
  readonly pid: number | undefined;
  onExit(listener: () => void): void;
}

export interface RunControllerDeps {
  readonly spawnNight: () => SpawnedNight;
  readonly isAlive: (pid: number) => boolean;
  readonly killTree: (pid: number) => Promise<{ readonly ok: boolean }>;
  /** The pid in state/night.lock, or null. */
  readonly readLockPid: () => number | null;
}

const refuse = (reason: string): ActionResponse => ({ ok: false, reason, pid: null });

/**
 * Starts `npm run night` and can stop only that process tree, by its pid. It never touches a night that something
 * else started, and refuses to start a second one while state/night.lock is held by a live process.
 */
export class RunController {
  private pid: number | null = null;

  constructor(private readonly deps: RunControllerDeps) {}

  /** The pid of the night this server started, while it is alive. */
  ownPid(): number | null {
    if (this.pid !== null && !this.deps.isAlive(this.pid)) this.pid = null;
    return this.pid;
  }

  start(): ActionResponse {
    if (this.ownPid() !== null) return refuse("the night started from this page is still running");
    const lockPid = this.deps.readLockPid();
    if (lockPid !== null && this.deps.isAlive(lockPid)) {
      return refuse("a night is already running: state/night.lock is held by a live process");
    }
    let child: SpawnedNight;
    try {
      child = this.deps.spawnNight();
    } catch {
      return refuse("npm run night could not be started");
    }
    const pid = child.pid;
    if (pid === undefined) return refuse("npm run night could not be started");
    this.pid = pid;
    child.onExit(() => {
      if (this.pid === pid) this.pid = null;
    });
    return { ok: true, reason: null, pid };
  }

  async stop(): Promise<ActionResponse> {
    const pid = this.ownPid();
    if (pid === null) return refuse("this server did not start the running night, so it will not stop it");
    const { ok } = await this.deps.killTree(pid);
    if (!ok) return refuse("the night process tree could not be stopped");
    this.pid = null;
    return { ok: true, reason: null, pid };
  }
}

/** `npm run night`, detached so it outlives this server, with no shell and no tokens in its environment. */
export function spawnNightProcess(rootDir: string): SpawnedNight {
  const npm = resolveTool("npm");
  const child = spawn(npm.command, [...npm.prefix, "run", "night"], {
    cwd: rootDir,
    env: safeChildEnv(process.env),
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.once("error", () => undefined);
  child.unref();
  return { pid: child.pid, onExit: (listener) => child.once("exit", listener) };
}

export function createRunController(rootDir: string, readLockPid: () => number | null): RunController {
  return new RunController({
    spawnNight: () => spawnNightProcess(rootDir),
    isAlive: isPidAlive,
    killTree: killPidTree,
    readLockPid,
  });
}
