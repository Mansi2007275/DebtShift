import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/load.js";
import { ConfigError } from "../src/errors.js";
import { projectConfig, tempDir, writeProject, type RawConfig } from "./helpers.js";

function problemsOf(config: unknown, env?: string): readonly string[] {
  try {
    loadConfig(writeProject(config, env));
  } catch (error) {
    if (error instanceof ConfigError) return error.problems;
    throw error;
  }
  return [];
}

function problemsAfter(change: (config: RawConfig, target: Record<string, unknown>) => void): readonly string[] {
  const config = projectConfig();
  change(config, config.targets[0] ?? {});
  return problemsOf(config);
}

describe("loadConfig", () => {
  it("accepts the committed config, whose only target is software-discovery-tool", () => {
    const { file } = loadConfig(writeProject(projectConfig()));
    expect(file.targets.map((t) => `${t.owner}/${t.repo}@${t.baseBranch}`)).toEqual([
      "Mansi2007275/software-discovery-tool@master",
    ]);
  });

  it("keeps the example file the same as the real config", () => {
    const example = readFileSync(new URL("../debtshift.config.example.json", import.meta.url), "utf8");
    expect(JSON.parse(example)).toEqual(projectConfig());
  });

  it("fills in every default", () => {
    const { file } = loadConfig(writeProject({ sonar: { organization: "o" }, targets: projectConfig().targets }));
    expect(file.night).toEqual({
      timeBoxHours: 7,
      gapMinutes: 10,
      stopNewJobsBeforeEndMinutes: 15,
      refillEveryMinutes: 20,
    });
    expect(file.limits.maxChangedLines).toBe(60);
    expect(file.dependencyJobs.enabled).toBe(true);
    expect(file.branchPrefix).toBe("debtshift/");
  });

  it("returns a deeply frozen object and accepts a byte order mark", () => {
    const config = loadConfig(writeProject(`\uFEFF${JSON.stringify(projectConfig())}`));
    expect(Object.isFrozen(config.file.targets[0]?.testCommand?.args)).toBe(true);
    expect(Object.isFrozen(config.env)).toBe(true);
  });

  it.each<[string, (config: RawConfig, target: Record<string, unknown>) => void]>([
    ["typo", (c) => void (c["typo"] = 1)],
    ["sonar.organization", (c) => void (c.sonar["organization"] = "")],
    ["sonar.baseUrl", (c) => void (c.sonar["baseUrl"] = "http://sonarcloud.io")],
    ["targets", (c) => void (c.targets = [])],
    ["targets.0.id", (_, t) => void (t["id"] = "Not Valid")],
    ["targets.0.owner", (_, t) => void (t["owner"] = "a/b")],
    ["targets.0.repo", (_, t) => void (t["repo"] = "a/b")],
    ["targets.0.baseBranch", (_, t) => void (t["baseBranch"] = "")],
    ["targets.0.enabled", (_, t) => void delete t["enabled"]],
    ["targets.0.sonarProjectKey", (_, t) => void (t["sonarProjectKey"] = null)],
    ["targets.0.testCommand", (_, t) => void (t["testCommand"] = null)],
    ["targets.0.disabledReason", (_, t) => void (t["enabled"] = false)],
    ["targets.0.testCommand.reportFile", (_, t) => void delete (t["testCommand"] as RawConfig)["reportFile"]],
    [
      "targets.0.testCommand.knownFailures",
      (_, t) => {
        t["testCommand"] = { command: "node", args: ["x"], knownFailures: ["y"] };
      },
    ],
    ["targets.0.testCommand.cwd", (_, t) => void ((t["testCommand"] as RawConfig)["cwd"] = "../out")],
    [
      "targets.0.testCommand.env",
      (_, t) => {
        (t["testCommand"] as RawConfig)["env"] = { github_token: "x" };
      },
    ],
    [
      "targets.0.install.0.cwd",
      (_, t) => {
        t["install"] = [{ cwd: String.raw`C:\x`, command: "npm", args: ["ci"] }];
      },
    ],
    ["targets.1.id", (c, t) => void c.targets.push({ ...t, repo: "other" })],
    ["targets.1.repo", (c, t) => void c.targets.push({ ...t, id: "other" })],
    ["dependencyJobs.enabled", (c) => void (c["dependencyJobs"] = { enabled: "yes" })],
    [
      "night.stopNewJobsBeforeEndMinutes",
      (c) => {
        c["night"] = { timeBoxHours: 1, stopNewJobsBeforeEndMinutes: 60 };
      },
    ],
    ["limits.maxRetries", (c) => void (c["limits"] = { maxRetries: 99 })],
    ["budget.maxModelUsd", (c) => void (c["budget"] = { maxModelUsd: 0 })],
    ["models.agentModel", (c) => void (c["models"] = { agentModel: "claude-opus-5-5" })],
    ["models.tirionModel", (c) => void (c["models"] = { tirionModel: "claude-haiku-5-5" })],
    ["heartbeatMinutes", (c) => void (c["heartbeatMinutes"] = 0)],
    ["branchPrefix", (c) => void (c["branchPrefix"] = "debtshift")],
    ["dashboardOrigin", (c) => void (c["dashboardOrigin"] = "nope")],
  ])("names the bad field %s", (field, change) => {
    const problems = problemsAfter(change);
    expect(problems.length).toBeGreaterThan(0);
    // An unknown key is reported at the file level and named in the message.
    expect(problems.some((p) => p.startsWith(`${field}:`) || p.includes(`"${field}"`))).toBe(true);
  });

  it("lists problems from .env and the file together", () => {
    const problems = problemsOf({ ...projectConfig(), heartbeatMinutes: 0 }, "");
    expect(problems.map((p) => p.split(":")[0])).toEqual(["SONAR_TOKEN", "GITHUB_TOKEN", "heartbeatMinutes"]);
  });

  it("reports a missing file and broken JSON without quoting it", () => {
    expect(() => loadConfig(tempDir())).toThrow(/debtshift\.config\.json: cannot be read/);
    expect(problemsOf('{"secret-looking": oops')).toEqual(["debtshift.config.json: is not valid JSON"]);
  });
});
