import { z } from "zod";

const SECRET_NAMES = ["SONAR_TOKEN", "GITHUB_TOKEN", "DISCORD_WEBHOOK_URL"];

/** A folder inside the target repo. Absolute paths and ".." are refused, so nothing can leave the worktree. */
export const RepoPathSchema = z
  .string()
  .min(1)
  .refine((p) => !/^([a-zA-Z]:|[\\/])/.test(p) && !p.split(/[\\/]/).includes(".."), {
    message: "must be a relative path inside the repo",
  });

export const CommandSchema = z.strictObject({
  cwd: RepoPathSchema.default("."),
  /** "node" and "npm" are resolved in code to the running Node and its npm, so no shell or .cmd file is involved. */
  command: z.enum(["node", "npm", "pnpm"]),
  args: z.array(z.string()).min(1),
  env: z
    .record(z.string(), z.string())
    .default({})
    .refine((env) => !Object.keys(env).some((k) => SECRET_NAMES.includes(k.toUpperCase())), {
      message: "must not contain a crew secret",
    }),
  timeoutSeconds: z.number().int().min(10).max(1800).default(300),
});

export const TestCommandSchema = CommandSchema.extend({
  /** "jest-json" reads reportFile, so known failures can be told apart from new ones. */
  result: z.enum(["exit-code", "jest-json"]).default("exit-code"),
  reportFile: RepoPathSchema.optional(),
  /** Full names of tests that already fail on the base branch. */
  knownFailures: z.array(z.string().min(1)).default([]),
})
  .refine((t) => (t.result === "jest-json") === (t.reportFile !== undefined), {
    path: ["reportFile"],
    message: "is required for jest-json and not allowed otherwise",
  })
  .refine((t) => t.result === "jest-json" || t.knownFailures.length === 0, {
    path: ["knownFailures"],
    message: "needs result jest-json",
  });

export const DependencyRootSchema = z.strictObject({
  cwd: RepoPathSchema.default("."),
  manager: z.enum(["npm", "pnpm"]).default("npm"),
});

export const TargetSchema = z
  .strictObject({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "use lower case letters, digits and hyphens"),
    owner: z.string().regex(/^[A-Za-z0-9-]+$/),
    repo: z.string().regex(/^[A-Za-z0-9._-]+$/),
    baseBranch: z.string().min(1),
    enabled: z.boolean(),
    disabledReason: z.string().min(1).optional(),
    sonarProjectKey: z.string().min(1).nullable(),
    install: z.array(CommandSchema).default([]),
    testCommand: TestCommandSchema.nullable(),
    /** Where Scout runs the outdated and audit checks. */
    dependencyRoots: z.array(DependencyRootSchema).default([]),
  })
  .refine((t) => t.enabled || t.disabledReason !== undefined, {
    path: ["disabledReason"],
    message: "is required when the target is disabled",
  })
  .refine((t) => !t.enabled || t.sonarProjectKey !== null, {
    path: ["sonarProjectKey"],
    message: "is required when the target is enabled",
  })
  .refine((t) => !t.enabled || t.testCommand !== null, {
    path: ["testCommand"],
    message: "is required when the target is enabled",
  });

export const NightSchema = z
  .strictObject({
    timeBoxHours: z.number().positive().max(12).default(7),
    gapMinutes: z.number().min(0).max(60).default(10),
    stopNewJobsBeforeEndMinutes: z.number().int().min(0).default(15),
    refillEveryMinutes: z.number().int().min(5).default(20),
  })
  .refine((n) => n.stopNewJobsBeforeEndMinutes < n.timeBoxHours * 60, {
    path: ["stopNewJobsBeforeEndMinutes"],
    message: "must be shorter than the time box",
  });

export const LimitsSchema = z.strictObject({
  maxFilesChanged: z.number().int().min(1).max(10).default(3),
  maxChangedLines: z.number().int().min(1).max(300).default(60),
  maxRetries: z.number().int().min(0).max(5).default(2),
  tirionTimeoutMinutes: z.number().int().min(1).max(30).default(12),
  riskThreshold: z.number().int().min(0).max(100).default(40),
  gateWaitMinutes: z.number().int().min(1).max(60).default(20),
});

