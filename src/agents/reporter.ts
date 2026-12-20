import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildMessage } from "../integrations/discord.js";
import type { LogEvent } from "../logging/event.js";
import type { NightSummary, SummarizeNight } from "../omega/night-summarizer.js";
import { FINAL_STATES, STEP_NAMES, type Job, type StepName } from "../pipeline/job.js";
import type { RunMeta } from "../pipeline/store.js";
import { SummaryV1Schema, type JobSummary, type Measures, type SummaryV1 } from "../report/schema.js";

type Agent = "scout" | "fixer" | "baby" | "reporter";

/** Which agent owns each checkpointed step (src/pipeline/job.ts STEP_NAMES). Scout itself has no steps of its own. */
const AGENT_OF_STEP: Readonly<Record<StepName, Agent>> = {
  claim: "fixer",
  worktree: "fixer",
  tirion_fix: "fixer",
  guard: "fixer",
  test: "fixer",
  verify_issue: "fixer",
  commit: "fixer",
  push: "fixer",
  open_draft_pr: "fixer",
  gate_wait: "baby",
  retry_fix: "baby",
  finalize: "baby",
};

export interface ReporterInput {
  readonly meta: RunMeta;
  readonly jobs: readonly Job[];
  readonly target: string;
  readonly events: readonly LogEvent[];
  readonly sonarBefore: Measures;
  readonly sonarAfter: Measures;
  readonly limits: { readonly maxModelUsd: number; readonly maxTirionMinutesTotal: number };
  /** Job key -> the PR's URL, for jobs that opened one. */
  readonly prUrls: Readonly<Record<string, string>>;
  /** Job keys whose PR GitHub reports as merged right now. Never guessed: read fresh at report time. */
  readonly mergedJobKeys: ReadonlySet<string>;
}

const isGuardBlocked = (job: Job): boolean => (job.skipReason ?? "").startsWith("guard:");

