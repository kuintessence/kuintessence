import { z } from "zod";

export const AgentUpdateStateSchema = z.enum([
  "requested",
  "waiting",
  "applying",
  "restarting",
  "succeeded",
  "failed",
  "disabled",
]);
export const AgentUpdateRequestSchema = z.strictObject({
  requestId: z.uuid(),
  kind: z.enum(["notice", "update"]),
  release: z.string().regex(/^[a-f0-9]{64}$/),
  message: z.string().trim().max(500).default(""),
});
export const AgentUpdateReportSchema = z.strictObject({
  source: z.enum(["startup", "remote"]).optional(),
  requestId: z.uuid(),
  release: z.string().regex(/^[a-f0-9]{64}$/),
  state: AgentUpdateStateSchema,
});
export type AgentUpdateReport = z.infer<typeof AgentUpdateReportSchema>;
export type AgentUpdateRequest = z.infer<typeof AgentUpdateRequestSchema>;
export const AgentUpdateListSchema = z.object({
  supported: z.boolean(),
  requests: z.array(
    AgentUpdateRequestSchema.extend({
      state: AgentUpdateStateSchema,
      createdAt: z.string(),
    }),
  ),
});

export const SiteBlockersSchema = z.object({
  boundHost: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/)
    .nullable(),
  counts: z.record(
    z.enum([
      "active_remote_jobs",
      "job_cleanup_intents",
      "inbound_dispatch_pending",
      "outbound_job_status",
      "outbound_software_operation_result",
      "software_executions",
      "queued_operations",
      "local_jobs",
      "local_workflow_runs",
    ]),
    z.number().int().nonnegative(),
  ),
  records: z
    .array(
      z.object({
        ledger: z.string().regex(/^[a-z_]{1,64}$/),
        id: z
          .string()
          .regex(/^[a-fA-F0-9-]{1,64}$/)
          .nullable(),
        slurm: z
          .string()
          .regex(/^\d+(?:_\d+)?$/)
          .nullable(),
        schedulerState: z
          .string()
          .regex(/^[A-Z_+]{1,64}$/)
          .nullable(),
      }),
    )
    .max(45),
});
export type SiteBlockers = z.infer<typeof SiteBlockersSchema>;
