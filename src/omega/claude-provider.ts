import type { ContentPart, Message, ModelProvider, ModelRequest, ModelResponse, TextPart } from "@future-agi/omega-core";
import { DebtShiftError } from "../errors.js";
import { runClaude, type ClaudeRequest, type RunClaude } from "../integrations/claude-cli.js";

export interface ClaudeProviderOptions {
  /** Must be a Haiku model: this provider is for Omega agents, never for Tirion (docs/VERIFIED.md, Decisions #3). */
  readonly model: string;
  readonly timeoutMs: number;
  readonly runClaude?: RunClaude;
  /** Provider id agents select by, in `agent({ model: id })`. Defaults to "claude-cli". */
  readonly id?: string;
}

function textOf(content: string | ContentPart[]): string {
  if (typeof content === "string") return content;
  return content
    .filter((part): part is TextPart => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

const SYSTEM_ROLES: ReadonlySet<Message["role"]> = new Set(["system", "developer"]);

/** Turns an Omega conversation into one `claude -p` call: the system/developer messages become the system prompt. */
export function renderRequest(messages: readonly Message[]): { readonly system: string; readonly prompt: string } {
  const system = messages
    .filter((m) => SYSTEM_ROLES.has(m.role))
    .map((m) => textOf(m.content))
    .join("\n\n");
  const prompt = messages
    .filter((m) => !SYSTEM_ROLES.has(m.role))
    .map((m) => `${m.role}: ${textOf(m.content)}`)
    .join("\n\n");
  return { system, prompt };
}

/**
 * Wraps the Claude CLI's Haiku plan sign-in as an Omega `ModelProvider` (docs/VERIFIED.md, "Claude CLI as an Omega
 * model provider"). Text only, and it cannot call tools: every agent that uses it needs `tools: []`, and the app
 * needs `askAgents: false`.
 */
export function createClaudeModelProvider(options: ClaudeProviderOptions): ModelProvider {
  const run = options.runClaude ?? ((request: ClaudeRequest) => runClaude(request));
  return {
    id: options.id ?? "claude-cli",
    supports: ["text"],
    async generate(request: ModelRequest): Promise<ModelResponse> {
      if (request.tools.length > 0) {
        throw new DebtShiftError("CLAUDE_PROVIDER_NO_TOOLS", "the claude-cli provider takes no tools");
      }
      const { system, prompt } = renderRequest(request.messages);
      const answer = await run({ system, prompt, model: options.model, timeoutMs: options.timeoutMs });
      return {
        content: answer.text,
        usage: {
          inputTokens: answer.usage.inputTokens,
          outputTokens: answer.usage.outputTokens,
          totalTokens: answer.usage.totalTokens,
        },
      };
    },
  };
}
