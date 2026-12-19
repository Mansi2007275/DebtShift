/** Run by hand with `npm run smoke`. Uses the real services, read-only, and one real worktree that it removes again. */
import { homedir } from "node:os";
import { loadConfig, secretValues } from "../config/load.js";
import { createIntegrations } from "../integrations/index.js";
import { createRedactor } from "../logging/redact.js";

const config = loadConfig(process.cwd());
const redactor = createRedactor(secretValues(config.env), homedir());
const print = (label: string, value: unknown) => console.log(redactor.text(`${label}: ${JSON.stringify(value)}`));

for (const target of config.file.targets.filter((t) => t.enabled)) {
  const { sonar, github, git } = createIntegrations(config, target, process.cwd(), {
    log: (record) => {
      if (!record.ok) print("call failed", record);
    },
  });

  const issues = await sonar.searchIssues();
  print(`${target.id} open issues`, issues.length);
  for (const issue of issues.filter((i) => i.type !== "VULNERABILITY").slice(0, 5)) {
    print("  issue", `${issue.rule} ${issue.filePath}:${issue.line} ${issue.effortMinutes}min`);
  }
  print("measures", await sonar.measures({ branch: target.baseBranch }));
  const [first] = issues;
  if (first !== undefined) {
    print("rule", (await sonar.ruleDetail(first.rule)).name);
    const sha = await sonar.analysedSha({ branch: target.baseBranch });
    if (sha !== undefined) {
      print(
        "is the first issue fixed on the base branch",
        await sonar.isIssueFixed(first, { branch: target.baseBranch, sha }),
      );
      print("check runs on the base branch", (await github.listCheckRunsForSha(sha)).length);
    }
  }
  print("gate of a pull request that does not exist", await sonar.qualityGateForPullRequest(999_999));

  const key = "smoke-test";
  try {
    const worktree = await git.createWorktree(key);
    print("worktree", { ...worktree, head: await git.headSha(worktree.path), diff: await git.diffStat(worktree.path) });
    print("on GitHub", (await git.remoteBranchSha(worktree.branch)) ?? "not pushed");
    print("open pull request", (await github.findOpenPullRequestForBranch(worktree.branch)) ?? "none");
  } finally {
    await git.removeWorktree(key);
    print("worktree removed", true);
  }
}
