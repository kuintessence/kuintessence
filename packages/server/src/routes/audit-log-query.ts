import { auditActionCodes } from "@kuintessence/shared";
import { z } from "zod";

export const AuditLogQuerySchema = z
  .object({
    search: z.string().trim().max(200).default(""),
    searchActions: z
      .string()
      .max(2_000)
      .transform((value) => value.split(","))
      .refine((codes) => codes.every((code) => auditActionCodes.includes(code)))
      .optional(),
    sameAction: z.string().min(1).max(100).optional(),
    sameTarget: z.string().min(1).max(255).optional(),
    action: z.string().trim().max(200).default(""),
    actor: z.string().trim().max(255).default(""),
    target: z.string().trim().max(500).default(""),
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
    toExclusive: z.string().datetime({ offset: true }).optional(),
    limit: z.coerce.number().int().min(1).max(1000).default(100),
    offset: z.coerce.number().int().min(0).max(2_000_000_000).default(0),
  })
  .refine((q) => !q.searchActions || q.search.length > 0)
  .refine((q) => !q.to || !q.toExclusive)
  .refine((q) => !q.from || !q.toExclusive || Date.parse(q.from) < Date.parse(q.toExclusive))
  .refine(
    (q) => !q.from || !q.to || Date.parse(q.from) <= Date.parse(q.to),
    "起始时间不能晚于结束时间",
  );

export function auditSearchPattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, "\\$&")}%`;
}
