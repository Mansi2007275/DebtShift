import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { GitHubClient } from "../src/integrations/github.js";
import { fastRetry } from "./helpers.js";

const API = "https://api.github.com";
const REPO = `${API}/repos/me/tool`;
const BRANCH = "debtshift/K1";

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const pull = (extra: object = {}) => ({
  number: 7,
  html_url: "https://github.com/me/tool/pull/7",
  node_id: "PR_7",
  state: "open",
  draft: true,
  merged_at: null,
  head: { ref: BRANCH, sha: "a".repeat(40) },
  ...extra,
});

const client = (dryRun = false) =>
  new GitHubClient({
    target: { owner: "me", repo: "tool", baseBranch: "master" },
    branchPrefix: "debtshift/",
    token: "t",
    dryRun,
    retry: fastRetry().deps,
  });

const input = { branch: BRANCH, title: "T", body: "B" };

/** A tiny GitHub that remembers pull requests. `lose` answers are dropped after the request took effect. */
function world(existing: object[] = [], lose = 0) {
  const pulls = [...existing];
  const created: unknown[] = [];
  server.use(
    http.get(`${REPO}/pulls`, () => HttpResponse.json(pulls)),
    http.post(`${REPO}/pulls`, async ({ request }) => {
      created.push(await request.json());
      pulls.push(pull());
      return created.length <= lose ? HttpResponse.error() : HttpResponse.json(pull(), { status: 201 });
    }),
  );
  return created;
}

describe("createDraftPullRequest", () => {
  it("creates a draft against the base branch of the same repo", async () => {
    const created = world();
    await expect(client().createDraftPullRequest(input)).resolves.toMatchObject({ number: 7, draft: true });
    expect(created).toEqual([{ head: BRANCH, base: "master", title: "T", body: "B", draft: true }]);
  });

  it("reuses the open one, also when the answer to its creation was lost", async () => {
    const none = world([pull()]);
    await expect(client().createDraftPullRequest(input)).resolves.toMatchObject({ number: 7 });
    expect(none).toHaveLength(0);
    const once = world([], 1);
    await expect(client().createDraftPullRequest(input)).resolves.toMatchObject({ number: 7 });
    expect(once).toHaveLength(1);
  });

  it("does not open a closed one again", async () => {
    const created = world([pull({ state: "closed" })]);
    await expect(client().createDraftPullRequest(input)).rejects.toMatchObject({ rule: "pull_request_closed" });
    expect(created).toHaveLength(0);
  });

  it.each(["master", "debtshift/", "feature/x"])("refuses the branch %s", (branch) => {
    expect(() => client().createDraftPullRequest({ ...input, branch })).toThrow(/crew_branch_only/);
  });

  it("sends nothing in a dry run", async () => {
    const created = world();
    await expect(client(true).createDraftPullRequest(input)).rejects.toMatchObject({ rule: "dry_run" });
    expect(created).toHaveLength(0);
  });
});

