import { join } from "node:path";
import type { Config } from "../config/load.js";
import type { Target } from "../config/schema.js";
import { ConfigError } from "../errors.js";
import { createDiscord, type PostMessage } from "./discord.js";
import { GitClient } from "./git.js";
import { GitHubClient } from "./github.js";
import { createRequestJson } from "./http.js";
import { runProcess } from "./process.js";
import type { RetryDeps } from "./retry.js";
import { SonarClient } from "./sonar.js";
import { createTirion, type RunTirion } from "./tirion.js";

export interface Integrations {
  readonly sonar: SonarClient;
  readonly github: GitHubClient;
  readonly git: GitClient;
  readonly tirion: RunTirion;
  /** undefined when no webhook is configured. */
  readonly discord: PostMessage | undefined;
}

/** All clients of one target, built from the config. A disabled target gets none. */
export function createIntegrations(config: Config, target: Target, rootDir: string, retry: RetryDeps): Integrations {
  if (!target.enabled || target.sonarProjectKey === null) throw new ConfigError([`target ${target.id} is disabled`]);
  const { env, file } = config;
  const shared = {
    target,
    branchPrefix: file.branchPrefix,
    token: env.GITHUB_TOKEN,
    dryRun: env.DEBTSHIFT_DRY_RUN,
    retry,
  };
  const request = createRequestJson(retry);
  const git = new GitClient({ ...shared, workspaceDir: join(rootDir, "workspace"), run: runProcess });
  return {
    sonar: new SonarClient({
      ...file.sonar,
      projectKey: target.sonarProjectKey,
      baseBranch: target.baseBranch,
      token: env.SONAR_TOKEN,
      request,
    }),
    github: new GitHubClient(shared),
    git,
    tirion: createTirion({
      run: runProcess,
      profile: file.models.tirionProfile,
      model: file.models.tirionModel,
      allowedRoot: git.worktreesDir,
      retry,
    }),
    discord: env.DISCORD_WEBHOOK_URL === undefined ? undefined : createDiscord(env.DISCORD_WEBHOOK_URL, request),
  };
}
