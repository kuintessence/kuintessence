import { createHash } from "node:crypto";
import {
  agents,
  auditLog,
  computeCenters,
  computeClusterAgents,
  computeClusters,
  jobs,
  type NativeProfile,
  type PgDb,
  queueNativeProfiles,
  schedulerQueues,
} from "@kuintessence/db";
import {
  AppError,
  ErrorCode,
  hpcSchedulers,
  moduleLoadOrder,
  siteReleaseDigestSchema,
  spackModulePackages,
} from "@kuintessence/shared";
import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import {
  assertModuleBindings,
  changedModuleBinding,
  indexModuleBindings,
  moduleInit,
  providerModules,
} from "./module-inventory";
import { type NativeBuild, sitePath } from "./native-spack-builds";
import { currentNativePlan, trialPlan, trialSamples } from "./native-trial";

type Job = Pick<
  typeof jobs.$inferSelect,
  | "id"
  | "agentId"
  | "queueId"
  | "schedulerJobId"
  | "providerOrgId"
  | "status"
  | "exitCode"
  | "collectedOutputs"
  | "nativeProfile"
  | "workingDir"
>;
const receipt = z.object({
  jobId: z.string(),
  revision: siteReleaseDigestSchema,
  dag: z
    .string()
    .regex(/^[a-z2-7]{32}$/)
    .optional(),
  prefix: sitePath,
  packages: siteReleaseDigestSchema,
  upstreams: siteReleaseDigestSchema,
});
function frozenConfig(p: NativeProfile) {
  return {
    packages: JSON.stringify(spackModulePackages(p.modules)),
    upstreams: JSON.stringify({
      upstreams: p.upstream ? { site: { install_tree: p.upstream } } : {},
    }),
  };
}
function configHash(json: string) {
  return createHash("sha256").update(`${json}\n`).digest("hex");
}
export function verifiedNativeReceipt(job: Job, orgId: string, agentId: string) {
  const p = job.nativeProfile;
  if (
    !p ||
    p.orgId !== orgId ||
    p.agentId !== agentId ||
    job.providerOrgId !== orgId ||
    job.agentId !== agentId ||
    job.queueId !== p.queueId ||
    job.status !== "completed" ||
    job.exitCode !== 0 ||
    !job.schedulerJobId ||
    !sitePath.safeParse(job.workingDir).success
  )
    return null;
  let raw: unknown;
  try {
    raw = JSON.parse(job.collectedOutputs?.profile ?? "null");
  } catch {
    return null;
  }
  const result = receipt.safeParse(raw);
  const config = frozenConfig(p);
  return result.success &&
    result.data.packages === configHash(config.packages) &&
    result.data.upstreams === configHash(config.upstreams) &&
    result.data.jobId === job.schedulerJobId &&
    result.data.revision === p.revision &&
    (p.kind === "externals"
      ? result.data.prefix === p.store && !result.data.dag
      : !!result.data.dag && result.data.prefix.startsWith(`${p.upstream ?? p.store}/`))
    ? result.data
    : null;
}
const profileJobFields = {
  id: jobs.id,
  agentId: jobs.agentId,
  queueId: jobs.queueId,
  schedulerJobId: jobs.schedulerJobId,
  providerOrgId: jobs.providerOrgId,
  status: jobs.status,
  exitCode: jobs.exitCode,
  nativeProfile: jobs.nativeProfile,
  workingDir: jobs.workingDir,
  externalChecks: sql<string | null>`${jobs.envVars}->>'KQ_EXTERNAL_CHECKS'`,
  collectedOutputs: sql<
    Record<string, string>
  >`jsonb_build_object('profile',${jobs.collectedOutputs}->'profile')`,
};
const currentQueue = (orgId: string, id: string) =>
  and(
    eq(schedulerQueues.providerOrgId, orgId),
    eq(schedulerQueues.agentId, id),
    eq(schedulerQueues.enabled, true),
    inArray(schedulerQueues.schedulerType, hpcSchedulers),
    eq(agents.providerOrgId, orgId),
    eq(computeCenters.orgId, orgId),
  );
function boundQueues(db: Pick<PgDb, "select">) {
  return db
    .select({ id: schedulerQueues.queueId })
    .from(schedulerQueues)
    .innerJoin(agents, eq(agents.agentId, schedulerQueues.agentId))
    .innerJoin(computeClusterAgents, eq(computeClusterAgents.agentId, agents.agentId))
    .innerJoin(computeClusters, eq(computeClusters.id, computeClusterAgents.clusterId))
    .innerJoin(computeCenters, eq(computeCenters.id, computeClusters.centerId));
}
export async function requireProfileQueue(
  db: Pick<PgDb, "select">,
  p: Pick<NativeProfile, "orgId" | "agentId" | "queueId">,
) {
  const [row] = await boundQueues(db)
    .where(and(currentQueue(p.orgId, p.agentId), eq(schedulerQueues.queueId, p.queueId)))
    .for("share");
  if (!row) throw new AppError(ErrorCode.FORBIDDEN, "Queue or cluster binding changed", 403);
}

