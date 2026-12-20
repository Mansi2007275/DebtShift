import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createReporter } from "../agents/reporter.js";
import { loadConfig } from "../config/load.js";
import { selectTargets } from "../doctor/target-checks.js";
import { DebtShiftError } from "../errors.js";
import { createIntegrations } from "../integrations/index.js";
import { LogEventSchema, type LogEvent } from "../logging/event.js";
import { createNightSummarizer } from "../omega/night-summarizer.js";
import { JobStore } from "../pipeline/store.js";
import { SummaryV1Schema, type SummaryV1 } from "../report/schema.js";
import { runDateOf } from "./night.js";

export interface ReportOptions {
  readonly target?: string;
  readonly date?: string;
  readonly refreshMerged?: boolean;
}

export interface ReportDeps {
  readonly rootDir: string;
  readonly out: (text: string) => void;
  readonly now?: () => Date;
}

const ZERO_MEASURES = {};

export function readEvents(runsDir: string, date: string): LogEvent[] {
  const path = join(runsDir, date, "events.jsonl");
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, "utf8").split("\n").filter((line) => line.trim() !== "");
  const events: LogEvent[] = [];
  for (const line of lines) {
    const parsed = LogEventSchema.safeParse(JSON.parse(line));
    if (parsed.success) events.push(parsed.data);
  }
  return events;
}

function readSummary(runsDir: string, date: string): SummaryV1 | undefined {
  const path = join(runsDir, date, "summary.json");
  if (!existsSync(path)) return undefined;
  const parsed = SummaryV1Schema.safeParse(JSON.parse(readFileSync(path, "utf8")));
  return parsed.success ? parsed.data : undefined;
}

/**
 * `npm run report -- --date <date>`: rebuilds `summary.json` and `morning-report.md` from the stored run.
 * `--refresh-merged`: re-checks which of an existing report's pull requests GitHub now says are merged, and
 * updates only `debt.actualMergedMinutes` and `debt.mergedPrs` (and each job's `merged` flag) without
 * re-running any agent's reasoning.
 */
export async function runReportCommand(options: ReportOptions, deps: ReportDeps): Promise<number> {
  const config = loadConfig(deps.rootDir);
  const [target] = selectTargets(config.file.targets, options.target).filter((t) => t.enabled);
  if (target === undefined) throw new DebtShiftError("UNKNOWN_TARGET", "there is no enabled target to run");
  const runsDir = join(deps.rootDir, "runs");
  const now = deps.now ?? (() => new Date());
  const { runDate } = runDateOf(now());
  const date = options.date ?? runDate;

  const clients = createIntegrations(config, target, deps.rootDir, { log: () => undefined });

  if (options.refreshMerged === true) {
    const existing = readSummary(runsDir, date);
    if (existing === undefined) {
      throw new DebtShiftError("REPORT_NOT_FOUND", `no stored report for ${date}; run without --refresh-merged first`);
    }
    const merged = new Set<string>();
    for (const job of existing.jobs) {
      if (job.prNumber !== undefined && (await clients.github.isMerged(job.prNumber))) merged.add(job.key);
    }
    const mergedJobs = existing.jobs.filter((job) => merged.has(job.key));
    const refreshed: SummaryV1 = {
      ...existing,
      debt: {
        ...existing.debt,
        actualMergedMinutes: mergedJobs.reduce((sum, job) => sum + job.effortMinutes, 0),
        mergedPrs: mergedJobs.length,
      },
      jobs: existing.jobs.map((job) => ({ ...job, merged: merged.has(job.key) })),
    };
    const reporter = createReporter(() => Promise.resolve({ headline: "", skipSentences: {} }));
    reporter.write(runsDir, date, refreshed, readFileSync(join(runsDir, date, "morning-report.md"), "utf8"));
    deps.out(`refreshed merged PRs for ${date}: ${mergedJobs.length} merged`);
    return 0;
  }

  const dir = join(deps.rootDir, "state", `r-${date.replaceAll("-", "")}`);
  const read = JobStore.read(dir);
  if (read === undefined) throw new DebtShiftError("REPORT_NOT_FOUND", `no stored run for ${date} (${dir})`);
  const { meta, jobs } = read;

  const events = readEvents(runsDir, date);
  const sonarAfter = await clients.sonar.measures({ branch: target.baseBranch });
  const prUrls: Record<string, string> = {};
  const mergedJobKeys = new Set<string>();
  for (const job of jobs) {
    if (job.prNumber === undefined) continue;
    const pr = await clients.github.getPullRequest(job.prNumber);
    prUrls[job.key] = pr.url;
    if (pr.merged) mergedJobKeys.add(job.key);
  }

  const summarizeNight = createNightSummarizer({
    model: config.file.models.agentModel,
    timeoutMs: config.file.models.agentTimeoutSeconds * 1000,
  });
  const reporter = createReporter(summarizeNight);
  const { summary, markdown } = await reporter.build({
    meta,
    jobs,
    target: `${target.owner}/${target.repo}`,
    events,
    sonarBefore: meta.sonarBefore ?? ZERO_MEASURES,
    sonarAfter,
    limits: config.file.budget,
    prUrls,
    mergedJobKeys,
  });
  reporter.write(runsDir, date, summary, markdown);
  deps.out(`report written: runs/${date}/summary.json and morning-report.md`);
  return 0;
}