function jobSummaryOf(job: Job, prUrls: Readonly<Record<string, string>>, mergedJobKeys: ReadonlySet<string>): JobSummary {
  return {
    key: job.key,
    rule: job.issue.rule,
    file: job.issue.filePath ?? job.issue.component,
    state: job.state,
    attempts: job.attempts,
    riskScore: job.risk.score,
    riskReasons: [...job.risk.reasons],
    effortMinutes: job.issue.effortMinutes,
    merged: mergedJobKeys.has(job.key),
    ...(job.prNumber === undefined ? {} : { prNumber: job.prNumber }),
    ...(prUrls[job.key] === undefined ? {} : { prUrl: prUrls[job.key] }),
    ...(job.issueVerified === undefined ? {} : { issueVerified: job.issueVerified }),
    ...(job.skipReason === undefined ? {} : { skipReason: job.skipReason }),
    steps: job.steps.map((step) => ({
      name: step.name,
      round: step.round,
      startedAt: step.startedAt,
      ...(step.endedAt === undefined ? {} : { endedAt: step.endedAt }),
      ...(step.outcome === undefined ? {} : { outcome: step.outcome }),
      ...(step.error === undefined ? {} : { error: step.error }),
    })),
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

function agentStats(jobs: readonly Job[]): SummaryV1["agents"] {
  const stats: Record<Agent, { jobs: Set<string>; activeMs: number }> = {
    scout: { jobs: new Set(jobs.map((j) => j.key)), activeMs: 0 },
    fixer: { jobs: new Set(), activeMs: 0 },
    baby: { jobs: new Set(), activeMs: 0 },
    reporter: { jobs: new Set(), activeMs: 0 },
  };
  for (const job of jobs) {
    for (const step of job.steps) {
      const agentName = AGENT_OF_STEP[step.name];
      stats[agentName].jobs.add(job.key);
      if (step.endedAt !== undefined) stats[agentName].activeMs += Date.parse(step.endedAt) - Date.parse(step.startedAt);
    }
  }
  return Object.fromEntries(
    (Object.keys(stats) as Agent[]).map((name) => [
      name,
      // llmCalls and modelUsd are not tracked per agent yet; the run-wide total lives in `budget.modelUsd`.
      { jobs: stats[name].jobs.size, activeMs: stats[name].activeMs, llmCalls: 0, modelUsd: 0 },
    ]),
  );
}

/** Every number here comes from the job store, the run file and the night's logged events, never from an LLM. */
export function buildSummary(input: ReporterInput): SummaryV1 {
  const { meta, jobs, events } = input;
  const ready = jobs.filter((j) => j.state === "READY_FOR_HUMAN");
  const skipped = jobs.filter((j) => j.state === "SKIPPED");
  const resumes = events
    .filter((e) => e.event === "RESUME")
    .map((e) => ({
      at: e.ts,
      skippedDone: Number(e.data?.skippedDone ?? 0),
      ...(e.jobKey === undefined ? {} : { jobKey: e.jobKey }),
      ...(e.step === undefined ? {} : { step: e.step }),
    }));
  const orchestrator = events
    .filter((e) => e.event === "ORCH")
    .map((e) => ({ at: e.ts, decision: typeof e.data?.decision === "string" ? e.data.decision : "", reason: e.reason ?? "" }));
  const heartbeats = events.filter((e) => e.event === "HEARTBEAT").length;
  const endedAtMs = meta.endedAt === undefined ? Date.now() : Date.parse(meta.endedAt);
  const unattendedMs = Math.max(0, endedAtMs - Date.parse(meta.startedAt));

  const merged = jobs.filter((j) => input.mergedJobKeys.has(j.key));

  return {
    schemaVersion: 1,
    run: {
      id: meta.runId,
      target: input.target,
      startedAt: meta.startedAt,
      ...(meta.endedAt === undefined ? {} : { endedAt: meta.endedAt }),
      unattendedMs,
      resumes,
      heartbeats,
      ...(meta.stoppedBecause === undefined ? {} : { stoppedBecause: meta.stoppedBecause }),
    },
    kpis: {
      readyPrs: ready.length,
      fixedOnRetry: ready.filter((j) => j.attempts > 0).length,
      skipped: skipped.length,
      needsHuman: jobs.filter((j) => j.state === "NEEDS_HUMAN").length,
      guardBlocked: skipped.filter(isGuardBlocked).length,
    },
    sonar: { before: input.sonarBefore, after: input.sonarAfter },
    debt: {
      proposedMinutes: ready.reduce((sum, j) => sum + j.issue.effortMinutes, 0),
      actualMergedMinutes: merged.reduce((sum, j) => sum + j.issue.effortMinutes, 0),
      mergedPrs: merged.length,
    },
    budget: {
      modelUsd: meta.budget.modelUsd,
      modelUsdIsEstimate: true,
      tirionMinutes: meta.budget.tirionMinutes,
      limits: { maxModelUsd: input.limits.maxModelUsd, maxTirionMinutesTotal: input.limits.maxTirionMinutesTotal },
    },
    agents: agentStats(jobs),
    orchestrator,
    jobs: jobs.map((j) => jobSummaryOf(j, input.prUrls, input.mergedJobKeys)),
  };
}

/** Groups skipped jobs by their reason code, for the Omega summariser and the "Skipped" report section. */
export function skipGroups(summary: SummaryV1): Record<string, number> {
  const groups: Record<string, number> = {};
  for (const job of summary.jobs) {
    if (job.state !== "SKIPPED" || job.skipReason === undefined) continue;
    groups[job.skipReason] = (groups[job.skipReason] ?? 0) + 1;
  }
  return groups;
}

const minutesText = (minutes: number): string => {
  const hours = Math.floor(minutes / 60);
  const rest = Math.round(minutes % 60);
  return hours > 0 ? `${hours}h ${rest}m` : `${rest}m`;
};

/** docs/PLAN.md, "Logs and morning report": the exact section order, never hiding a failure. */
export function renderMorningReport(summary: SummaryV1, night: NightSummary): string {
  const ready = summary.jobs.filter((j) => j.state === "READY_FOR_HUMAN");
  const skipped = summary.jobs.filter((j) => j.state === "SKIPPED");
  const groups = skipGroups(summary);
  const skippedLine =
    skipped.length === 0
      ? "none"
      : Object.entries(groups)
          .map(([reason, count]) => night.skipSentences[reason] ?? `${count} job(s) were skipped: ${reason}.`)
          .join(" ");
  const resumeLines =
    summary.run.resumes.length === 0
      ? "No crash this run."
      : summary.run.resumes
          .map((r) => `${r.at} resumed${r.jobKey === undefined ? "" : ` job ${r.jobKey}`} (skippedDone=${r.skippedDone}).`)
          .join(" ");
  const sonarLine = `SonarQube: code smells ${summary.sonar.before.code_smells ?? "?"} to ${summary.sonar.after.code_smells ?? "?"}, bugs ${summary.sonar.before.bugs ?? "?"} to ${summary.sonar.after.bugs ?? "?"}.`;
  const whatWentWrong = summary.orchestrator.find((o) => o.decision === "breaker_open")?.reason;

  return [
    `Good morning. DebtShift night report, ${summary.run.id}`,
    "",
    night.headline,
    "",
    `Ready for you: ${ready.length} PR(s) (gate passed, tests green)`,
    `Fixed on retry: ${summary.kpis.fixedOnRetry} PR(s) failed the gate first, Tirion fixed them`,
    `Skipped: ${summary.kpis.skipped} (${skippedLine})`,
    `Needs a human: ${summary.kpis.needsHuman} risky issue(s), not touched`,
    `Crash and recovery: ${resumeLines}`,
    sonarLine,
    `Debt: ${minutesText(summary.debt.proposedMinutes)} proposed (ready PRs), ${minutesText(summary.debt.actualMergedMinutes)} actually merged (${summary.debt.mergedPrs} PR(s)) — never added together`,
    `Budget used: $${summary.budget.modelUsd.toFixed(2)} of $${summary.budget.limits.maxModelUsd} (estimate), ${Math.round(summary.budget.tirionMinutes)} of ${summary.budget.limits.maxTirionMinutesTotal} Tirion minutes`,
    `What went wrong: ${whatWentWrong ?? (skipped.length === 0 ? "nothing notable" : skippedLine)}`,
    "What I will do differently tomorrow: skip-listed rules stay skipped; everything else queues again.",
    "",
    `Start here: ${ready.map((j) => j.prUrl ?? `#${String(j.prNumber ?? "?")}`).join(" ") || "(nothing ready yet)"}`,
  ].join("\n");
}

/** The short Discord version: the headline plus the top line, cut to Discord's own limit (buildMessage). */
export function buildDiscordSummary(summary: SummaryV1, night: NightSummary, reportLink: string): string {
  const text = [
    night.headline,
    `Ready: ${summary.kpis.readyPrs}  Fixed on retry: ${summary.kpis.fixedOnRetry}  Skipped: ${summary.kpis.skipped}  Needs human: ${summary.kpis.needsHuman}`,
  ].join("\n");
  return buildMessage(text, reportLink);
}

export interface Reporter {
  build(input: ReporterInput): Promise<{ readonly summary: SummaryV1; readonly markdown: string; readonly night: NightSummary }>;
  /** Writes `runs/<date>/summary.json` and `morning-report.md`. Overwriting is safe: a report only ever reflects the stored run. */
  write(runsDir: string, date: string, summary: SummaryV1, markdown: string): void;
}

export function createReporter(summarizeNight: SummarizeNight): Reporter {
  return {
    async build(input) {
      const summary = SummaryV1Schema.parse(buildSummary(input));
      const night = await summarizeNight({
        readyPrs: summary.kpis.readyPrs,
        fixedOnRetry: summary.kpis.fixedOnRetry,
        needsHuman: summary.kpis.needsHuman,
        skipGroups: skipGroups(summary),
      });
      return { summary, markdown: renderMorningReport(summary, night), night };
    },
    write(runsDir, date, summary, markdown) {
      const dir = join(runsDir, date);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "summary.json"), JSON.stringify(summary, null, 2));
      writeFileSync(join(dir, "morning-report.md"), markdown);
    },
  };
}

/** True once every job the night touched reached a final state. Used before `--refresh-merged` rewrites a report. */
export const allJobsFinal = (jobs: readonly Job[]): boolean => jobs.every((job) => FINAL_STATES.has(job.state));

export const knownSteps = STEP_NAMES;