describe("reading", () => {
  it("reads a pull request and its state", async () => {
    server.use(
      http.get(`${REPO}/pulls/7`, () =>
        HttpResponse.json(pull({ state: "closed", draft: undefined, merged_at: "2026-12-20T00:00:00Z" })),
      ),
    );
    await expect(client().getPullRequest(7)).resolves.toMatchObject({ state: "closed", draft: false });
    await expect(client().isMerged(7)).resolves.toBe(true);
  });

  it("finds only an open pull request of exactly this branch", async () => {
    world([pull({ head: { ref: "debtshift/K10", sha: "b" } }), pull({ state: "closed" })]);
    await expect(client().findOpenPullRequestForBranch(BRANCH)).resolves.toBeUndefined();
  });

  it("reads all check runs of a commit", async () => {
    const run = (name: string) => ({
      name,
      app: { slug: "ci" },
      status: "completed",
      conclusion: "success",
      html_url: null,
    });
    server.use(
      http.get(`${REPO}/commits/abc/check-runs`, ({ request }) => {
        const second = new URL(request.url).searchParams.get("page") === "2";
        const link = `<${REPO}/commits/abc/check-runs?per_page=100&page=2>; rel="next"`;
        return HttpResponse.json(
          { total_count: 2, check_runs: [run(second ? "b" : "a")] },
          { headers: second ? {} : { link } },
        );
      }),
    );
    const runs = await client().listCheckRunsForSha("abc");
    expect(runs.map((r) => r.name)).toEqual(["a", "b"]);
    expect(runs[0]).toMatchObject({ app: "ci", conclusion: "success" });
  });

  it("reads a file's text at a ref, base64-decoded", async () => {
    server.use(
      http.get(`${REPO}/contents/src%2Ffoo.js`, () =>
        HttpResponse.json({ type: "file", content: Buffer.from("hello\n").toString("base64") }),
      ),
      http.get(`${REPO}/contents/missing.js`, () => HttpResponse.json({ message: "Not Found" }, { status: 404 })),
    );
    await expect(client().getFileContent("src/foo.js", "master")).resolves.toBe("hello\n");
    await expect(client().getFileContent("missing.js", "master")).resolves.toBeUndefined();
  });

  it("retries a 502 and reports a 404 at once", async () => {
    let calls = 0;
    server.use(
      http.get(`${REPO}/pulls/7`, () =>
        ++calls === 1 ? HttpResponse.json({}, { status: 502 }) : HttpResponse.json(pull()),
      ),
      http.get(`${REPO}/pulls/8`, () => HttpResponse.json({ message: "Not Found" }, { status: 404 })),
    );
    await expect(client().getPullRequest(7)).resolves.toMatchObject({ number: 7 });
    expect(calls).toBe(2);
    await expect(client().getPullRequest(8)).rejects.toMatchObject({ code: "EXTERNAL_SERVICE", status: 404 });
  });
});

describe("draft state", () => {
  function graphql(body: object, current: object = {}) {
    const queries: string[] = [];
    server.use(
      http.get(`${REPO}/pulls/7`, () => HttpResponse.json(pull(current))),
      http.post(`${API}/graphql`, async ({ request }) => {
        queries.push(((await request.json()) as { query: string }).query);
        return HttpResponse.json(body);
      }),
    );
    return queries;
  }

  it("changes it only when needed", async () => {
    const queries = graphql({ data: {} });
    await client().markReadyForReview(7);
    await client().convertToDraft(7);
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain("markPullRequestReadyForReview");
    const back = graphql({ data: {} }, { draft: false });
    await client().convertToDraft(7);
    expect(back[0]).toContain("convertPullRequestToDraft");
  });

  it("reports a GraphQL error, a dry run and a pull request that is not ours", async () => {
    graphql({ errors: [{ message: "no access" }] });
    await expect(client().markReadyForReview(7)).rejects.toThrow(/no access/);
    await expect(client(true).markReadyForReview(7)).rejects.toMatchObject({ rule: "dry_run" });
    graphql({ data: {} }, { head: { ref: "someone/else", sha: "b" } });
    await expect(client().markReadyForReview(7)).rejects.toMatchObject({ rule: "crew_branch_only" });
  });
});

describe("labels", () => {
  it("adds labels, and removes one only when it is there", async () => {
    const seen: unknown[] = [];
    server.use(
      http.post(`${REPO}/issues/7/labels`, async ({ request }) => {
        seen.push(await request.json());
        return HttpResponse.json([]);
      }),
      http.get(`${REPO}/issues/7/labels`, () => HttpResponse.json([{ name: "debtshift" }])),
      http.delete(`${REPO}/issues/7/labels/debtshift`, () => {
        seen.push("deleted");
        return HttpResponse.json([]);
      }),
    );
    await client().addLabels(7, ["debtshift"]);
    await client().removeLabel(7, "debtshift");
    await client().removeLabel(7, "other");
    expect(seen).toEqual([{ labels: ["debtshift"] }, "deleted"]);
    await expect(client(true).addLabels(7, ["x"])).rejects.toMatchObject({ rule: "dry_run" });
  });
});