// Call after locking the bound Agent, which also serializes inventory writes.
export async function requireCurrentProfileModules(db: Pick<PgDb, "select">, p: NativeProfile) {
  if (!p.modules.length) return;
  assertModuleBindings(p.modules, await providerModules(db, p.agentId, p.orgId));
}

function activationCommand(p: NativeProfile, evidence: z.infer<typeof receipt>) {
  const config = frozenConfig(p);
  return [
    ...(p.modules.length
      ? [moduleInit, `module load ${moduleLoadOrder(p.modules).join(" ")} || exit 1`]
      : []),
    'SPACK_USER_CONFIG_PATH=$(mktemp -d "$PWD/.kq-spack.XXXXXXXX") || exit 1',
    "export SPACK_USER_CONFIG_PATH",
    `printf '%s\\n' '${config.packages}' > "$SPACK_USER_CONFIG_PATH/packages.yaml" || exit 1`,
    `printf '%s\\n' '${config.upstreams}' > "$SPACK_USER_CONFIG_PATH/upstreams.yaml" || exit 1`,
    ...(p.kind === "externals" ? [] : [`export PATH='${evidence.prefix}/bin':"$PATH"`]),
  ].join("\n");
}

export async function loadQueueProfile(
  tx: Pick<PgDb, "select">,
  queueId: string | undefined,
  profileJobId: string,
  trial?: { orgId: string; agentId: string },
) {
  const [row] = await tx
    .select(profileJobFields)
    .from(jobs)
    .where(eq(jobs.id, profileJobId))
    .for("share");
  const p = row?.nativeProfile;
  const evidence = row && p && verifiedNativeReceipt(row, p.orgId, p.agentId);
  if (!p || !evidence || p.queueId !== queueId)
    throw new AppError(
      ErrorCode.VALIDATION_ERROR,
      "Verified profile must be active on the selected queue",
      409,
    );
  if (trial && (trial.orgId !== p.orgId || trial.agentId !== p.agentId))
    throw new AppError(ErrorCode.FORBIDDEN, "Profile outside trial scope", 403);
  await requireProfileQueue(tx, p);
  await requireCurrentProfileModules(tx, p);
  if (trial) {
    return { command: activationCommand(p, evidence), agentId: p.agentId, orgId: p.orgId };
  }
  const [active] = await tx
    .select({ id: queueNativeProfiles.jobId })
    .from(queueNativeProfiles)
    .where(eq(queueNativeProfiles.queueId, p.queueId))
    .for("share");
  if (active?.id !== row.id)
    throw new AppError(
      ErrorCode.VALIDATION_ERROR,
      "Verified profile must be active on the selected queue",
      409,
    );
  return { command: activationCommand(p, evidence), agentId: p.agentId, orgId: p.orgId };
}

export async function nativeProfileHistory(
  db: PgDb,
  orgId: string,
  id: string,
  plans?: import("./native-spack-builds").NativeBuild[],
) {
  return (await nativeHistoryPage(db, orgId, id, plans)).items;
}

