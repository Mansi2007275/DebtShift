import { agent, createOmega, type JsonObject } from "@future-agi/omega-core";
import type { RunClaude } from "../integrations/claude-cli.js";
import type { CheckRun } from "../integrations/github.js";
import type { GateResult, SonarIssue } from "../integrations/sonar.js";
import { createClaudeModelProvider } from "./claude-provider.js";

const AGENT_ID = "babysitter";
const SCHEMA: JsonObject = {
  type: "object",
  properties: { summary: { type: "string" } },
  required: ["summary"],
  additionalProperties: false,
};

export interface FailureSummaryInput {
  readonly gate: GateResult;
  readonly newIssues: readonly SonarIssue[];
  readonly failedChecks: readonly CheckRun[];
}

/** A short, plain summary of why a pull request's gate or checks failed. Never throws; a bad answer falls back. */
export type SummarizeFailure = (input: FailureSummaryInput) => Promise<string>;

export interface FailureSummarizerOptions {
  readonly model: string;
  readonly timeoutMs: number;
  readonly runClaude?: RunClaude;
}

const promptFor = (input: FailureSummaryInput): string =>
  [
    "A pull request's SonarQube gate or a GitHub check failed after a fix. Summarise what failed in exactly 3 plain lines, no markdown.",
    `Gate status: ${input.gate.status}`,
    `Failed gate conditions: ${
      input.gate.conditions
        .filter((c) => c.status !== "OK")
        .map((c) => `${c.metric} ${c.actual ?? "?"} vs ${c.threshold ?? "?"}`)
        .join("; ") || "none"
    }`,
    `New SonarQube issues: ${
      input.newIssues.map((i) => `${i.rule} in ${i.filePath ?? i.component}: ${i.message}`).join("; ") || "none"
    }`,
    `Failed checks: ${input.failedChecks.map((c) => `${c.name}: ${c.conclusion ?? "?"}`).join("; ") || "none"}`,
  ].join("\n");

/** Built from the same data as the LLM prompt, so a timeout or a bad answer never blocks the retry. */
function fallbackSummary(input: FailureSummaryInput): string {
  return [
    `Gate ${input.gate.status}.`,
    input.newIssues.length > 0 ? `${input.newIssues.length} new SonarQube issue(s).` : "No new SonarQube issues.",
    input.failedChecks.length > 0
      ? `${input.failedChecks.length} failing check(s): ${input.failedChecks.map((c) => c.name).join(", ")}.`
      : "No failing checks.",
  ].join("\n");
}

/**
 * Asks an Omega agent (the Claude Haiku plan provider, docs/VERIFIED.md Decisions #3) for a 3 line plain summary
 * of why a pull request's gate failed. The numbers Babysitter acts on all come from code; this is only the text
 * Tirion reads before its retry.
 */
export function createFailureSummarizer(options: FailureSummarizerOptions): SummarizeFailure {
  const provider = createClaudeModelProvider({
    model: options.model,
    timeoutMs: options.timeoutMs,
    ...(options.runClaude === undefined ? {} : { runClaude: options.runClaude }),
  });
  const app = createOmega({
    providers: [provider],
    agents: [
      agent({
        id: AGENT_ID,
        name: "Babysitter",
        model: provider.id,
        tools: [],
        instructions:
          "You help DebtShift's Babysitter agent summarise one failed pull request gate in exactly 3 plain lines, as JSON matching the given schema.",
      }),
    ],
    askAgents: false,
  });

  return async (input) => {
    try {
      const result = await app.runJson<{ summary: string }>(AGENT_ID, promptFor(input), { output: { schema: SCHEMA } });
      return result.value.summary.slice(0, 600);
    } catch {
      return fallbackSummary(input);
    }
  };
}
