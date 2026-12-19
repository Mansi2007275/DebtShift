import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createRequestJson } from "../src/integrations/http.js";
import { effortToMinutes, SonarClient, type SonarIssue } from "../src/integrations/sonar.js";
import { fastRetry } from "./helpers.js";

const BASE = "https://sonar.test";
const KEY = "org_repo";
const SHA = "a".repeat(40);
const OTHER = "b".repeat(40);

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const raw = (key: string, extra: object = {}) => ({
  key,
  rule: "javascript:S7773",
  severity: "MINOR",
  type: "CODE_SMELL",
  component: `${KEY}:backend/index.js`,
  line: 239,
  message: "Prefer Number.parseInt",
  effort: "2min",
  status: "OPEN",
  ...extra,
});

const client = () =>
  new SonarClient({
    baseUrl: BASE,
    organization: "org",
    projectKey: KEY,
    baseBranch: "master",
    token: "t",
    request: createRequestJson(fastRetry().deps),
  });

/** Serves the issues in pages and records the queries. */
function issues(list: object[], total = list.length) {
  const queries: URLSearchParams[] = [];
  server.use(
    http.get(`${BASE}/api/issues/search`, ({ request }) => {
      const query = new URL(request.url).searchParams;
      queries.push(query);
      const size = Number(query.get("ps") ?? 100);
      const start = (Number(query.get("p") ?? 1) - 1) * size;
      return HttpResponse.json({ total, issues: list.slice(start, start + size) });
    }),
  );
  return queries;
}

/** The commits SonarQube reports as analysed, one per read. The last one repeats. */
function analysed(...shas: (string | undefined)[]) {
  let reads = 0;
  const commit = () => {
    const sha = shas[Math.min(reads++, shas.length - 1)];
    return sha === undefined ? {} : { commit: { sha } };
  };
  server.use(
    http.get(`${BASE}/api/project_pull_requests/list`, () =>
      HttpResponse.json({ pullRequests: [{ key: "7", ...commit() }] }),
    ),
    http.get(`${BASE}/api/project_branches/list`, () =>
      HttpResponse.json({ branches: [{ name: "master", ...commit() }] }),
    ),
  );
}

const gate = (body: object) =>
  server.use(http.get(`${BASE}/api/qualitygates/project_status`, () => HttpResponse.json({ projectStatus: body })));

const issue: SonarIssue = {
  key: "I1",
  rule: "javascript:S7773",
  severity: "MINOR",
  type: "CODE_SMELL",
  component: `${KEY}:backend/index.js`,
  filePath: "backend/index.js",
  line: 239,
  textRange: undefined,
  message: "Prefer Number.parseInt",
  effortMinutes: 2,
  tags: [],
};

describe("searchIssues", () => {
  it("reads every page", async () => {
    const queries = issues(Array.from({ length: 1201 }, (_, i) => raw(`I${i}`)));
    const found = await client().searchIssues({ types: ["BUG", "CODE_SMELL"] });
    expect(found).toHaveLength(1201);
    expect(queries.map((q) => q.get("p"))).toEqual(["1", "2", "3"]);
    expect(Object.fromEntries(queries[0] ?? [])).toMatchObject({
      componentKeys: KEY,
      branch: "master",
      resolved: "false",
      types: "BUG,CODE_SMELL",
    });
  });

  it("maps the fields", async () => {
    issues([raw("I1"), raw("I2", { component: KEY, line: undefined, effort: undefined, tags: ["cwe"] })]);
    const [first, second] = await client().searchIssues();
    expect(first).toEqual(issue);
    expect(second).toMatchObject({ filePath: undefined, line: undefined, effortMinutes: 0, tags: ["cwe"] });
  });

  it("refuses a list that is incomplete, too long or unreadable", async () => {
    issues([raw("I1")], 900);
    await expect(client().searchIssues()).rejects.toThrow(/only 1 of 900 issues/);
    issues([], 10_001);
    await expect(client().searchIssues()).rejects.toThrow(/more than can be read/);
    server.use(http.get(`${BASE}/api/issues/search`, () => HttpResponse.json({ hello: 1 })));
    await expect(client().searchIssues()).rejects.toThrow(/unexpected answer/);
  });

  it("fails with the status when access is refused", async () => {
    server.use(http.get(`${BASE}/api/issues/search`, () => HttpResponse.json({}, { status: 401 })));
    await expect(client().searchIssues()).rejects.toMatchObject({ status: 401, retryable: false });
  });
});