export async function nativeHistoryPage(
  db: PgDb,
  orgId: string,
  id: string,
  plans?: import("./native-spack-builds").NativeBuild[],
  page?: { offset: number; queue?: string; verified: boolean },
) {
  const site = and(
    isNotNull(jobs.nativeProfile),
    sql`${jobs.nativeProfile}->>'orgId' = ${orgId} and ${jobs.nativeProfile}->>'agentId' = ${id}`,
  );
  const history = await db
    .select(profileJobFields)
    .from(jobs)
    .where(
      and(
        site,
        page?.queue ? eq(jobs.queueId, page.queue) : undefined,
        page?.verified ? and(eq(jobs.status, "completed"), eq(jobs.exitCode, 0)) : undefined,
      ),
    )
    .orderBy(desc(jobs.submittedAt), desc(jobs.id))
    .limit(51)
    .offset(page?.offset ?? 0);
  const active = await db
    .select({
      queue: queueNativeProfiles.queueId,
      job: queueNativeProfiles.jobId,
      revision: queueNativeProfiles.revision,
      ...profileJobFields,
    })
    .from(queueNativeProfiles)
    .innerJoin(jobs, eq(jobs.id, queueNativeProfiles.jobId))
    .innerJoin(schedulerQueues, eq(schedulerQueues.queueId, queueNativeProfiles.queueId))
    .where(
      and(
        eq(schedulerQueues.agentId, id),
        eq(schedulerQueues.providerOrgId, orgId),
        eq(schedulerQueues.enabled, true),
      ),
    );
  const revisions = new Map(active.map((a) => [a.queue, a]));
  const rows = history.slice(0, 50);
  const entries = page ? rows : [...new Map([...rows, ...active].map((j) => [j.id, j])).values()];
  const bindings = indexModuleBindings(
    entries.some((j) => j.nativeProfile?.modules.length)
      ? await providerModules(db, id, orgId)
      : [],
  );
  const items = entries.flatMap((job) => {
    const p = job.nativeProfile;
    if (!p || p.orgId !== orgId || p.agentId !== id) return [];
    const evidence = verifiedNativeReceipt(job, orgId, id);
    if (page?.verified && !evidence) return [];
    const current = revisions.get(p.queueId);
    const applied = current?.job === job.id;
    const mappingsCurrent = !changedModuleBinding(p.modules, bindings);
    const activation =
      applied && evidence && mappingsCurrent ? activationCommand(p, evidence) : null;
    const plan = plans && evidence && mappingsCurrent && trialPlan(p, plans, job.externalChecks);
    return [
      {
        canApply: !!plan,
        samples: plan ? trialSamples(p, plan).map((s) => s.label) : [],
        jobId: job.id,
        schedulerJobId: job.schedulerJobId,
        bindings: p.modules,
        kind: p.kind ?? (p.upstream ? "upstream" : "build"),
        spec: p.spec,
        queueId: p.queueId,
        revision: p.revision,
        upstream: p.upstream,
        status: job.status,
        verified: !!evidence,
        active: applied,
        queueRevision: current?.revision ?? 0,
        activation,
      },
    ];
  });
  const queues = page
    ? await db.selectDistinct({ queue: jobs.queueId }).from(jobs).where(site).orderBy(jobs.queueId)
    : [];
  return {
    items,
    more: history.length > 50,
    queues: queues.flatMap((r) => (r.queue ? [r.queue] : [])),
  };
}

export async function nativeBaseDag(db: PgDb, p: NativeProfile, jobId: string) {
  const [job] = await db.select(profileJobFields).from(jobs).where(eq(jobs.id, jobId));
  const verified = job && verifiedNativeReceipt(job, p.orgId, p.agentId);
  if (!verified?.dag || job?.nativeProfile?.revision !== p.revision || job.queueId !== p.queueId)
    throw new AppError(
      ErrorCode.VALIDATION_ERROR,
      "Verify this recipe on the target queue first",
      409,
    );
  return verified.dag;
}

export async function applyNativeProfile(
  db: PgDb,
  org: string,
  id: string,
  jobId: string,
  expected: number,
  actor: string,
  plans: NativeBuild[],
) {
  return db.transaction(async (tx) => {
    const [job] = await tx
      .select(profileJobFields)
      .from(jobs)
      .where(eq(jobs.id, jobId))
      .for("share");
    if (!job?.nativeProfile || !verifiedNativeReceipt(job, org, id))
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        "A verified queue job receipt is required",
        409,
      );
    const p = job.nativeProfile;
    const [q] = await boundQueues(tx)
      .where(and(currentQueue(org, id), eq(schedulerQueues.queueId, p.queueId)))
      .for("update", { of: schedulerQueues });
    if (!q) throw new AppError(ErrorCode.FORBIDDEN, "Queue or cluster binding changed", 403);
    await tx.select({ id: agents.agentId }).from(agents).where(eq(agents.agentId, id)).for("share");
    currentNativePlan(p, plans, await providerModules(tx, id, org), job.externalChecks);
    const [old] = await tx
      .select()
      .from(queueNativeProfiles)
      .where(eq(queueNativeProfiles.queueId, q.id));
    if (old?.jobId === jobId) return;
    if ((old?.revision ?? 0) !== expected)
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        "Active profile changed. Reload before applying.",
        409,
      );
    const values = { jobId, revision: expected + 1, appliedBy: actor, appliedAt: new Date() };
    await tx
      .insert(queueNativeProfiles)
      .values({ queueId: q.id, ...values })
      .onConflictDoUpdate({ target: queueNativeProfiles.queueId, set: values });
    await tx.insert(auditLog).values({
      orgId: org,
      actor,
      action: "queue.native_profile.apply",
      target: q.id,
      diff: { before: { jobId: old?.jobId }, after: { ...values, profile: p.revision } },
    });
  });
}
