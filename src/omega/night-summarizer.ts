import { agent, createOmega, type JsonObject } from "@future-agi/omega-core";
import type { RunClaude } from "../integrations/claude-cli.js";
import { createClaudeModelProvider } from "./claude-provider.js";

const AGENT_ID = "reporter";
const SCHEMA: JsonObject = {
  type: "object",
  properties: {
    headline: { type: "string" },
    skipSentences: { type: "object", additionalProperties: { type: "string" } },
  },
  required: ["headline", "skipSentences"],
  additionalProperties: false,
};

export interface NightSummaryInput {
  readonly readyPrs: number;
  readonly fixedOnRetry: number;
  readonly needsHuman: number;
  /** Skip reason (the code, for example "tests_failed" or "guard:eslint_disable") to how many jobs hit it. */
  readonly skipGroups: Readonly<Record<string, number>>;
}

export interface NightSummary {
  /** 2 to 3 plain lines, no markdown. */
  readonly headline: string;
  /** One plain sentence per skip reason group, keyed by the same reason code. */
  readonly skipSentences: Readonly<Record<string, string>>;
}

export type SummarizeNight = (input: NightSummaryInput) => Promise<NightSummary>;

export interface NightSummarizerOptions {
  readonly model: string;
  readonly timeoutMs: number;
  readonly runClaude?: RunClaude;
}

const promptFor = (input: NightSummaryInput): string =>
  [
    "Summarise one night of DebtShift's autonomous fixes in 2 to 3 plain lines, no markdown.",
    `Ready for review: ${input.readyPrs}. Fixed on a gate retry: ${input.fixedOnRetry}. Needs a human: ${input.needsHuman}.`,
    "For each skip reason below, answer with one plain sentence explaining it to a non-technical reader, keyed by the same reason code.",
    `Skip reasons: ${Object.entries(input.skipGroups).map(([reason, count]) => `${reason} (${count})`).join("; ") || "none"}`,
  ].join("\n");

/** Built from the same numbers as the LLM prompt. Used whenever the Claude plan has no answer. */
function fallbackSummary(input: NightSummaryInput): NightSummary {
  const headline = [
    `Ready for you: ${input.readyPrs} PR(s).`,
    input.fixedOnRetry > 0 ? `${input.fixedOnRetry} of them needed a gate retry first.` : "",
    `${input.needsHuman} issue(s) were left for a human to judge.`,
  ]
    .filter((line) => line !== "")
    .join(" ");
  const skipSentences = Object.fromEntries(
    Object.entries(input.skipGroups).map(([reason, count]) => [reason, `${count} job(s) were skipped: ${reason}.`]),
  );
  return { headline, skipSentences };
}

/**
 * Asks an Omega agent (the Claude Haiku plan provider, docs/VERIFIED.md Decisions #3) for the morning report's
 * headline and one plain sentence per skip reason. Every number in the report comes from code; this only writes
 * the words around them (docs/PLAN.md, Reporter).
 */
export function createNightSummarizer(options: NightSummarizerOptions): SummarizeNight {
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
        name: "Reporter",
        model: provider.id,
        tools: [],
        instructions:
          "You help DebtShift's Reporter agent write a short, honest morning report, as JSON matching the given schema.",
      }),
    ],
    askAgents: false,
  });

  return async (input) => {
    try {
      const result = await app.runJson<NightSummary>(AGENT_ID, promptFor(input), { output: { schema: SCHEMA } });
      return {
        headline: result.value.headline.slice(0, 400),
        skipSentences: Object.fromEntries(
          Object.entries(result.value.skipSentences).map(([reason, sentence]) => [reason, sentence.slice(0, 200)]),
        ),
      };
    } catch {
      return fallbackSummary(input);
    }
  };
}
