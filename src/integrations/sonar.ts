import { z } from "zod";
import { ExternalServiceError } from "../errors.js";
import { statusError, type JsonResponse, type RequestJson } from "./http.js";

const PAGE_SIZE = 500;
/** SonarQube refuses to page past this many results. */
const MAX_RESULTS = 10_000;
const METRICS = ["code_smells", "bugs", "vulnerabilities", "sqale_index", "coverage"] as const;

const IssueSchema = z.looseObject({
  key: z.string(),
  rule: z.string(),
  severity: z.string(),
  type: z.string(),
  component: z.string(),
  line: z.number().optional(),
  textRange: z
    .looseObject({ startLine: z.number(), endLine: z.number(), startOffset: z.number(), endOffset: z.number() })
    .optional(),
  message: z.string(),
  effort: z.string().optional(),
  tags: z.array(z.string()).default([]),
  status: z.string(),
  resolution: z.string().optional(),
});
const SearchSchema = z.looseObject({ total: z.number(), issues: z.array(IssueSchema).default([]) });
const AnalysedSchema = z.looseObject({ commit: z.looseObject({ sha: z.string() }).optional() });
const PullRequestsSchema = z.looseObject({ pullRequests: z.array(AnalysedSchema.extend({ key: z.string() })) });
const BranchesSchema = z.looseObject({ branches: z.array(AnalysedSchema.extend({ name: z.string() })) });
const GateSchema = z.looseObject({
  projectStatus: z.looseObject({
    status: z.string(),
    conditions: z
      .array(
        z.looseObject({
          status: z.string(),
          metricKey: z.string(),
          errorThreshold: z.string().optional(),
          actualValue: z.string().optional(),
        }),
      )
      .default([]),
  }),
});
const MeasuresSchema = z.looseObject({
  component: z.looseObject({ measures: z.array(z.looseObject({ metric: z.string(), value: z.string().optional() })) }),
});
const RuleSchema = z.looseObject({
  rule: z.looseObject({
    key: z.string(),
    name: z.string(),
    severity: z.string().optional(),
    type: z.string().optional(),
    htmlDesc: z.string().default(""),
  }),
});

export interface SonarIssue {
  readonly key: string;
  readonly rule: string;
  readonly severity: string;
  readonly type: string;
  readonly component: string;
  /** undefined when the issue belongs to the project and not to a file. */
  readonly filePath: string | undefined;
  readonly line: number | undefined;
  readonly textRange: z.infer<typeof IssueSchema>["textRange"];
  readonly message: string;
  readonly effortMinutes: number;
  readonly tags: readonly string[];
}

export interface GateResult {
  readonly status: "OK" | "ERROR" | "NONE";
  readonly conditions: readonly { metric: string; status: string; threshold?: string; actual?: string }[];
  /** The commit this result belongs to. Without it the pull request was not analysed and the result counts for nothing. */
  readonly analysedSha?: string;
}

export interface PullRequestIssues {
  readonly analysedSha: string;
  readonly issues: readonly SonarIssue[];
}

export type Measures = Readonly<Record<(typeof METRICS)[number], number | undefined>>;
export type Scope = { readonly branch: string } | { readonly pullRequest: number };
/** Where to look for the issue, and the commit that must have been analysed. */
export type FixLocation = Scope & { readonly sha: string };
export type FixVerdict = "fixed" | "still_present" | "unknown";

export interface RuleDetail {
  readonly key: string;
  readonly name: string;
  readonly severity: string | undefined;
  readonly type: string | undefined;
  readonly descriptionHtml: string;
}

export interface SonarClientOptions {
  readonly baseUrl: string;
  readonly organization: string;
  readonly projectKey: string;
  readonly baseBranch: string;
  readonly token: string;
  /** The retrying request function. */
  readonly request: RequestJson;
}

/** SonarQube writes effort as "2min", "1h30min" or "1d2h", where a day has 8 hours. */
export function effortToMinutes(effort: string | undefined): number {
  const match = /^(?:(\d+)d)? ?(?:(\d+)h)? ?(?:(\d+)min)?$/.exec(effort ?? "");
  if (match === null) return 0;
  const [, days = "0", hours = "0", minutes = "0"] = match;
  return Number(days) * 480 + Number(hours) * 60 + Number(minutes);
}

