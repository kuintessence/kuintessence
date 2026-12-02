import { agentMaintenanceEvidence as evidence, jobs, type PgDb } from "@kuintessence/db";
import { AppError, ErrorCode, SiteBlockersSchema } from "@kuintessence/shared";
import { and, eq, inArray } from "drizzle-orm";
import type { AgentDispatcher } from "../grpc/dispatcher";
import type { ShellExecRegistry } from "./shell-exec-registry";
import worker from "./site-blockers.py" with { type: "text" };

export async function maintenanceEvidence(
  db: PgDb,
  dispatcher: AgentDispatcher,
  replies: ShellExecRegistry,
  id: string,
  org: string,
  refresh: boolean,
) {
  const connected = !!dispatcher.interactionChannel(id)?.verifiedCertFingerprint;
  if (refresh) {
    if (!connected)
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        "Authenticated Agent connection required",
        409,
      );
    const request = crypto.randomUUID(),
      reply = replies.await(request, 17000, id);
    if (
      !dispatcher.pushShellExec(id, request, `python3 -I - <<'KQ_SITE'\n${worker}\nKQ_SITE`, 15)
    ) {
      replies.discard(request);
      throw new AppError(ErrorCode.VALIDATION_ERROR, "Agent unavailable", 409);
    }
    const result = await reply;
    if (result.error || result.exitCode !== 0 || Buffer.byteLength(result.stdout) > 32768)
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        "Maintenance evidence unavailable on this site",
        409,
      );
    const report = SiteBlockersSchema.parse(JSON.parse(result.stdout));
    const values = { agentId: id, orgId: org, report, observedAt: new Date() };
    await db
      .insert(evidence)
      .values(values)
      .onConflictDoUpdate({ target: evidence.agentId, set: values });
  }
  const [saved] = await db
    .select()
    .from(evidence)
    .where(and(eq(evidence.agentId, id), eq(evidence.orgId, org)));
  const ids =
    saved?.report.records.flatMap((r) =>
      r.id && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(r.id) ? [r.id] : [],
    ) ?? [];
  const platform = ids.length
    ? await db
        .select({ id: jobs.id, status: jobs.status })
        .from(jobs)
        .where(and(eq(jobs.agentId, id), eq(jobs.providerOrgId, org), inArray(jobs.id, ids)))
    : [];
  return {
    connected,
    observedAt: saved?.observedAt ?? null,
    report: saved?.report ?? null,
    platform,
  };
}
