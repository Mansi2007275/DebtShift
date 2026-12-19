// Run by tests/durable.test.ts. Starts a step that never ends, so the test can kill this process in the middle of it.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createDurableRun } from "../../src/omega/durable.js";
import { JobStore } from "../../src/pipeline/store.js";
import { newJob } from "../../src/pipeline/job.js";
const T0 = new Date("2026-12-20T17:30:00Z");

const [dir = ""] = process.argv.slice(2);
const { store } = JobStore.open({ dir, runId: "r-20261220", targetId: "t", now: T0.toISOString() });
const durable = createDurableRun({ store, journalPath: join(dir, "journal.json") });
const issue = {
  key: "K1",
  rule: "r:S1",
  severity: "MINOR",
  type: "CODE_SMELL",
  component: "p:a.js",
  filePath: "a.js",
  line: 1,
  textRange: undefined,
  message: "m",
  effortMinutes: 1,
  tags: [],
};
const risk = { score: 0, reasons: [] };
const [added] = store.add([newJob({ targetId: "t", issue, risk, state: "QUEUED", now: T0.toISOString() })]);
if (added === undefined) throw new Error("no job");
await durable.runStep(added, "claim", () => Promise.resolve({ done: 1 }));
await durable.runStep(added, "worktree", async () => {
  writeFileSync(join(dir, "hanging"), "1");
  await new Promise(() => setInterval(() => undefined, 1000));
  return { never: true };
});
