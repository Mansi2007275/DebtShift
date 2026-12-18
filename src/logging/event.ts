import { z } from "zod";

export const LogEventSchema = z
  .strictObject({
    ts: z.iso.datetime({ offset: true }),
    level: z.enum(["INFO", "WARN", "ERROR"]),
    agent: z.enum(["run", "orch", "scout", "fixer", "baby", "reporter", "doctor"]),
    /** For example STEP, QUEUE, GATE, RESUME, PAUSE, UNPAUSE, HEARTBEAT. */
    event: z.string().regex(/^[A-Z][A-Z_]*$/),
    runId: z.string().min(1),
    targetId: z.string().optional(),
    jobKey: z.string().optional(),
    step: z.string().optional(),
    stepIndex: z.number().int().positive().optional(),
    stepTotal: z.number().int().positive().optional(),
    data: z.record(z.string(), z.json()).optional(),
    reason: z.string().optional(),
  })
  .refine((e) => e.event !== "PAUSE" || e.reason !== undefined, {
    path: ["reason"],
    message: "is required for PAUSE",
  });

export type LogEvent = z.infer<typeof LogEventSchema>;
