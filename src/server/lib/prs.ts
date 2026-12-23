import type { PrGate, PrRow, PrStatus, PrsResponse } from "./api-types.js";

/** One pull request as the GitHub REST API lists it, reduced to what the table shows. */
export interface GitHubPull {
  number: number;
  url: string;
  title: string;
  state: "open" | "closed";
  draft: boolean;
  mergedAt: string | null;
  createdAt: string;
  headRef: string;
  headSha: string;
}

/** What the run files know about a job that has, or may have, a pull request. */
export interface LocalJob {
  key: string;
  rule: string | null;
  branch: string | null;
  prNumber: number | null;
  prUrl: string | null;
  gate: { status: string; sha: string } | null;
  state: string | null;
  openedAt: string | null;
  updatedAt: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parsePull(raw: unknown): GitHubPull | undefined {
  if (!isRecord(raw)) return undefined;
  const head = raw["head"];
  if (!isRecord(head)) return undefined;
  const { number, html_url: url, title, state, draft, merged_at: mergedAt, created_at: createdAt } = raw;
  const { ref, sha } = head;
  if (typeof number !== "number" || typeof url !== "string" || typeof ref !== "string" || typeof sha !== "string") {
    return undefined;
  }
  return {
    number,
    url,
    title: typeof title === "string" ? title : "",
    state: state === "open" ? "open" : "closed",
    draft: draft === true,
    mergedAt: typeof mergedAt === "string" ? mergedAt : null,
    createdAt: typeof createdAt === "string" ? createdAt : "",
    headRef: ref,
    headSha: sha,
  };
}

/** GET /repos/{owner}/{repo}/pulls answers an array. Anything else gives no pulls. */
export function parsePulls(body: unknown): GitHubPull[] {
  if (!Array.isArray(body)) return [];
  return body.map(parsePull).filter((pull): pull is GitHubPull => pull !== undefined);
}

export function statusOf(pull: GitHubPull): PrStatus {
  if (pull.mergedAt !== null) return "Merged";
  if (pull.state === "closed") return "Closed";
  return pull.draft ? "Draft" : "Ready";
}

/** The job's gate from state/, else READY_FOR_HUMAN from a summary, which the crew only sets after the gate passed. */
export function gateOf(job: LocalJob | undefined, headSha: string | null): PrGate | null {
  if (job === undefined) return null;
  if (job.gate !== null) {
    return {
      status: job.gate.status,
      sha: job.gate.sha,
      matchesHead: headSha === null ? null : job.gate.sha === headSha,
      source: "state",
    };
  }
  if (job.state === "READY_FOR_HUMAN") return { status: "OK", sha: null, matchesHead: null, source: "report" };
  return null;
}

/** The newest record of each job key wins, since a job can appear in several runs. */
function newestFirst(jobs: readonly LocalJob[]): LocalJob[] {
  return [...jobs].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

function findJob(jobs: readonly LocalJob[], pull: GitHubPull, branchPrefix: string): LocalJob | undefined {
  const key = pull.headRef.slice(branchPrefix.length);
  return (
    jobs.find((job) => job.branch === pull.headRef) ??
    jobs.find((job) => job.prNumber === pull.number) ??
    jobs.find((job) => job.key === key)
  );
}

function rowsFromGitHub(pulls: readonly GitHubPull[], jobs: readonly LocalJob[], branchPrefix: string): PrRow[] {
  return pulls
    .filter((pull) => branchPrefix !== "" && pull.headRef.startsWith(branchPrefix))
    .map((pull) => {
      const job = findJob(jobs, pull, branchPrefix);
      return {
        number: pull.number,
        url: pull.url,
        title: pull.title === "" ? null : pull.title,
        rule: job?.rule ?? null,
        jobKey: job?.key ?? pull.headRef.slice(branchPrefix.length),
        gate: gateOf(job, pull.headSha),
        status: statusOf(pull),
        openedAt: pull.createdAt === "" ? null : pull.createdAt,
      };
    });
}

function rowsFromJobs(jobs: readonly LocalJob[], repoUrl: string | null): PrRow[] {
  const seen = new Set<number>();
  const rows: PrRow[] = [];
  for (const job of jobs) {
    if (job.prNumber === null || seen.has(job.prNumber)) continue;
    seen.add(job.prNumber);
    rows.push({
      number: job.prNumber,
      url: job.prUrl ?? (repoUrl === null ? null : `${repoUrl}/pull/${job.prNumber}`),
      title: null,
      rule: job.rule,
      jobKey: job.key,
      gate: gateOf(job, null),
      status: null,
      openedAt: job.openedAt,
    });
  }
  return rows;
}

export interface BuildPrRowsInput {
  /** null when GitHub was not asked or did not answer. */
  readonly pulls: readonly GitHubPull[] | null;
  readonly jobs: readonly LocalJob[];
  readonly branchPrefix: string;
  readonly repoUrl: string | null;
  readonly reason: string | null;
  readonly now: Date;
}

/** DebtShift's pull requests, newest number first. Only branches with the crew's prefix count. */
export function buildPrRows(input: BuildPrRowsInput): PrsResponse {
  const jobs = newestFirst(input.jobs);
  const rows =
    input.pulls === null ? rowsFromJobs(jobs, input.repoUrl) : rowsFromGitHub(input.pulls, jobs, input.branchPrefix);
  return {
    source: input.pulls === null ? "local" : "github",
    reason: input.reason,
    rows: rows.sort((a, b) => b.number - a.number),
    fetchedAt: input.now.toISOString(),
  };
}