describe("pull requests", () => {
  it("never reads 0 issues of an unanalysed pull request as clean", async () => {
    issues([]);
    analysed(undefined);
    await expect(client().issuesForPullRequest(7)).resolves.toBeUndefined();
    await expect(client().issuesForPullRequest(8)).resolves.toBeUndefined();
    await expect(client().qualityGateForPullRequest(7)).resolves.toEqual({ status: "NONE", conditions: [] });
  });

  it("returns results with the commit they belong to", async () => {
    issues([raw("N1")]);
    analysed(SHA);
    gate({
      status: "ERROR",
      conditions: [
        { status: "ERROR", metricKey: "new_coverage", errorThreshold: "80", actualValue: "10" },
        { status: "OK", metricKey: "x" },
      ],
    });
    await expect(client().issuesForPullRequest(7)).resolves.toMatchObject({
      analysedSha: SHA,
      issues: [{ key: "N1" }],
    });
    await expect(client().qualityGateForPullRequest(7)).resolves.toEqual({
      status: "ERROR",
      analysedSha: SHA,
      conditions: [
        { metric: "new_coverage", status: "ERROR", threshold: "80", actual: "10" },
        { metric: "x", status: "OK" },
      ],
    });
  });

  it("drops a result when a new analysis finished meanwhile", async () => {
    gate({ status: "OK" });
    analysed(SHA, OTHER);
    await expect(client().qualityGateForPullRequest(7)).resolves.toMatchObject({ status: "NONE" });
  });

  it("treats an unknown gate status as a failure", async () => {
    analysed(SHA);
    gate({ status: "WARN" });
    await expect(client().qualityGateForPullRequest(7)).resolves.toMatchObject({ status: "ERROR" });
    gate({ status: "OK" });
    await expect(client().qualityGateForPullRequest(7)).resolves.toMatchObject({ status: "OK" });
  });
});

describe("isIssueFixed", () => {
  const onMaster = { branch: "master", sha: SHA };

  it.each([
    ["closed as fixed", [raw("I1", { status: "CLOSED", resolution: "FIXED" })], SHA, "fixed"],
    ["still open", [raw("I1")], SHA, "still_present"],
    ["removed with its rule", [raw("I1", { status: "CLOSED", resolution: "REMOVED" })], SHA, "unknown"],
    ["not listed", [], SHA, "unknown"],
    ["closed, but on another commit", [raw("I1", { resolution: "FIXED" })], OTHER, "unknown"],
    ["closed, but never analysed", [raw("I1", { resolution: "FIXED" })], undefined, "unknown"],
  ])("on a branch, %s", async (_, list, sha, verdict) => {
    issues(list);
    analysed(sha);
    await expect(client().isIssueFixed(issue, onMaster)).resolves.toBe(verdict);
  });

  it.each([
    ["no new issue", [], SHA, "unknown"],
    ["the same problem again", [raw("N1", { line: 300 })], SHA, "still_present"],
    ["another problem", [raw("N1", { message: "else" })], SHA, "unknown"],
    ["an older analysis", [raw("N1")], OTHER, "unknown"],
  ])("never says fixed on a pull request: %s", async (_, list, sha, verdict) => {
    issues(list);
    analysed(sha);
    await expect(client().isIssueFixed(issue, { pullRequest: 7, sha: SHA })).resolves.toBe(verdict);
  });
});

describe("measures and rules", () => {
  it("leaves a missing metric undefined", async () => {
    const queries: (string | null)[] = [];
    server.use(
      http.get(`${BASE}/api/measures/component`, ({ request }) => {
        queries.push(new URL(request.url).searchParams.get("pullRequest"));
        return HttpResponse.json({ component: { measures: [{ metric: "bugs", value: "5" }] } });
      }),
    );
    const measures = await client().measures({ branch: "master" });
    expect(measures.bugs).toBe(5);
    expect(measures.coverage).toBeUndefined();
    await client().measures({ pullRequest: 7 });
    expect(queries).toEqual([null, "7"]);
  });

  it("asks for a rule once, but asks again after a failure", async () => {
    let calls = 0;
    server.use(
      http.get(`${BASE}/api/rules/show`, () => {
        calls += 1;
        if (calls === 1) return HttpResponse.json({}, { status: 404 });
        return HttpResponse.json({ rule: { key: "r", name: "Rule", htmlDesc: "<p>x</p>" } });
      }),
    );
    const sonar = client();
    await expect(sonar.ruleDetail("r")).rejects.toThrow(/404/);
    await expect(sonar.ruleDetail("r")).resolves.toMatchObject({ name: "Rule", descriptionHtml: "<p>x</p>" });
    await sonar.ruleDetail("r");
    expect(calls).toBe(2);
  });
});

describe("effortToMinutes", () => {
  it.each([
    ["2min", 2],
    ["1h", 60],
    ["1h30min", 90],
    ["1d2h", 600],
    [undefined, 0],
    ["odd", 0],
  ])("%s is %i", (text, minutes) => expect(effortToMinutes(text)).toBe(minutes));
});
