import { join } from "node:path";
import type { Config } from "../config/load.js";
import type { Target } from "../config/schema.js";
import { scanDependencies } from "../guards/dependency-scan.js";
import { createGitHubRepoProbe } from "../guards/repo-probe.js";
import type { GitClient } from "../integrations/git.js";
import type { GitHubClient } from "../integrations/github.js";
import { runProcess } from "../integrations/process.js";
import type { SonarClient } from "../integrations/sonar.js";
import type { LogInput } from "../logging/logger.js";
import { LearningStore } from "../memory/learning.js";
import { createRuntimeBehaviourAsker } from "../omega/scout-asker.js";
import type { Job } from "../pipeline/job.js";
import { createScoutAgent } from "./scout.js";
import type { ScoutAgent } from "./types.js";

export interface RealScoutClients {
  readonly sonar: SonarClient;
  readonly github: GitHubClient;
  readonly git: GitClient;
}

export interface RealScoutOptions {
  readonly config: Config;
  readonly target: Target;
  readonly clients: RealScoutClients;
  readonly rootDir: string;
  readonly now: () => Date;
  readonly log: (event: LogInput) => void;
}

/** Wires the real Scout (docs/PROMPTS.md, Prompt 05) from the running config, a target and its clients. */
export function createRealScoutAgent(options: RealScoutOptions): ScoutAgent {
  const { config, target, clients } = options;
  const repoProbe = createGitHubRepoProbe(clients.github, target.baseBranch);
  const learning = new LearningStore({
    filePath: join(options.rootDir, "state", "memory", `${target.id}.json`),
    workspaceId: target.id,
  });
  const askRuntimeBehaviourQuestion = createRuntimeBehaviourAsker({
    model: config.file.models.agentModel,
    timeoutMs: config.file.models.agentTimeoutSeconds * 1000,
  });
  const scanTargetDependencies =
    config.file.dependencyJobs.enabled && target.dependencyRoots.length > 0
      ? async () => {
          const { path } = await clients.git.ensureDependencyCheckout();
          return scanDependencies({ checkoutPath: path, install: target.install, roots: target.dependencyRoots, run: runProcess });
        }
      : undefined;

  const base = createScoutAgent({
    sonar: clients.sonar,
    targetId: target.id,
    riskThreshold: config.file.limits.riskThreshold,
    repoProbe,
    learning,
    askRuntimeBehaviourQuestion,
    ...(scanTargetDependencies === undefined ? {} : { scanDependencies: scanTargetDependencies }),
    now: options.now,
    log: options.log,
  });

  // A job whose branch already has an open PR (debtshift/<issueKey>) is already on its way through the crew or
  // waiting on a human; Scout never queues or flags it again.
  const alreadyHasOpenPullRequest = async (job: Job): Promise<boolean> =>
    (await clients.github.findOpenPullRequestForBranch(`${config.file.branchPrefix}${job.key}`)) !== undefined;

  return {
    async discover(): Promise<Job[]> {
      const jobs = await base.discover();
      const kept: Job[] = [];
      for (const job of jobs) {
        if (await alreadyHasOpenPullRequest(job)) {
          options.log({
            level: "INFO",
            agent: "scout",
            event: "SCOUT",
            jobKey: job.key,
            data: { verdict: "dropped", reason: "an open debtshift pull request already exists for this issue" },
          });
          continue;
        }
        kept.push(job);
      }
      return kept;
    },
  };
}
