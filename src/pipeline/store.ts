import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { DebtShiftError } from "../errors.js";
import { FINAL_STATES, JOB_STATES, type Job } from "./job.js";

const JobShape = z.looseObject({
  key: z.string().min(1),
  state: z.enum(JOB_STATES),
  attempts: z.number().int().min(0),
  steps: z.array(z.looseObject({ name: z.string(), round: z.number().int() })),
});

const MeasuresShape = z.looseObject({
  code_smells: z.number().optional(),
  bugs: z.number().optional(),
  vulnerabilities: z.number().optional(),
  sqale_index: z.number().optional(),
  coverage: z.number().optional(),
});

const RunFileSchema = z.looseObject({
  runId: z.string().min(1),
  targetId: z.string().min(1),
  startedAt: z.string(),
  endedAt: z.string().optional(),
  stoppedBecause: z.string().optional(),
  resumes: z.number().int().default(0),
  plan: z.array(z.string()).default([]),
  /** The SonarQube measures of the base branch, read once when the run started. Never overwritten afterward. */
  sonarBefore: MeasuresShape.optional(),
  budget: z
    .looseObject({
      modelUsd: z.number().default(0),
      tirionMinutes: z.number().default(0),
      pausedMs: z.number().default(0),
    })
    .default({ modelUsd: 0, tirionMinutes: 0, pausedMs: 0 }),
  jobs: z.array(JobShape),
});

export interface RunMeta {
  readonly runId: string;
  readonly targetId: string;
  readonly startedAt: string;
  endedAt?: string;
  stoppedBecause?: string;
  resumes: number;
  /** Job keys in the order Scout and the plan chose. */
  plan: string[];
  sonarBefore?: {
    code_smells?: number | undefined;
    bugs?: number | undefined;
    vulnerabilities?: number | undefined;
    sqale_index?: number | undefined;
    coverage?: number | undefined;
  };
  budget: { modelUsd: number; tirionMinutes: number; pausedMs: number };
}

interface RunFile extends RunMeta {
  jobs: Job[];
}

/**
 * The night's job records on disk. Every change is written to a temporary file and renamed over the old one, so a
 * kill leaves either the old or the new file, never half of one.
 */
export class JobStore {
  readonly path: string;
  readonly meta: RunMeta;
  private readonly jobs: Job[];

  private constructor(path: string, file: RunFile) {
    this.path = path;
    const { jobs, ...meta } = file;
    this.meta = meta;
    this.jobs = jobs;
  }

  /** Opens the run of this id, or starts a new one. `resumed` says which. */
  static open(input: { dir: string; runId: string; targetId: string; now: string }): {
    store: JobStore;
    resumed: boolean;
  } {
    mkdirSync(input.dir, { recursive: true });
    const path = join(input.dir, "run.json");
    if (!existsSync(path)) {
      const fresh: RunFile = {
        runId: input.runId,
        targetId: input.targetId,
        startedAt: input.now,
        resumes: 0,
        plan: [],
        budget: { modelUsd: 0, tirionMinutes: 0, pausedMs: 0 },
        jobs: [],
      };
      const store = new JobStore(path, fresh);
      store.save();
      return { store, resumed: false };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      throw new DebtShiftError("RUN_FILE_INVALID", "the run file is not valid JSON; it was not touched");
    }
    const file = RunFileSchema.safeParse(parsed);
    if (!file.success)
      throw new DebtShiftError("RUN_FILE_INVALID", "the run file has an unexpected shape; it was not touched");
    if (file.data.runId !== input.runId || file.data.targetId !== input.targetId) {
      throw new DebtShiftError("RUN_FILE_INVALID", "the run file belongs to another run or target");
    }
    return { store: new JobStore(path, file.data as unknown as RunFile), resumed: true };
  }

  /** Reads a run for display. Changes nothing and does not check whose run it is. */
  static read(dir: string): { meta: RunMeta; jobs: Job[] } | undefined {
    const path = join(dir, "run.json");
    if (!existsSync(path)) return undefined;
    try {
      const file = RunFileSchema.safeParse(JSON.parse(readFileSync(path, "utf8")));
      if (!file.success) return undefined;
      const { jobs, ...meta } = file.data as unknown as RunFile;
      return { meta, jobs };
    } catch {
      return undefined;
    }
  }

  save(): void {
    const temporary = `${this.path}.tmp`;
    writeFileSync(temporary, JSON.stringify({ ...this.meta, jobs: this.jobs }, null, 2), { flush: true });
    renameSync(temporary, this.path);
  }

  all(): readonly Job[] {
    return this.jobs;
  }

  get(key: string): Job | undefined {
    return this.jobs.find((job) => job.key === key);
  }

  /** Adds jobs that are new. A key that is already here, in any state, is left alone. Returns the added ones. */
  add(jobs: readonly Job[]): Job[] {
    const added = jobs.filter((job) => this.get(job.key) === undefined);
    this.jobs.push(...added);
    if (added.length > 0) this.save();
    return added;
  }

  finishedCount(): number {
    return this.jobs.filter((job) => FINAL_STATES.has(job.state)).length;
  }
}
