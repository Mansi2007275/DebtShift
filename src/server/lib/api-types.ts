/**
 * The JSON shapes the local website API sends and the static snapshot stores. Types only, no runtime code, so the
 * website can import them as well. Every value comes from real run files or GitHub; a value that was not recorded is
 * `null`, never a guess.
 */

export interface Measures {
  code_smells?: number | undefined;
  bugs?: number | undefined;
  vulnerabilities?: number | undefined;
  sqale_index?: number | undefined;
  coverage?: number | undefined;
}

export interface Kpis {
  readyPrs: number;
  fixedOnRetry: number;
  skipped: number;
  needsHuman: number;
  guardBlocked: number;
}

export interface SummaryStep {
  name: string;
  round: number;
  startedAt: string;
  endedAt?: string | undefined;
  outcome?: "ok" | "failed" | undefined;
  error?: string | undefined;
}

export interface SummaryJob {
  key: string;
  rule: string;
  file: string;
  state: string;
  attempts: number;
  riskScore: number;
  riskReasons: string[];
  effortMinutes: number;
  prNumber?: number | undefined;
  prUrl?: string | undefined;
  merged: boolean;
  issueVerified?: "fixed" | "still_present" | "unknown" | undefined;
  skipReason?: string | undefined;
  steps: SummaryStep[];
  createdAt: string;
  updatedAt: string;
}

export interface AgentStats {
  jobs: number;
  activeMs: number;
  llmCalls: number;
  modelUsd: number;
}

/** runs/<date>/summary.json, schema version 1 (src/report/schema.ts). */
export interface Summary {
  schemaVersion: 1;
  run: {
    id: string;
    target: string;
    startedAt: string;
    endedAt?: string | undefined;
    unattendedMs: number;
    resumes: { at: string; jobKey?: string | undefined; step?: string | undefined; skippedDone: number }[];
    heartbeats: number;
    stoppedBecause?: string | undefined;
  };
  kpis: Kpis;
  sonar: { before: Measures; after: Measures };
  debt: { proposedMinutes: number; actualMergedMinutes: number; mergedPrs: number };
  budget: {
    modelUsd: number;
    modelUsdIsEstimate: boolean;
    tirionMinutes: number;
    limits: { maxModelUsd: number; maxTirionMinutesTotal: number };
  };
  agents: Record<string, AgentStats>;
  orchestrator: { at: string; decision: string; reason: string }[];
  jobs: SummaryJob[];
}

/** A restart that picked up a night where it had stopped, read from RESUME events or summary.run.resumes. */
export interface ResumeEvidence {
  at: string;
  runId: string;
  jobKey: string | null;
  step: string | null;
  skippedDone: number | null;
  afterCrash: boolean;
  source: "event" | "summary";
}

export interface RunListItem {
  /** The runs/ folder name, YYYY-MM-DD. */
  id: string;
  runId: string | null;
  target: string | null;
  startedAt: string | null;
  endedAt: string | null;
  stoppedBecause: string | null;
  hasSummary: boolean;
  hasReport: boolean;
  hasEvents: boolean;
  kpis: Kpis | null;
  heartbeats: number | null;
  resumes: ResumeEvidence[];
}

export interface RunsResponse {
  runs: RunListItem[];
  /** The newest run that has a summary.json, or null. Home and Report both start from this one. */
  latestWithSummary: string | null;
}

export interface TimelineSpan {
  start: string;
  end: string;
  heartbeats: number;
}

export interface TimelineGap {
  start: string;
  end: string;
  ms: number;
}

export interface TimelineMarker {
  at: string;
  kind: "start" | "end" | "resume";
  label: string;
}

export interface HeartbeatTimeline {
  heartbeats: number;
  first: string | null;
  last: string | null;
  /** The median time between two heartbeats, or null with fewer than two. */
  expectedIntervalMs: number | null;
  spans: TimelineSpan[];
  gaps: TimelineGap[];
  longestSpanIndex: number | null;
  markers: TimelineMarker[];
}

export interface ReasonCount {
  reason: string;
  count: number;
}

export interface SafetyBreakdown {
  source: "summary" | "events" | "none";
  skipReasons: ReasonCount[];
  guardRejections: ReasonCount[];
  totals: { skipped: number | null; guardBlocked: number | null; needsHuman: number | null };
}

export interface RunDetail {
  id: string;
  runId: string | null;
  summary: Summary | null;
  /** Why summary is null although a file exists. */
  summaryProblem: string | null;
  reportMarkdown: string | null;
  timeline: HeartbeatTimeline | null;
  safety: SafetyBreakdown;
  resumes: ResumeEvidence[];
}

export type LiveKind = "step" | "skip" | "error" | "other";

export interface LiveLine {
  id: number;
  ts: string;
  level: string;
  agent: string;
  event: string;
  runId: string;
  jobKey: string | null;
  step: string | null;
  stepIndex: number | null;
  stepTotal: number | null;
  reason: string | null;
  detail: string | null;
  kind: LiveKind;
}

export type RunState = "running" | "idle" | "stopped";
export type Stage = "scout" | "fixer" | "babysitter" | "reporter";

export interface CurrentJob {
  key: string;
  rule: string | null;
  step: string;
  stepIndex: number | null;
  stepTotal: number | null;
  agent: string;
  since: string;
}

export interface StatusResponse {
  state: RunState;
  runId: string | null;
  pid: number | null;
  /** True when this website server started the night, so only then can it stop it. */
  startedByServer: boolean;
  currentJob: CurrentJob | null;
  stage: Stage | null;
  queueSize: number | null;
  lastHeartbeatAt: string | null;
  lastEventAt: string | null;
  checkedAt: string;
}

export type PrStatus = "Draft" | "Ready" | "Closed" | "Merged";

export interface PrGate {
  status: string;
  sha: string | null;
  /** True when the gate was read on the pull request's current head, false when on an older one, null if unknown. */
  matchesHead: boolean | null;
  source: "state" | "report";
}

export interface PrRow {
  number: number;
  url: string | null;
  title: string | null;
  rule: string | null;
  jobKey: string | null;
  gate: PrGate | null;
  status: PrStatus | null;
  openedAt: string | null;
}

export interface PrsResponse {
  /** github: live from the GitHub API. local: from run files only, because GitHub was not asked or not reachable. */
  source: "github" | "local";
  reason: string | null;
  rows: PrRow[];
  fetchedAt: string;
}

export interface HealthResponse {
  ok: true;
  mode: "live";
  runsFound: number;
  latestRun: string | null;
  githubReachable: boolean;
  logFile: string | null;
}

export interface ActionResponse {
  ok: boolean;
  reason: string | null;
  pid: number | null;
}

export interface SessionResponse {
  token: string;
}