export const BudgetSchema = z.strictObject({
  /** List-price estimate reported by the Claude CLI. The plan itself is a subscription. */
  maxModelUsd: z.number().positive().default(5),
  maxTirionMinutesTotal: z.number().int().positive().default(240),
});

export const ModelsSchema = z.strictObject({
  agentModel: z
    .string()
    .regex(/^claude-haiku-/, "must be a Haiku model")
    .default("claude-haiku-5-5"),
  agentTimeoutSeconds: z.number().int().min(10).max(600).default(120),
  /** Tirion's saved sign-in profile. Named here so a change in the Tirion app cannot switch the crew's account. */
  tirionProfile: z.string().min(1).default("claude-plan"),
  tirionModel: z
    .string()
    .regex(/^claude-sonnet-/, "must be a Sonnet model")
    .default("claude-sonnet-5-5"),
});

export const ConfigFileSchema = z
  .strictObject({
    sonar: z.strictObject({
      organization: z.string().min(1),
      baseUrl: z.url({ protocol: /^https$/ }).default("https://sonarcloud.io"),
    }),
    targets: z.array(TargetSchema).min(1),
    /** Patch and minor only; majors always go to NEEDS_HUMAN. That rule is code, not config. */
    dependencyJobs: z.strictObject({ enabled: z.boolean().default(true) }).prefault({}),
    night: NightSchema.prefault({}),
    limits: LimitsSchema.prefault({}),
    budget: BudgetSchema.prefault({}),
    models: ModelsSchema.prefault({}),
    heartbeatMinutes: z.number().int().min(1).max(60).default(5),
    branchPrefix: z
      .string()
      .regex(/^[a-z0-9-]+\/$/, "must look like debtshift/")
      .default("debtshift/"),
    dashboardOrigin: z.url().default("http://localhost:5173"),
  })
  .superRefine((config, ctx) => {
    const ids = new Set<string>();
    const repos = new Set<string>();
    config.targets.forEach((target, index) => {
      const repo = `${target.owner}/${target.repo}`.toLowerCase();
      if (ids.has(target.id))
        ctx.addIssue({ code: "custom", path: ["targets", index, "id"], message: "is used twice" });
      if (repos.has(repo))
        ctx.addIssue({ code: "custom", path: ["targets", index, "repo"], message: "is listed twice" });
      ids.add(target.id);
      repos.add(repo);
    });
    if (!config.targets.some((target) => target.enabled)) {
      ctx.addIssue({ code: "custom", path: ["targets"], message: "needs at least one enabled target" });
    }
  });

const emptyAsMissing = (value: unknown) => (typeof value === "string" && value.trim() === "" ? undefined : value);

/** Not strict: .env may hold unrelated variables, and zod drops them. */
export const EnvSchema = z.object({
  SONAR_TOKEN: z.preprocess(emptyAsMissing, z.string("is missing").min(20, "is too short")),
  GITHUB_TOKEN: z.preprocess(emptyAsMissing, z.string("is missing").min(20, "is too short")),
  DISCORD_WEBHOOK_URL: z.preprocess(
    emptyAsMissing,
    z
      .string()
      .regex(/^https:\/\/(discord|discordapp)\.com\/api\/webhooks\//, "is not a Discord webhook URL")
      .optional(),
  ),
  DEBTSHIFT_DRY_RUN: z
    .preprocess(emptyAsMissing, z.enum(["true", "false"]).default("false"))
    .transform((value) => value === "true"),
});

export type Command = z.infer<typeof CommandSchema>;
export type TestCommand = z.infer<typeof TestCommandSchema>;
export type Target = z.infer<typeof TargetSchema>;
export type ConfigFile = z.infer<typeof ConfigFileSchema>;
export type Env = z.infer<typeof EnvSchema>;
