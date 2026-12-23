import { join } from "node:path";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { readEvents, runReportCommand } from "../src/commands/report.js";
import { projectConfig, writeProject } from "./helpers.js";

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const KEY = "Mansi2007275_software-discovery-tool";
const issue = {
  key: "I1",
  rule: "javascript:S7773",
  severity: "MINOR",
  type: "CODE_SMELL",
  component: `${KEY}:backend/index.js`,
  line: 239,
  message: "Prefer Number.parseInt",
  effort: "2min",
  status: "OPEN",
};

function project() {
  const config = projectConfig();
  config["night"] = { gapMinutes: 0 };
  server.use(
    http.get("https://sonarcloud.io/api/issues/search", () => HttpResponse.json({ total: 1, issues: [issue] })),
    http.get("https://sonarcloud.io/api/measures/component", () => HttpResponse.json({ component: { measures: [] } })),
  );
  return writeProject(config);
}

// runReportCommand's non--refresh-merged path builds a real Claude CLI summariser with no mock hook
// (createNightSummarizer takes no runClaude override here), so only the paths that return before or without
// touching it are exercised: a real run would make a real Claude call, which this task forbids.
describe("runReportCommand", () => {
  it("readEvents returns an empty array when the run's events file does not exist", () => {
    const rootDir = project();
    expect(readEvents(join(rootDir, "runs"), "2026-01-01")).toEqual([]);
  });

  it("throws REPORT_NOT_FOUND when there is no stored run for the requested date", async () => {
    const rootDir = project();
    await expect(runReportCommand({ date: "2026-01-01" }, { rootDir, out: () => undefined })).rejects.toMatchObject({
      code: "REPORT_NOT_FOUND",
    });
  });

  it("throws UNKNOWN_TARGET when asked for a target id that is not in the config", async () => {
    const rootDir = project();
    await expect(runReportCommand({ target: "nope" }, { rootDir, out: () => undefined })).rejects.toMatchObject({
      code: "UNKNOWN_TARGET",
    });
  });

  it("--refresh-merged throws REPORT_NOT_FOUND when nothing was reported yet for that date", async () => {
    const rootDir = project();
    await expect(runReportCommand({ refreshMerged: true }, { rootDir, out: () => undefined })).rejects.toMatchObject({
      code: "REPORT_NOT_FOUND",
    });
  });
});
