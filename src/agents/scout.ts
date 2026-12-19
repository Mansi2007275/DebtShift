import { isDependencyIssue, toDependencyIssue, type DependencyFinding } from "../guards/dependency-scan.js";
import type { RepoProbe } from "../guards/repo-probe.js";
import { isBorderline, scoreIssue, type RiskContext, type RiskResult } from "../guards/risk.js";
import type { SonarClient, SonarIssue } from "../integrations/sonar.js";
import type { LogInput } from "../logging/logger.js";
import type { LearningStore } from "../memory/learning.js";
import { newJob, type Job } from "../pipeline/job.js";
import type { ScoutAgent } from "./types.js";

/** "yes" always adds +15 and the model's own sentence as the reason; it can never remove a point (src/guards/risk.ts). */
export type RuntimeBehaviourAsker = (issue: SonarIssue) => Promise<{ yes: boolean; reason: string } | undefined>;

export interface ScoutDeps {
  readonly sonar: SonarClient;
  readonly targetId: string;
  readonly riskThreshold: number;
  readonly repoProbe: RepoProbe;
  readonly learning: Pick<LearningStore, "failedTwice" | "skipList">;
  readonly askRuntimeBehaviourQuestion: RuntimeBehaviourAsker;
  /** undefined when `dependencyJobs.enabled` is false, or when the target has no dependency roots configured. */
  readonly scanDependencies?: () => Promise<readonly DependencyFinding[]>;
  readonly now: () => Date;
  readonly log: (event: LogInput) => void;
}

const SEVERITY_RANK: Readonly<Record<string, number>> = { BLOCKER: 0, CRITICAL: 1, MAJOR: 2, MINOR: 3, INFO: 4 };
const severityRank = (severity: string): number => SEVERITY_RANK[severity] ?? 5;

interface Scored {
  readonly issue: SonarIssue;
  readonly result: RiskResult;
}

/**
 * The real Scout: fetches open SonarQube issues (and, when configured, dependency findings), scores every one
 * with `src/guards/risk.ts`, asks an Omega/Claude-Haiku agent about borderline cases, and queues the safe ones.
 * Two jobs on the same file are never both run in one night: `src/orchestrator/plan.ts` already defers the
 * second one, so Scout does not duplicate that rule here.
 */
export function createScoutAgent(deps: ScoutDeps): ScoutAgent {
  const log = (jobKey: string, data: Record<string, string | number>) =>
    deps.log({ level: "INFO", agent: "scout", event: "SCOUT", jobKey, data });

  const scoreOne = async (issue: SonarIssue): Promise<Scored> => {
    const dependency = isDependencyIssue(issue);
    const [hasTestFile, changesExportedSymbol, ruleFailedTwiceBefore] = dependency
      ? [true, false, await deps.learning.failedTwice(issue.rule)]
      : await Promise.all([
          deps.repoProbe.hasTestFile(issue.filePath ?? ""),
          deps.repoProbe.touchesExportedSymbol(issue.filePath ?? "", issue),
          deps.learning.failedTwice(issue.rule),
        ]);
    const context: RiskContext = {
      hasTestFile,
      changesExportedSymbol,
      ruleFailedTwiceBefore,
      riskThreshold: deps.riskThreshold,
      ...(dependency ? { majorDependencyBump: issue.tags.includes("major") } : {}),
    };
    let result = scoreIssue(issue, context);
    if (result.verdict === "queue" && isBorderline(result.score, deps.riskThreshold)) {
      const answer = await deps.askRuntimeBehaviourQuestion(issue);
      if (answer?.yes === true) {
        result = scoreIssue(issue, { ...context, runtimeBehaviourChange: { reason: answer.reason } });
      }
    }
    return { issue, result };
  };

  return {
    async discover(): Promise<Job[]> {
      const sonarIssues = (await deps.sonar.searchIssues({})).filter((issue) => issue.filePath !== undefined);
      const skipList = new Set(await deps.learning.skipList());

      let dependencyIssues: SonarIssue[] = [];
      if (deps.scanDependencies !== undefined) {
        try {
          const findings = await deps.scanDependencies();
          dependencyIssues = findings.map((finding) => toDependencyIssue(finding, deps.targetId));
        } catch (error) {
          deps.log({
            level: "WARN",
            agent: "scout",
            event: "SCOUT_DEPENDENCY_SCAN_FAILED",
            reason: error instanceof Error ? error.message.slice(0, 200) : "unknown error",
          });
        }
      }

      const scored: Scored[] = [];
      for (const issue of [...sonarIssues, ...dependencyIssues]) {
        if (skipList.has(issue.rule)) {
          log(issue.key, { verdict: "dropped", reason: `rule ${issue.rule} is on the skip-list` });
          continue;
        }
        const one = await scoreOne(issue);
        scored.push(one);
        log(one.issue.key, {
          verdict: one.result.verdict,
          score: one.result.score,
          rule: one.issue.rule,
          reasons: one.result.reasons.join("; "),
        });
      }

      const queued = scored
        .filter((s) => s.result.verdict === "queue")
        .sort(
          (a, b) =>
            a.result.score - b.result.score ||
            severityRank(a.issue.severity) - severityRank(b.issue.severity) ||
            a.issue.effortMinutes - b.issue.effortMinutes,
        );
      const needsHuman = scored.filter((s) => s.result.verdict === "needs_human");

      const toJob = (s: Scored, state: "QUEUED" | "NEEDS_HUMAN"): Job =>
        newJob({
          targetId: deps.targetId,
          issue: s.issue,
          risk: { score: s.result.score, reasons: [...s.result.reasons] },
          state,
          now: deps.now().toISOString(),
        });

      return [...queued.map((s) => toJob(s, "QUEUED")), ...needsHuman.map((s) => toJob(s, "NEEDS_HUMAN"))];
    },
  };
}
