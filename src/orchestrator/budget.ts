import { BudgetExceededError } from "../errors.js";
import type { RunMeta } from "../pipeline/store.js";

export interface BudgetLimits {
  readonly maxModelUsd: number;
  readonly maxTirionMinutesTotal: number;
}

export interface BudgetUsage {
  readonly modelUsd: number;
  readonly tirionMinutes: number;
}

/**
 * Counts what the night has used. The numbers live in the run file, so a restart continues the count.
 * Model dollars are always an estimate: the Claude CLI reports a list price, and the plan itself is a subscription.
 */
export class Budget {
  readonly modelUsdIsEstimate = true;
  private readonly meta: RunMeta;
  private readonly limits: BudgetLimits;
  private readonly save: () => void;

  constructor(meta: RunMeta, limits: BudgetLimits, save: () => void) {
    this.meta = meta;
    this.limits = limits;
    this.save = save;
  }

  addModelUsd(usd: number): void {
    this.meta.budget.modelUsd += Math.max(0, usd);
    this.save();
  }

  addTirionMinutes(minutes: number): void {
    this.meta.budget.tirionMinutes += Math.max(0, minutes);
    this.save();
  }

  get usage(): BudgetUsage {
    return { modelUsd: this.meta.budget.modelUsd, tirionMinutes: this.meta.budget.tirionMinutes };
  }

  /** The first budget that is used up, or undefined. Whoever sees one finishes the current step and takes no new job. */
  exceeded(): BudgetExceededError | undefined {
    const { modelUsd, tirionMinutes } = this.usage;
    if (tirionMinutes >= this.limits.maxTirionMinutesTotal) {
      return new BudgetExceededError("tirion_minutes", Math.round(tirionMinutes), this.limits.maxTirionMinutesTotal);
    }
    if (modelUsd >= this.limits.maxModelUsd) {
      return new BudgetExceededError("model_usd", Number(modelUsd.toFixed(2)), this.limits.maxModelUsd);
    }
    return undefined;
  }
}
