import { describe, expect, it } from "vitest";
import { allowedOrigins, CsrfTokens, isAllowedHost, isAllowedOrigin } from "../../src/server/lib/csrf.js";
import { buildPrRows, gateOf, parsePulls, statusOf, type GitHubPull, type LocalJob } from "../../src/server/lib/prs.js";
import { LogTail, splitChunk, type TailFs } from "../../src/server/lib/tail.js";

const rawPull = (number: number, ref: string, extra: Record<string, unknown> = {}) => ({
  number,
  html_url: `https://github.com/o/r/pull/${number}`,
  title: `Fix ${number}`,
  state: "open",
  draft: true,
  merged_at: null,
  created_at: "2026-12-20T11:00:00Z",
  head: { ref, sha: "head-sha" },
  ...extra,
});

const localJob = (partial: Partial<LocalJob> = {}): LocalJob => ({
  key: "K1",
  rule: "javascript:S7773",
  branch: "debtshift/K1",
  prNumber: 7,
  prUrl: null,
  gate: { status: "OK", sha: "head-sha" },
  state: "READY_FOR_HUMAN",
  openedAt: "2026-12-20T11:00:03Z",
  updatedAt: "2026-12-20T11:10:00Z",
  ...partial,
});

describe("pull requests", () => {
  it("parses GitHub's list and drops what it cannot read", () => {
    expect(parsePulls({})).toEqual([]);
    const pulls = parsePulls([
      rawPull(1, "debtshift/K1"),
      rawPull(2, "x", { title: 5, state: "closed", draft: "yes", merged_at: "2026", created_at: null }),
      { number: 3 },
      { number: 4, head: "x" },
      null,
      { number: "5", html_url: "u", head: { ref: "a", sha: "b" } },
    ]);
    expect(pulls).toHaveLength(2);
    expect(pulls[1]).toMatchObject({ title: "", state: "closed", draft: false, mergedAt: "2026", createdAt: "" });
  });

  it("names the status", () => {
    const pull = parsePulls([rawPull(1, "a")])[0] as GitHubPull;
    expect(statusOf(pull)).toBe("Draft");
    expect(statusOf({ ...pull, draft: false })).toBe("Ready");
    expect(statusOf({ ...pull, state: "closed" })).toBe("Closed");
    expect(statusOf({ ...pull, mergedAt: "2026" })).toBe("Merged");
  });

  it("reads the gate from state, or from a ready report", () => {
    expect(gateOf(undefined, "x")).toBeNull();
    expect(gateOf(localJob(), "head-sha")).toEqual({ status: "OK", sha: "head-sha", matchesHead: true, source: "state" });
    expect(gateOf(localJob(), "newer")).toMatchObject({ matchesHead: false });
    expect(gateOf(localJob(), null)).toMatchObject({ matchesHead: null });
    expect(gateOf(localJob({ gate: null }), null)).toEqual({ status: "OK", sha: null, matchesHead: null, source: "report" });
    expect(gateOf(localJob({ gate: null, state: "SKIPPED" }), null)).toBeNull();
  });

  it("joins GitHub pulls with local jobs, only debtshift branches, newest first", () => {
    const pulls = parsePulls([
      rawPull(7, "debtshift/K1"),
      rawPull(8, "debtshift/K2", { title: "" }),
      rawPull(9, "feature/other"),
      rawPull(10, "debtshift/K3", { created_at: "" }),
    ]);
    const result = buildPrRows({
      pulls,
      jobs: [
        localJob({ updatedAt: "2026-12-19T00:00:00Z", rule: "old" }),
        localJob(),
        localJob({ key: "K2", branch: null, prNumber: 8, gate: null, state: "PR_DRAFT" }),
      ],
      branchPrefix: "debtshift/",
      repoUrl: null,
      reason: null,
      now: new Date("2026-12-21T00:00:00Z"),
    });
    expect(result.source).toBe("github");
    expect(result.rows.map((r) => r.number)).toEqual([10, 8, 7]);
    expect(result.rows[2]).toMatchObject({ rule: "javascript:S7773", status: "Draft", gate: { matchesHead: true } });
    expect(result.rows[1]).toMatchObject({ title: null, jobKey: "K2", gate: null });
    expect(result.rows[0]).toMatchObject({ jobKey: "K3", rule: null, openedAt: null });
    expect(result.fetchedAt).toBe("2026-12-21T00:00:00.000Z");
  });

  it("matches a pull to a job by key when branch and number are unknown", () => {
    const result = buildPrRows({
      pulls: parsePulls([rawPull(11, "debtshift/K9")]),
      jobs: [localJob({ key: "K9", branch: null, prNumber: null })],
      branchPrefix: "debtshift/",
      repoUrl: null,
      reason: null,
      now: new Date(),
    });
    expect(result.rows[0]?.rule).toBe("javascript:S7773");
  });

  it("shows no pulls when there is no branch prefix", () => {
    const result = buildPrRows({ pulls: parsePulls([rawPull(1, "x")]), jobs: [], branchPrefix: "", repoUrl: null, reason: null, now: new Date() });
    expect(result.rows).toEqual([]);
  });

  it("falls back to local jobs, one row per pull request number", () => {
    const result = buildPrRows({
      pulls: null,
      jobs: [
        localJob({ prUrl: "https://github.com/o/r/pull/7" }),
        localJob({ updatedAt: "2026-12-01T00:00:00Z" }),
        localJob({ key: "K5", prNumber: 5 }),
        localJob({ key: "K6", prNumber: null }),
      ],
      branchPrefix: "debtshift/",
      repoUrl: "https://github.com/o/r",
      reason: "GitHub answered HTTP 500",
      now: new Date(),
    });
    expect(result).toMatchObject({ source: "local", reason: "GitHub answered HTTP 500" });
    expect(result.rows.map((r) => [r.number, r.url, r.status])).toEqual([
      [7, "https://github.com/o/r/pull/7", null],
      [5, "https://github.com/o/r/pull/5", null],
    ]);
    const noRepo = buildPrRows({ pulls: null, jobs: [localJob()], branchPrefix: "", repoUrl: null, reason: null, now: new Date() });
    expect(noRepo.rows[0]?.url).toBeNull();
  });
});

