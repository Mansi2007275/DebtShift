import type { Stage } from "./types.js";

export interface PipelineStage {
  id: Stage;
  name: string;
  role: string;
  line: string;
}

/** What each agent does. This is a description of the crew, not run data. */
export const STAGES: readonly PipelineStage[] = [
  { id: "scout", name: "Scout", role: "finds", line: "Reads open SonarQube issues and keeps only the safe, small ones." },
  {
    id: "fixer",
    name: "Fixer",
    role: "Tirion",
    line: "Has Tirion fix one issue in its own worktree, runs the tests, opens a draft PR.",
  },
  {
    id: "babysitter",
    name: "Babysitter",
    role: "waits",
    line: "Waits for the quality gate and GitHub checks on the latest commit, and sends Tirion back when the gate fails.",
  },
  { id: "reporter", name: "Reporter", role: "writes", line: "Writes the morning report: what is ready, what was skipped and why." },
];

export function stageIndex(stage: Stage | null): number {
  if (stage === null) return -1;
  return STAGES.findIndex((item) => item.id === stage);
}