function parse<T>(schema: z.ZodType<T>, body: unknown, what: string): T {
  const result = schema.safeParse(body);
  if (!result.success) throw new ExternalServiceError("sonarqube", `unexpected answer from ${what}`);
  return result.data;
}

const scopeParams = (scope: Scope): Record<string, string> =>
  "branch" in scope ? { branch: scope.branch } : { pullRequest: String(scope.pullRequest) };

/** Reads one SonarQube Cloud project. It has no method that changes anything. */
export class SonarClient {
  private readonly options: SonarClientOptions;
  private readonly rules = new Map<string, Promise<RuleDetail>>();

  constructor(options: SonarClientOptions) {
    this.options = options;
  }

  private request(path: string, params: Record<string, string>): Promise<JsonResponse> {
    const { baseUrl, token, request } = this.options;
    const url = `${baseUrl}/api/${path}?${new URLSearchParams(params).toString()}`;
    return request({ service: "sonarqube", operation: path, url, token });
  }

  private async get<T>(path: string, params: Record<string, string>, schema: z.ZodType<T>): Promise<T> {
    const response = await this.request(path, params);
    if (response.status !== 200) throw statusError("sonarqube", response.status, response.headers, `from ${path}`);
    return parse(schema, response.body, path);
  }

  private toIssue(raw: z.infer<typeof IssueSchema>): SonarIssue {
    const prefix = `${this.options.projectKey}:`;
    return {
      key: raw.key,
      rule: raw.rule,
      severity: raw.severity,
      type: raw.type,
      component: raw.component,
      filePath: raw.component.startsWith(prefix) ? raw.component.slice(prefix.length) : undefined,
      line: raw.line,
      textRange: raw.textRange,
      message: raw.message,
      effortMinutes: effortToMinutes(raw.effort),
      tags: raw.tags,
    };
  }

  private searchPage(params: Record<string, string>): Promise<z.infer<typeof SearchSchema>> {
    const { organization, projectKey } = this.options;
    return this.get("issues/search", { componentKeys: projectKey, organization, ...params }, SearchSchema);
  }

  private async searchAll(params: Record<string, string>): Promise<SonarIssue[]> {
    const found = new Map<string, SonarIssue>();
    for (let page = 1; ; page++) {
      const { total, issues } = await this.searchPage({ ...params, ps: String(PAGE_SIZE), p: String(page) });
      if (total > MAX_RESULTS) {
        throw new ExternalServiceError("sonarqube", `${total} issues match, more than can be read; narrow the types`);
      }
      for (const issue of issues) found.set(issue.key, this.toIssue(issue));
      if (issues.length > 0 && page * PAGE_SIZE < total) continue;
      // A short list must never look like a complete one.
      if (found.size < total) {
        throw new ExternalServiceError("sonarqube", `only ${found.size} of ${total} issues could be read`);
      }
      return [...found.values()];
    }
  }

  /** Open issues of the base branch, all pages. */
  searchIssues(options: { readonly types?: readonly string[] } = {}): Promise<SonarIssue[]> {
    const types = options.types === undefined ? {} : { types: options.types.join(",") };
    return this.searchAll({ branch: this.options.baseBranch, resolved: "false", ...types });
  }

  /** One open issue of the base branch by its key, or undefined when it is not there (already resolved, wrong key). */
  async findIssueByKey(key: string): Promise<SonarIssue | undefined> {
    const { issues } = await this.searchPage({ branch: this.options.baseBranch, resolved: "false", issues: key });
    const [raw] = issues;
    return raw === undefined ? undefined : this.toIssue(raw);
  }

  /** The commit SonarQube last analysed there, or undefined when it never did. */
  async analysedSha(scope: Scope): Promise<string | undefined> {
    const params = { project: this.options.projectKey };
    if ("branch" in scope) {
      const { branches } = await this.get("project_branches/list", params, BranchesSchema);
      return branches.find((b) => b.name === scope.branch)?.commit?.sha;
    }
    const { pullRequests } = await this.get("project_pull_requests/list", params, PullRequestsSchema);
    return pullRequests.find((p) => p.key === String(scope.pullRequest))?.commit?.sha;
  }

