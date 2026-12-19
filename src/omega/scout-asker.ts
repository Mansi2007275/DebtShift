import { agent, createOmega, type JsonObject } from "@future-agi/omega-core";
import type { RuntimeBehaviourAsker } from "../agents/scout.js";
import type { RunClaude } from "../integrations/claude-cli.js";
import type { SonarIssue } from "../integrations/sonar.js";
import { createClaudeModelProvider } from "./claude-provider.js";

const AGENT_ID = "scout";
const SCHEMA: JsonObject = {
  type: "object",
  properties: {
    answer: { type: "string", enum: ["yes", "no"] },
    reason: { type: "string" },
  },
  required: ["answer", "reason"],
  additionalProperties: false,
};

interface Answer {
  readonly answer: "yes" | "no";
  readonly reason: string;
}

export interface RuntimeBehaviourAskerOptions {
  readonly model: string;
  readonly timeoutMs: number;
  readonly runClaude?: RunClaude;
}

const questionFor = (issue: SonarIssue): string =>
  [
    "Could fixing this SonarQube issue change the program's runtime behaviour, not just its style?",
    "Answer with one sentence as the reason.",
    `Rule: ${issue.rule}`,
    `File: ${issue.filePath ?? issue.component}`,
    `Message: ${issue.message}`,
  ].join("\n");

/**
 * Builds the one borderline-risk question Scout asks through Omega, using the Claude Haiku plan provider
 * (docs/VERIFIED.md, Decisions #3). A failure here, including a usage limit, never lowers or raises the score
 * on its own: it is read as "no answer", so the issue keeps its code-only score.
 */
export function createRuntimeBehaviourAsker(options: RuntimeBehaviourAskerOptions): RuntimeBehaviourAsker {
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
        name: "Scout",
        model: provider.id,
        tools: [],
        instructions:
          "You help DebtShift's Scout agent judge one SonarQube issue. Answer only the question asked, as JSON matching the given schema.",
      }),
    ],
    askAgents: false,
  });

  return async (issue) => {
    try {
      const result = await app.runJson<Answer>(AGENT_ID, questionFor(issue), { output: { schema: SCHEMA } });
      return { yes: result.value.answer === "yes", reason: result.value.reason.slice(0, 200) };
    } catch {
      // A usage limit, a timeout or a bad reply: read as "no answer". Scout's refill loop has no pause point of its
      // own (src/orchestrator/orchestrator.ts only pauses around a worker's step), so this never throws onward.
      return undefined;
    }
  };
}