function memoryFs(files: Record<string, string>): TailFs & { files: Record<string, string> } {
  return {
    files,
    size: (path) => (path in files ? Buffer.byteLength(files[path] ?? "") : undefined),
    read: (path, start, end) => Buffer.from(files[path] ?? "").subarray(start, end),
  };
}

describe("tail", () => {
  it("splits complete lines and keeps the rest", () => {
    expect(splitChunk(Buffer.from("no newline"))).toMatchObject({ lines: [] });
    const { lines, rest } = splitChunk(Buffer.from("a\r\n\nb\npart"));
    expect(lines).toEqual(["a", "b"]);
    expect(rest.toString()).toBe("part");
  });

  it("follows a file: backlog, appends, half lines, cuts and a new file", () => {
    const fs = memoryFs({ one: "x".repeat(20) + "\nold1\nold2\n" });
    let current: string | undefined = undefined;
    const tail = new LogTail(fs, () => current, 15, 1);
    expect(tail.poll()).toEqual({ file: undefined, lines: [], switched: false });

    current = "one";
    expect(tail.poll()).toEqual({ file: "one", lines: ["old2"], switched: false });
    expect(tail.poll().lines).toEqual([]);

    fs.files["one"] += "new1\nhal";
    expect(tail.poll().lines).toEqual(["new1"]);
    fs.files["one"] += "f\n";
    expect(tail.poll().lines).toEqual(["half"]);

    fs.files["one"] = "cut\n";
    expect(tail.poll().lines).toEqual(["cut"]);

    delete fs.files["one"];
    expect(tail.poll().lines).toEqual([]);

    fs.files["two"] = "";
    current = "two";
    expect(tail.poll()).toEqual({ file: "two", lines: [], switched: true });

    fs.files["three"] = "a".repeat(40);
    current = "three";
    expect(tail.poll().lines).toEqual([]);
  });
});

describe("csrf", () => {
  it("issues tokens that verify until they expire", () => {
    let now = 0;
    let n = 0;
    const tokens = new CsrfTokens(() => now, 100, 2, () => `t${++n}`);
    const first = tokens.issue();
    expect(tokens.verify(first)).toBe(true);
    expect(tokens.verify("other")).toBe(false);
    expect(tokens.verify("")).toBe(false);
    expect(tokens.verify(undefined)).toBe(false);
    now = 100;
    expect(tokens.verify(first)).toBe(false);
  });

  it("keeps at most max tokens, dropping the oldest", () => {
    let n = 0;
    const tokens = new CsrfTokens(() => 0, 1000, 2, () => `t${++n}`);
    const a = tokens.issue();
    tokens.issue();
    tokens.issue();
    expect(tokens.verify(a)).toBe(false);
    expect(tokens.verify("t3")).toBe(true);
    expect(new CsrfTokens().issue()).toMatch(/^[\w-]{43}$/);
  });

  it("allows only loopback hosts and our own origins", () => {
    expect(isAllowedHost("127.0.0.1:4173", 4173)).toBe(true);
    expect(isAllowedHost("localhost:4173", 4173)).toBe(true);
    expect(isAllowedHost("evil.example:4173", 4173)).toBe(false);
    expect(isAllowedHost(undefined, 4173)).toBe(false);
    const origins = allowedOrigins(4173, ["http://localhost:5173"]);
    expect(isAllowedOrigin("http://localhost:5173", origins)).toBe(true);
    expect(isAllowedOrigin("http://evil.example", origins)).toBe(false);
    expect(isAllowedOrigin(undefined, origins)).toBe(false);
  });
});
