import { Octokit } from "@octokit/rest";
import type { Target } from "../config/schema.js";
import { DebtShiftError, ExternalServiceError, GuardBlockedError } from "../errors.js";
import { statusError } from "./http.js";
import { withRetry, type RetryDeps } from "./retry.js";

const TIMEOUT_MS = 30_000;
const READY = `mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { clientMutationId } }`;
const DRAFT = `mutation($id: ID!) { convertPullRequestToDraft(input: { pullRequestId: $id }) { clientMutationId } }`;

export interface PullRequest {
  readonly number: number;
  readonly url: string;
  readonly nodeId: string;
  readonly headRef: string;
  readonly headSha: string;
  readonly state: "open" | "closed";
  readonly merged: boolean;
  readonly draft: boolean;
}

export interface CheckRun {
  readonly name: string;
  readonly app: string | undefined;
  readonly status: string;
  readonly conclusion: string | null;
  readonly url: string | null;
}

export interface GitHubClientOptions {
  readonly target: Pick<Target, "owner" | "repo" | "baseBranch">;
  readonly branchPrefix: string;
  readonly token: string;
  /** When true, every method that would change something on GitHub refuses to run. */
  readonly dryRun: boolean;
  readonly retry: RetryDeps;
}

interface RawPullRequest {
  number: number;
  html_url: string;
  node_id: string;
  state: string;
  draft?: boolean | undefined;
  merged_at: string | null;
  head: { ref: string; sha: string };
}

const toPullRequest = (raw: RawPullRequest): PullRequest => ({
  number: raw.number,
  url: raw.html_url,
  nodeId: raw.node_id,
  headRef: raw.head.ref,
  headSha: raw.head.sha,
  state: raw.state === "open" ? "open" : "closed",
  merged: raw.merged_at !== null,
  draft: raw.draft ?? false,
});

interface OctokitFailure {
  status?: unknown;
  message?: unknown;
  response?: { headers?: Record<string, unknown> };
}

/** Octokit throws untyped errors. One without a response is a lost connection or a timeout. */
function toServiceError(error: unknown): DebtShiftError {
  if (error instanceof DebtShiftError) return error;
  const { status, message, response } = error as OctokitFailure;
  const detail = typeof message === "string" ? message.slice(0, 300) : "";
  if (typeof status === "number" && response !== undefined) {
    const pairs = Object.entries(response.headers ?? {}).map(([k, v]): [string, string] => [k, String(v)]);
    return statusError("github", status, new Headers(pairs), detail);
  }
  if (response !== undefined) return new ExternalServiceError("github", detail, { cause: error }); // GraphQL errors.
  return new ExternalServiceError("github", "could not be reached", { cause: error, retryable: true });
}

const silent = () => undefined;

/**
 * Works on one repo, fixed at construction, so a pull request cannot end up in a fork's parent.
 * There is no way to merge, on purpose.
 */
export class GitHubClient {
  private readonly options: GitHubClientOptions;
  private readonly octokit: Octokit;
  private readonly repo: { owner: string; repo: string };

