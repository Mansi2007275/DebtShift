import { describe, expect, it } from "vitest";
import { loadConfig, secretValues } from "../src/config/load.js";
import { FAKE_GITHUB, FAKE_SONAR, projectConfig, writeProject } from "./helpers.js";

const TOKENS = `SONAR_TOKEN=${FAKE_SONAR}\nGITHUB_TOKEN=${FAKE_GITHUB}\n`;
const load = (env: string) => loadConfig(writeProject(projectConfig(), env)).env;

describe(".env", () => {
  it("treats empty values as missing", () => {
    expect(() => load("SONAR_TOKEN=\nGITHUB_TOKEN=  \n")).toThrow("SONAR_TOKEN: is missing; GITHUB_TOKEN: is missing");
    expect(load(`${TOKENS}DISCORD_WEBHOOK_URL=\n`).DISCORD_WEBHOOK_URL).toBeUndefined();
  });

  it("parses the dry run flag", () => {
    expect(load(TOKENS).DEBTSHIFT_DRY_RUN).toBe(false);
    expect(load(`${TOKENS}DEBTSHIFT_DRY_RUN=false`).DEBTSHIFT_DRY_RUN).toBe(false);
    expect(load(`${TOKENS}DEBTSHIFT_DRY_RUN=true`).DEBTSHIFT_DRY_RUN).toBe(true);
    expect(() => load(`${TOKENS}DEBTSHIFT_DRY_RUN=maybe`)).toThrow(/DEBTSHIFT_DRY_RUN/);
  });

  it("never repeats a value in an error", () => {
    let message = "";
    try {
      load("SONAR_TOKEN=short-secret\nGITHUB_TOKEN=tiny-secret\nDISCORD_WEBHOOK_URL=https://example.com/hook-secret");
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain("SONAR_TOKEN: is too short");
    expect(message).toContain("DISCORD_WEBHOOK_URL: is not a Discord webhook URL");
    expect(message).not.toMatch(/-secret/);
  });

  it("does not put secrets into process.env and lists them for the redactor", () => {
    const env = load(TOKENS);
    expect(Object.values(process.env)).not.toContain(FAKE_SONAR);
    expect(secretValues(env)).toEqual([FAKE_SONAR, FAKE_GITHUB]);
  });
});
