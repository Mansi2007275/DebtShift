import { FileMemoryStore, type MemoryRecord } from "@future-agi/omega-memory";

export type RuleOutcome = "ready" | "skipped" | "merged_by_human" | "closed_by_human";

export interface RuleStats {
  readonly ready: number;
  readonly skipped: number;
  readonly mergedByHuman: number;
  readonly closedByHuman: number;
}

const EMPTY_STATS: RuleStats = { ready: 0, skipped: 0, mergedByHuman: 0, closedByHuman: 0 };

interface StoredContent {
  readonly rule: string;
  readonly stats: RuleStats;
}

function isStoredContent(value: unknown): value is StoredContent {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record["rule"] === "string" && typeof record["stats"] === "object" && record["stats"] !== null;
}

function parseContent(content: string): StoredContent | undefined {
  try {
    const value: unknown = JSON.parse(content);
    return isStoredContent(value) ? value : undefined;
  } catch {
    // Not one of ours: a record from another store or an older format.
    return undefined;
  }
}

const tagOf = (rule: string): string => `rule:${rule}`;

/** The store methods `LearningStore` needs, so a test can give an in-memory fake. */
export type MemoryBackend = Pick<FileMemoryStore, "put" | "list" | "update">;

export interface LearningStoreOptions {
  readonly filePath: string;
  /** Keeps one target's rules apart from another's. */
  readonly workspaceId: string;
  readonly store?: MemoryBackend;
}

/**
 * Remembers, per rule, how many times a job of this target ended READY, SKIPPED, merged by a human or closed by a
 * human (docs/PROMPTS.md, Prompt 05). Scout reads it for the "rule failed twice before" risk signal and for the
 * skip-list of rules a human has rejected. Backed by Omega's `FileMemoryStore` (docs/VERIFIED.md, "g. Memory").
 */
export class LearningStore {
  private readonly store: MemoryBackend;
  private readonly workspaceId: string;

  constructor(options: LearningStoreOptions) {
    this.workspaceId = options.workspaceId;
    this.store = options.store ?? new FileMemoryStore(options.filePath);
  }

  private async findRecord(rule: string): Promise<MemoryRecord | undefined> {
    const records = await this.store.list("workspace");
    return records.find(
      (record) => record.workspaceId === this.workspaceId && record.tags.includes(tagOf(rule)) && parseContent(record.content)?.rule === rule,
    );
  }

  async statsOf(rule: string): Promise<RuleStats> {
    const existing = await this.findRecord(rule);
    return existing === undefined ? EMPTY_STATS : (parseContent(existing.content)?.stats ?? EMPTY_STATS);
  }

  async recordOutcome(rule: string, outcome: RuleOutcome): Promise<void> {
    const existing = await this.findRecord(rule);
    const before = existing === undefined ? EMPTY_STATS : (parseContent(existing.content)?.stats ?? EMPTY_STATS);
    const stats: RuleStats = {
      ready: before.ready + (outcome === "ready" ? 1 : 0),
      skipped: before.skipped + (outcome === "skipped" ? 1 : 0),
      mergedByHuman: before.mergedByHuman + (outcome === "merged_by_human" ? 1 : 0),
      closedByHuman: before.closedByHuman + (outcome === "closed_by_human" ? 1 : 0),
    };
    const content = JSON.stringify({ rule, stats } satisfies StoredContent);
    if (existing === undefined) {
      await this.store.put({
        scope: "workspace",
        workspaceId: this.workspaceId,
        content,
        tags: [tagOf(rule)],
        importance: 0.5,
      });
    } else {
      await this.store.update(existing.id, { content });
    }
  }

  /** True once this rule has been SKIPPED at least twice: Scout adds +25 for it (src/guards/risk.ts). */
  async failedTwice(rule: string): Promise<boolean> {
    return (await this.statsOf(rule)).skipped >= 2;
  }

  /** Rules a human has closed at least once. Scout drops matching issues instead of queueing them again. */
  async skipList(): Promise<string[]> {
    const records = await this.store.list("workspace");
    const rules: string[] = [];
    for (const record of records) {
      if (record.workspaceId !== this.workspaceId) continue;
      const parsed = parseContent(record.content);
      if (parsed !== undefined && parsed.stats.closedByHuman > 0) rules.push(parsed.rule);
    }
    return rules;
  }
}