  constructor(options: GitHubClientOptions) {
    this.options = options;
    this.repo = { owner: options.target.owner, repo: options.target.repo };
    this.octokit = new Octokit({
      auth: options.token,
      userAgent: "debtshift",
      log: { debug: silent, info: silent, warn: silent, error: silent },
      request: {
        // A redirect would mean that the repo moved, so the request could reach another one.
        fetch: (url: string, init: RequestInit) =>
          fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) }),
      },
    });
  }

  /** Every call below is safe to repeat: it only reads, or it ends in the same state. */
  private call<T>(operation: string, body: () => Promise<T>): Promise<T> {
    return withRetry("github", operation, this.options.retry, async () => {
      try {
        return await body();
      } catch (error) {
        throw toServiceError(error);
      }
    });
  }

  private assertMayWrite(what: string): void {
    if (this.options.dryRun) throw new GuardBlockedError("dry_run", `${what} was not sent`);
  }

  private assertCrewBranch(branch: string): void {
    const { branchPrefix, target } = this.options;
    if (!branch.startsWith(branchPrefix) || branch === branchPrefix || branch === target.baseBranch) {
      throw new GuardBlockedError("crew_branch_only", `${branch} is not a ${branchPrefix} branch`);
    }
  }

  private async listForBranch(branch: string): Promise<PullRequest[]> {
    const head = `${this.repo.owner}:${branch}`;
    const base = this.options.target.baseBranch;
    const { data } = await this.octokit.rest.pulls.list({ ...this.repo, head, base, state: "all", per_page: 100 });
    return data.map(toPullRequest).filter((pull) => pull.headRef === branch);
  }

  findOpenPullRequestForBranch(branch: string): Promise<PullRequest | undefined> {
    return this.call("find_pull_request", async () =>
      (await this.listForBranch(branch)).find((pull) => pull.state === "open"),
    );
  }

  /**
   * Returns the open pull request of the branch, or creates a draft. Every attempt looks first, so a lost answer or a
   * restart cannot create a second one. A pull request that a person closed is never opened again.
   */
  createDraftPullRequest(input: { branch: string; title: string; body: string }): Promise<PullRequest> {
    this.assertCrewBranch(input.branch);
    const { branch: head, title, body } = input;
    const base = this.options.target.baseBranch;
    return this.call("create_draft_pull_request", async () => {
      const existing = await this.listForBranch(head);
      const open = existing.find((pull) => pull.state === "open");
      if (open !== undefined) return open;
      const [closed] = existing;
      if (closed !== undefined) {
        throw new GuardBlockedError(
          "pull_request_closed",
          `#${closed.number} for ${head} was already closed or merged`,
        );
      }
      this.assertMayWrite("the pull request");
      const { data } = await this.octokit.rest.pulls.create({ ...this.repo, head, base, title, body, draft: true });
      return toPullRequest(data);
    });
  }

  getPullRequest(number: number): Promise<PullRequest> {
    return this.call("get_pull_request", async () => {
      const { data } = await this.octokit.rest.pulls.get({ ...this.repo, pull_number: number });
      return toPullRequest(data);
    });
  }

  async isMerged(number: number): Promise<boolean> {
    return (await this.getPullRequest(number)).merged;
  }

  private async setDraft(number: number, draft: boolean): Promise<void> {
    const pull = await this.getPullRequest(number);
    this.assertCrewBranch(pull.headRef);
    if (pull.draft === draft) return;
    this.assertMayWrite(draft ? "convert to draft" : "ready for review");
    await this.call(draft ? "convert_to_draft" : "mark_ready_for_review", () =>
      this.octokit.graphql(draft ? DRAFT : READY, { id: pull.nodeId }),
    );
  }

  markReadyForReview(number: number): Promise<void> {
    return this.setDraft(number, false);
  }

  convertToDraft(number: number): Promise<void> {
    return this.setDraft(number, true);
  }

  async addLabels(number: number, labels: string[]): Promise<void> {
    this.assertMayWrite("the labels");
    await this.call("add_labels", () =>
      this.octokit.rest.issues.addLabels({ ...this.repo, issue_number: number, labels }),
    );
  }

  /** Does nothing when the label is not there. */
  async removeLabel(number: number, name: string): Promise<void> {
    this.assertMayWrite("the label removal");
    await this.call("remove_label", async () => {
      const target = { ...this.repo, issue_number: number };
      const { data } = await this.octokit.rest.issues.listLabelsOnIssue({ ...target, per_page: 100 });
      if (data.some((label) => label.name === name)) await this.octokit.rest.issues.removeLabel({ ...target, name });
    });
  }

  /** The text of one file at a ref, or undefined when it does not exist there. Used only to read, never to write. */
  async getFileContent(path: string, ref: string): Promise<string | undefined> {
    return this.call("get_file_content", async () => {
      try {
        const { data } = await this.octokit.rest.repos.getContent({ ...this.repo, path, ref });
        if (Array.isArray(data) || data.type !== "file" || data.content === undefined) return undefined;
        return Buffer.from(data.content, "base64").toString("utf8");
      } catch (error) {
        if ((error as OctokitFailure).status === 404) return undefined;
        throw error;
      }
    });
  }

  listCheckRunsForSha(sha: string): Promise<CheckRun[]> {
    return this.call("list_check_runs", async () => {
      const runs = await this.octokit.paginate(this.octokit.rest.checks.listForRef, {
        ...this.repo,
        ref: sha,
        per_page: 100,
      });
      return runs.map((run) => ({
        name: run.name,
        app: run.app?.slug,
        status: run.status,
        conclusion: run.conclusion,
        url: run.html_url,
      }));
    });
  }
}
