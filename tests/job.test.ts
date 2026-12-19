import { describe, expect, it } from "vitest";
import {
  advanceTo,
  canTransition,
  JOB_STATES,
  resumeStep,
  skipJob,
  transition,
  type JobState,
} from "../src/pipeline/job.js";
import { job, T0 } from "./pipeline-helpers.js";

const now = T0.toISOString();
const LEGAL: [JobState, JobState][] = [
  ["QUEUED", "CLAIMED"],
  ["QUEUED", "SKIPPED"],
  ["CLAIMED", "FIXING"],
  ["CLAIMED", "SKIPPED"],
  ["FIXING", "TESTING"],
  ["FIXING", "SKIPPED"],
  ["TESTING", "FIXING"],
  ["TESTING", "PR_DRAFT"],
  ["TESTING", "SKIPPED"],
  ["PR_DRAFT", "GATE_WAIT"],
  ["PR_DRAFT", "SKIPPED"],
  ["GATE_WAIT", "RETRYING"],
  ["GATE_WAIT", "READY_FOR_HUMAN"],
  ["GATE_WAIT", "SKIPPED"],
  ["RETRYING", "TESTING"],
  ["RETRYING", "GATE_WAIT"],
  ["RETRYING", "SKIPPED"],
];

describe("transitions", () => {
  it.each(LEGAL)("%s to %s is legal", (from, to) => {
    const j = job("A");
    j.state = from;
    transition(j, to, now);
    expect(j.state).toBe(to);
  });

  it("allows nothing else", () => {
    for (const from of JOB_STATES) {
      for (const to of JOB_STATES) {
        const legal = LEGAL.some(([a, b]) => a === from && b === to);
        expect(canTransition(from, to), `${from} -> ${to}`).toBe(legal);
      }
    }
  });

  it.each([
    ["QUEUED", "FIXING"],
    ["SKIPPED", "QUEUED"],
    ["READY_FOR_HUMAN", "SKIPPED"],
    ["NEEDS_HUMAN", "CLAIMED"],
  ] as const)("throws on %s to %s", (from, to) => {
    const j = job("A");
    j.state = from;
    expect(() => transition(j, to, now)).toThrow(`job A: ${from} cannot go to ${to}`);
  });
});

describe("advanceTo", () => {
  it("does nothing when the job is already there or further on, so a restarted step is harmless", () => {
    const j = job("A");
    j.state = "PR_DRAFT";
    expect(advanceTo(j, "FIXING", now)).toBe(false);
    expect(advanceTo(j, "PR_DRAFT", now)).toBe(false);
    expect(advanceTo(j, "GATE_WAIT", now)).toBe(true);
    expect(j.state).toBe("GATE_WAIT");
  });

  it("still refuses a jump that skips a state", () => {
    expect(() => advanceTo(job("A"), "TESTING", now)).toThrow(/cannot go to/);
  });

  it("lets a retrying job go to a forward state", () => {
    const j = job("A");
    j.state = "RETRYING";
    expect(advanceTo(j, "GATE_WAIT", now)).toBe(true);
  });
});

describe("skipJob and resumeStep", () => {
  it("records the reason once", () => {
    const j = job("A");
    skipJob(j, "tests_failed", now);
    skipJob(j, "other", now);
    expect(j).toMatchObject({ state: "SKIPPED", skipReason: "tests_failed" });
  });

  it("continues at the open step, or after the last finished one", () => {
    const j = job("A");
    expect(resumeStep(j)).toBeUndefined();
    j.steps.push({ name: "claim", round: 0, startedAt: now, endedAt: now, outcome: "ok" });
    expect(resumeStep(j)).toBe("worktree");
    j.steps.push({ name: "worktree", round: 0, startedAt: now });
    expect(resumeStep(j)).toBe("worktree");
    j.attempts = 1;
    expect(resumeStep(j)).toBeUndefined();
  });
});
