import { z } from "zod";
import { JOB_STATES } from "../pipeline/job.js";

/** Same five metrics `SonarClient.measures` reads (src/integrations/sonar.ts). A metric SonarQube did not report is absent. */
export const MeasuresSchema = z.strictObject({
  code_smells: z.number().optional(),
  bugs: z.number().optional(),
  vulnerabilities: z.number().optional(),
  sqale_index: z.number().optional(),
  coverage: z.number().optional(),
});

export const ResumeSchema = z.strictObject({
  at: z.string(),
  jobKey: z.string().optional(),
  step: z.string().optional(),
  skippedDone: z.number().int().min(0),
});

export const OrchestratorDecisionSchema = z.strictObject({
  at: z.string(),
  decision: z.string(),
  reason: z.string(),
});

export const AgentStatsSchema = z.strictObject({
  jobs: z.number().int().min(0),
  activeMs: z.number().min(0),
  /** Not tracked yet; always 0 until an LLM call counter is added (BUILD-LOG, Prompt 08). */
  llmCalls: z.number().int().min(0),
  /** Not tracked per agent yet; always 0. The run-wide total is `budget.modelUsd`. */
  modelUsd: z.number().min(0),
});

/**
 * One job's own report row. Not the raw internal `Job` record: it drops step `result` payloads (arbitrary JSON a
 * human report does not need) and adds the PR link a human actually clicks.
 */
export const JobSummarySchema = z.strictObject({
  key: z.string(),
  rule: z.string(),
  file: z.string(),
  state: z.enum(JOB_STATES),
  attempts: z.number().int().min(0),
  riskScore: z.number(),
  riskReasons: z.array(z.string()),
  effortMinutes: z.number().min(0),
  prNumber: z.number().int().optional(),
  prUrl: z.string().optional(),
  merged: z.boolean(),
  issueVerified: z.enum(["fixed", "still_present", "unknown"]).optional(),
  skipReason: z.string().optional(),
  steps: z.array(
    z.strictObject({
      name: z.string(),
      round: z.number().int().min(0),
      startedAt: z.string(),
      endedAt: z.string().optional(),
      outcome: z.enum(["ok", "failed"]).optional(),
      error: z.string().optional(),
    }),
  ),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const SummaryV1Schema = z.strictObject({
  schemaVersion: z.literal(1),
  run: z.strictObject({
    id: z.string().min(1),
    target: z.string().min(1),
    startedAt: z.string(),
    endedAt: z.string().optional(),
    unattendedMs: z.number().min(0),
    resumes: z.array(ResumeSchema),
    heartbeats: z.number().int().min(0),
    stoppedBecause: z.string().optional(),
  }),
  kpis: z.strictObject({
    readyPrs: z.number().int().min(0),
    fixedOnRetry: z.number().int().min(0),
    skipped: z.number().int().min(0),
    needsHuman: z.number().int().min(0),
    guardBlocked: z.number().int().min(0),
  }),
  sonar: z.strictObject({ before: MeasuresSchema, after: MeasuresSchema }),
  /** `proposedMinutes` and `actualMergedMinutes` are never added together: one is a plan, the other is fact. */
  debt: z.strictObject({
    proposedMinutes: z.number().min(0),
    actualMergedMinutes: z.number().min(0),
    mergedPrs: z.number().int().min(0),
  }),
  budget: z.strictObject({
    modelUsd: z.number().min(0),
    modelUsdIsEstimate: z.boolean(),
    tirionMinutes: z.number().min(0),
    limits: z.strictObject({ maxModelUsd: z.number(), maxTirionMinutesTotal: z.number() }),
  }),
  agents: z.record(z.string(), AgentStatsSchema),
  orchestrator: z.array(OrchestratorDecisionSchema),
  jobs: z.array(JobSummarySchema),
});

export type Measures = z.infer<typeof MeasuresSchema>;
export type JobSummary = z.infer<typeof JobSummarySchema>;
export type SummaryV1 = z.infer<typeof SummaryV1Schema>;
