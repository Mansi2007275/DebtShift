import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/load.js";
import { createIntegrations } from "../src/integrations/index.js";
import { FAKE_GITHUB, FAKE_SONAR, fastRetry, projectConfig, tempDir, writeProject } from "./helpers.js";

const TOKENS = `SONAR_TOKEN=${FAKE_SONAR}\nGITHUB_TOKEN=${FAKE_GITHUB}\n`;

function build(env: string) {
  const config = loadConfig(writeProject(projectConfig(), env));
  const [target] = config.file.targets;
  if (target === undefined) throw new Error("no target");
  return { config, target, clients: createIntegrations(config, target, tempDir(), fastRetry().deps) };
}

describe("createIntegrations", () => {
  it("builds the clients, and Discord only with a webhook", () => {
    expect(build(TOKENS).clients.discord).toBeUndefined();
    const { clients } = build(`${TOKENS}DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/1/not-real\n`);
    expect(clients.discord).toBeTypeOf("function");
    expect(clients.git.worktreesDir).toContain("software-discovery-tool");
  });

  it("builds nothing for a disabled target", () => {
    const { config, target } = build(TOKENS);
    expect(() => createIntegrations(config, { ...target, enabled: false }, tempDir(), fastRetry().deps)).toThrow(
      /is disabled/,
    );
  });
});