  /**
   * Reads something together with the commit it belongs to. Returns undefined when there is no analysis, or when a new
   * one finished in between, because the two could then belong to different commits.
   */
  private async readAnalysed<T>(scope: Scope, read: () => Promise<T>): Promise<{ sha: string; value: T } | undefined> {
    const sha = await this.analysedSha(scope);
    if (sha === undefined) return undefined;
    const value = await read();
    return (await this.analysedSha(scope)) === sha ? { sha, value } : undefined;
  }

  /**
   * New issues of a pull request. undefined means not analysed. SonarQube itself answers "0 issues" in that case,
   * which must never be read as a clean result.
   */
  async issuesForPullRequest(pullRequest: number): Promise<PullRequestIssues | undefined> {
    const read = () => this.searchAll({ pullRequest: String(pullRequest), resolved: "false" });
    const result = await this.readAnalysed({ pullRequest }, read);
    return result === undefined ? undefined : { analysedSha: result.sha, issues: result.value };
  }

  async qualityGateForPullRequest(pullRequest: number): Promise<GateResult> {
    const params = { projectKey: this.options.projectKey, pullRequest: String(pullRequest) };
    const result = await this.readAnalysed({ pullRequest }, () =>
      this.get("qualitygates/project_status", params, GateSchema),
    );
    if (result === undefined) return { status: "NONE", conditions: [] };
    const { status, conditions } = result.value.projectStatus;
    return {
      // Anything we do not know counts as a failure, never as a pass.
      status: status === "OK" || status === "NONE" ? status : "ERROR",
      conditions: conditions.map((c) => ({
        metric: c.metricKey,
        status: c.status,
        ...(c.errorThreshold === undefined ? {} : { threshold: c.errorThreshold }),
        ...(c.actualValue === undefined ? {} : { actual: c.actualValue }),
      })),
      analysedSha: result.sha,
    };
  }

  /** A metric that SonarQube does not report is undefined, not 0. Coverage is missing under Automatic Analysis. */
  async measures(scope: Scope): Promise<Measures> {
    const params = { component: this.options.projectKey, metricKeys: METRICS.join(","), ...scopeParams(scope) };
    const { component } = await this.get("measures/component", params, MeasuresSchema);
    const read = (metric: string) => {
      const value = component.measures.find((m) => m.metric === metric)?.value;
      return value === undefined ? undefined : Number(value);
    };
    return Object.fromEntries(METRICS.map((metric) => [metric, read(metric)])) as Measures;
  }

  /** Kept in memory for the run. A failed read is not kept. */
  ruleDetail(key: string): Promise<RuleDetail> {
    const known = this.rules.get(key);
    if (known !== undefined) return known;
    const loading = this.get("rules/show", { key, organization: this.options.organization }, RuleSchema).then(
      ({ rule }) => ({
        key: rule.key,
        name: rule.name,
        severity: rule.severity,
        type: rule.type,
        descriptionHtml: rule.htmlDesc,
      }),
    );
    this.rules.set(key, loading);
    loading.catch(() => this.rules.delete(key));
    return loading;
  }

  /**
   * Says "fixed" only when SonarQube closed the issue on a branch whose analysis is of the expected commit.
   *
   * On a pull request the best answer is "unknown": SonarQube Cloud lists only new issues there and cannot say which
   * old ones are gone (docs/VERIFIED.md). It is "still_present" when the same problem is reported as new in that file.
   */
  async isIssueFixed(issue: SonarIssue, where: FixLocation): Promise<FixVerdict> {
    if ("pullRequest" in where) {
      const result = await this.issuesForPullRequest(where.pullRequest);
      if (result?.analysedSha !== where.sha) return "unknown";
      const again = result.issues.some(
        (i) => i.rule === issue.rule && i.component === issue.component && i.message === issue.message,
      );
      return again ? "still_present" : "unknown";
    }
    const read = () => this.searchPage({ branch: where.branch, issues: issue.key });
    const result = await this.readAnalysed(where, read);
    if (result?.sha !== where.sha) return "unknown";
    const found = result.value.issues.find((i) => i.key === issue.key);
    if (found === undefined) return "unknown";
    if (found.resolution === "FIXED") return "fixed";
    // REMOVED means the rule or the file went away, which proves nothing about the fix.
    return found.resolution === "REMOVED" ? "unknown" : "still_present";
  }
}
