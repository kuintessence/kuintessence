import {
  agentInstalledSoftware,
  agentModuleInventories,
  agentModuleScans,
  agentRegistrationIntents,
  agents,
  auditLog,
  computeCenters,
  computeClusterAgents,
  computeClusters,
  computeInterconnects,
  interconnectMapViews,
  jobs,
  orgs,
  type PgDb,
  queueNativeProfiles,
  schedulerQueues,
} from "@kuintessence/db";
import {
  AppError,
  type CenterInput,
  type ClusterInput,
  ErrorCode,
  type InterconnectSnapshot,
  type LinkInput,
  type MapView,
  moduleScanSucceeded,
} from "@kuintessence/shared";
import { and, eq, gt, gte, inArray, isNull, sql } from "drizzle-orm";
import type { OrganizationResourceScope as InterconnectScope } from "../middleware/organization-resource-scope";

type Db = Pick<PgDb, "select" | "insert" | "update" | "delete" | "execute">;

export type { OrganizationResourceScope as InterconnectScope } from "../middleware/organization-resource-scope";

function fail(message: string, status = 400): never {
  throw new AppError(
    status === 403 ? ErrorCode.FORBIDDEN : ErrorCode.VALIDATION_ERROR,
    message,
    status,
  );
}
export function assertInterconnectOrg(scope: InterconnectScope, orgId: string) {
  if (scope.orgIds !== null && !scope.orgIds.includes(orgId)) fail("无权访问该组织的算力资源", 403);
}
async function centerForScope(db: Db, scope: InterconnectScope, id: string) {
  const [center] = await db.select().from(computeCenters).where(eq(computeCenters.id, id));
  if (!center) fail("可用区不存在或不可访问", 404);
  assertInterconnectOrg(scope, center.orgId);
  return center;
}

export class InterconnectService {
  constructor(private db: PgDb) {}

  async snapshot(scope: InterconnectScope): Promise<InterconnectSnapshot> {
    return this.db.transaction(
      async (tx) => {
        const centers = await tx
          .select()
          .from(computeCenters)
          .where(scope.orgIds === null ? undefined : inArray(computeCenters.orgId, scope.orgIds));
        const centerIds = centers.map((c) => c.id);
        const clusters = centerIds.length
          ? await tx
              .select()
              .from(computeClusters)
              .where(inArray(computeClusters.centerId, centerIds))
          : [];
        const clusterIds = clusters.map((c) => c.id);
        const bindings = clusterIds.length
          ? await tx
              .select()
              .from(computeClusterAgents)
              .where(inArray(computeClusterAgents.clusterId, clusterIds))
          : [];
        const visibleAgents = await tx
          .select({
            id: agents.agentId,
            name: agents.siteName,
            orgId: agents.providerOrgId,
            status: agents.status,
            observedAt: agents.lastHeartbeat,
            schedulerType: agents.schedulerType,
          })
          .from(agents)
          .where(scope.orgIds === null ? undefined : inArray(agents.providerOrgId, scope.orgIds));
        // A revoked or reassigned Agent must not leak telemetry through an old binding.
        const centerById = new Map(centers.map((c) => [c.id, c]));
        const clusterById = new Map(clusters.map((c) => [c.id, c]));
        const visibleBindings = bindings.filter((b) =>
          visibleAgents.some(
            (a) =>
              a.id === b.agentId &&
              a.orgId === centerById.get(clusterById.get(b.clusterId)?.centerId ?? "")?.orgId,
          ),
        );
        const agentIds = visibleBindings.map((b) => b.agentId);
        const inventory = agentIds.length
          ? await tx
              .select()
              .from(agentInstalledSoftware)
              .where(inArray(agentInstalledSoftware.agentId, agentIds))
          : [];
        const moduleLists = agentIds.length
          ? await tx
              .select({
                agentId: agentModuleInventories.agentId,
                orgId: agentModuleInventories.providerOrgId,
                modules: agentModuleInventories.modules,
              })
              .from(agentModuleInventories)
              .where(inArray(agentModuleInventories.agentId, agentIds))
          : [];
        const queues = agentIds.length
          ? await tx
              .select({
                id: schedulerQueues.queueId,
                agentId: schedulerQueues.agentId,
                orgId: schedulerQueues.providerOrgId,
              })
              .from(schedulerQueues)
              .where(
                and(inArray(schedulerQueues.agentId, agentIds), eq(schedulerQueues.enabled, true)),
              )
          : [];
        const scans = agentIds.length
          ? await tx
              .select({
                id: agentModuleScans.agentId,
                org: agentModuleScans.providerOrgId,
                time: agentModuleScans.lastAttempt,
                observations: agentModuleScans.observations,
              })
              .from(agentModuleScans)
              .where(inArray(agentModuleScans.agentId, agentIds))
          : [];
        const applied = agentIds.length
          ? await tx
              .select({
                id: schedulerQueues.agentId,
                org: schedulerQueues.providerOrgId,
                queue: schedulerQueues.queueId,
                profile: jobs.nativeProfile,
              })
              .from(queueNativeProfiles)
              .innerJoin(schedulerQueues, eq(schedulerQueues.queueId, queueNativeProfiles.queueId))
              .innerJoin(
                jobs,
                and(
                  eq(jobs.id, queueNativeProfiles.jobId),
                  eq(jobs.providerOrgId, schedulerQueues.providerOrgId),
                  eq(jobs.agentId, schedulerQueues.agentId),
                ),
              )
              .where(
                and(inArray(schedulerQueues.agentId, agentIds), eq(schedulerQueues.enabled, true)),
              )
          : [];
        const pending = clusterIds.length
          ? await tx
              .select({
                clusterId: agentRegistrationIntents.resourceClusterId,
                agentId: agentRegistrationIntents.agentId,
                orgId: agentRegistrationIntents.providerOrgId,
              })
              .from(agentRegistrationIntents)
              .where(
                and(
                  inArray(agentRegistrationIntents.resourceClusterId, clusterIds),
                  isNull(agentRegistrationIntents.revokedAt),
                  isNull(agentRegistrationIntents.usedAt),
                  gt(agentRegistrationIntents.expiresAt, new Date()),
                ),
              )
          : [];
        const generatedAt = new Date();
        const counts = agentIds.length
          ? await tx
              .select({
                agentId: jobs.agentId,
                status: jobs.status,
                count: sql<number>`count(*)::int`,
              })
              .from(jobs)
              .innerJoin(agents, eq(jobs.agentId, agents.agentId))
              .where(
                and(
                  inArray(jobs.agentId, agentIds),
                  eq(jobs.providerOrgId, agents.providerOrgId),
                  gte(jobs.completedAt, new Date(generatedAt.getTime() - 86400_000)),
                  inArray(jobs.status, ["completed", "failed"]),
                ),
              )
              .groupBy(jobs.agentId, jobs.status)
          : [];
        const links = centerIds.length
          ? await tx
              .select()
              .from(computeInterconnects)
              .where(
                and(
                  inArray(computeInterconnects.fromCenterId, centerIds),
                  inArray(computeInterconnects.toCenterId, centerIds),
                ),
              )
          : [];
        const organizations = await tx
          .select({ id: orgs.id, name: orgs.name })
          .from(orgs)
          .where(scope.orgIds === null ? undefined : inArray(orgs.id, scope.orgIds));
        const [preference] = await tx
          .select()
          .from(interconnectMapViews)
          .where(
            and(
              eq(interconnectMapViews.userId, scope.userId),
              eq(interconnectMapViews.scope, scope.key),
            ),
          );
        return {
          centers: centers.map((c) => ({ ...c, updatedAt: c.updatedAt.toISOString() })),
          clusters: clusters.map((c) => {
            const ids = new Set(
              visibleBindings.filter((b) => b.clusterId === c.id).map((b) => b.agentId),
            );
            const software = new Map<
              string,
              InterconnectSnapshot["clusters"][number]["software"][number]
            >();
            for (const name of c.metadata.applications)
              software.set(name, { name, source: "declared", observedAt: null });
            for (const s of inventory.filter((s) => ids.has(s.agentId))) {
              const previous = software.get(s.name);
              const observedAt = s.reportedAt.toISOString();
              if (!previous?.observedAt || previous.observedAt < observedAt)
                software.set(s.name, { name: s.name, source: "inventory", observedAt });
            }
            const clusterCounts = counts.filter((j) => j.agentId && ids.has(j.agentId));
            const orgId = centerById.get(c.centerId)?.orgId;
            const lists = moduleLists.filter((m) => ids.has(m.agentId) && m.orgId === orgId);
            const modules = lists.flatMap((m) => m.modules);
            const observed = scans
              .filter((s) => ids.has(s.id) && s.org === orgId)
              .flatMap((s) => s.observations.filter((o) => o.observedAt && moduleScanSucceeded(o)));
            const verified = applied
              .filter((q) => ids.has(q.id) && q.org === orgId && q.profile)
              .flatMap((q) =>
                q.profile
                  ? [
                      q.profile.spec,
                      ...q.profile.modules.flatMap((m) => (m.external ? [m.external.spec] : [])),
                    ].map((spec) => JSON.stringify([q.queue, spec]))
                  : [],
              );
            return {
              ...c,
              discoveredCount: observed.length
                ? new Set(observed.flatMap((o) => o.names)).size
                : null,
              verifiedCount: new Set(verified).size,
              moduleCount: lists.length ? new Set(modules.map((m) => m.name)).size : null,
              externalCount: lists.length
                ? new Set(modules.filter((m) => m.external).map((m) => m.name)).size
                : null,
              pendingAgentIds: pending
                .filter((i) => i.clusterId === c.id && i.orgId === orgId)
                .map((i) => i.agentId),
              queueIds: queues
                .filter((q) => ids.has(q.agentId) && q.orgId === orgId)
                .map((q) => q.id),
              updatedAt: c.updatedAt.toISOString(),
              agentIds: [...ids],
              software: [...software.values()].sort((a, b) => a.name.localeCompare(b.name)),
              agents: visibleAgents
                .filter((a) => ids.has(a.id))
                .map((a) => ({
                  id: a.id,
                  schedulerType: a.schedulerType,
                  queueIds: queues
                    .filter((q) => q.agentId === a.id && q.orgId === orgId)
                    .map((q) => q.id),
                  lastScan:
                    scans.find((s) => s.id === a.id && s.org === orgId)?.time?.toISOString() ??
                    null,
                  status: a.status,
                  observedAt: a.observedAt?.toISOString() ?? null,
                })),
              jobs24h: {
                succeeded: clusterCounts
                  .filter((j) => j.status === "completed")
                  .reduce((n, j) => n + j.count, 0),
                failed: clusterCounts
                  .filter((j) => j.status === "failed")
                  .reduce((n, j) => n + j.count, 0),
              },
            };
          }),
          links: links.map((l) => ({ ...l, updatedAt: l.updatedAt.toISOString() })),
          agents: visibleAgents.map((a) => ({
            id: a.id,
            name: a.name,
            orgId: a.orgId,
            clusterId: visibleBindings.find((b) => b.agentId === a.id)?.clusterId ?? null,
          })),
          organizations,
          defaultView: preference?.view ?? null,
          generatedAt: generatedAt.toISOString(),
          canManage: scope.canManage,
        };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  async saveCenter(scope: InterconnectScope, id: string | null, input: CenterInput) {
    return this.mutate(scope, "center", id, async (tx) => {
      assertInterconnectOrg(scope, input.orgId);
      if (id) {
        const previous = await centerForScope(tx, scope, id);
        if (previous.orgId !== input.orgId) fail("已有可用区不能更换所属算力中心");
        await tx
          .update(computeCenters)
          .set({ metadata: input.metadata, updatedAt: new Date() })
          .where(eq(computeCenters.id, id));
        return { id, orgId: previous.orgId };
      }
      const [org] = await tx.select({ id: orgs.id }).from(orgs).where(eq(orgs.id, input.orgId));
      if (!org) fail("组织不存在");
      const [row] = await tx
        .insert(computeCenters)
        .values(input)
        .returning({ id: computeCenters.id });
      if (!row) throw new Error("Inventory insert returned no row");
      return { id: row.id, orgId: input.orgId };
    });
  }

  async saveCluster(scope: InterconnectScope, id: string | null, input: ClusterInput) {
    return this.mutate(scope, "cluster", id, async (tx) => {
      const center = await centerForScope(tx, scope, input.centerId);
      if (id) {
        const [old] = await tx.select().from(computeClusters).where(eq(computeClusters.id, id));
        if (!old) fail("集群不存在", 404);
        const oldCenter = await centerForScope(tx, scope, old.centerId);
        if (oldCenter.orgId !== center.orgId) fail("集群不能跨组织迁移");
        if (old.centerId !== input.centerId) {
          const links = await tx
            .select({ id: computeInterconnects.id })
            .from(computeInterconnects)
            .where(
              sql`${computeInterconnects.metadata}->>'fromClusterId' = ${id} OR ${computeInterconnects.metadata}->>'toClusterId' = ${id}`,
            );
          if (links.length) fail("请先移除集群关联的传输链路再迁移可用区", 409);
        }
      }
      if (input.agentIds.length) {
        const selected = await tx
          .select()
          .from(agents)
          .where(inArray(agents.agentId, input.agentIds))
          .for("update");
        if (
          selected.length !== input.agentIds.length ||
          selected.some((a) => a.providerOrgId !== center.orgId)
        )
          fail("Agent 必须属于算力中心的组织", 403);
        const existing = await tx
          .select({
            agentId: computeClusterAgents.agentId,
            clusterId: computeClusterAgents.clusterId,
            orgId: computeCenters.orgId,
          })
          .from(computeClusterAgents)
          .innerJoin(computeClusters, eq(computeClusters.id, computeClusterAgents.clusterId))
          .innerJoin(computeCenters, eq(computeCenters.id, computeClusters.centerId))
          .where(inArray(computeClusterAgents.agentId, input.agentIds));
        if (existing.some((b) => b.clusterId !== id && b.orgId === center.orgId))
          fail("Agent 已归属其他集群", 409);
        // Only discard stale ownership after locking and authorizing the Agent's current organization.
        const staleIds = existing.filter((b) => b.orgId !== center.orgId).map((b) => b.agentId);
        if (staleIds.length)
          await tx
            .delete(computeClusterAgents)
            .where(inArray(computeClusterAgents.agentId, staleIds));
      }
      let clusterId = id;
      if (clusterId) {
        await tx
          .update(computeClusters)
          .set({ centerId: input.centerId, metadata: input.metadata, updatedAt: new Date() })
          .where(eq(computeClusters.id, clusterId));
        await tx.delete(computeClusterAgents).where(eq(computeClusterAgents.clusterId, clusterId));
      } else {
        const [row] = await tx
          .insert(computeClusters)
          .values({ centerId: input.centerId, metadata: input.metadata })
          .returning({ id: computeClusters.id });
        if (!row) throw new Error("Cluster insert returned no row");
        clusterId = row.id;
      }
      if (input.agentIds.length)
        await tx
          .insert(computeClusterAgents)
          .values(input.agentIds.map((agentId) => ({ agentId, clusterId })));
      return { id: clusterId, orgId: center.orgId };
    });
  }

  async saveLink(scope: InterconnectScope, id: string | null, input: LinkInput) {
    return this.mutate(scope, "link", id, async (tx) => {
      const from = await centerForScope(tx, scope, input.fromCenterId);
      const to = await centerForScope(tx, scope, input.toCenterId);
      let orgId = from.orgId === to.orgId ? from.orgId : null;
      for (const [clusterId, centerId] of [
        [input.metadata.fromClusterId, input.fromCenterId],
        [input.metadata.toClusterId, input.toCenterId],
      ]) {
        if (!clusterId) continue;
        const [cluster] = await tx
          .select()
          .from(computeClusters)
          .where(eq(computeClusters.id, clusterId));
        if (!cluster || cluster.centerId !== centerId) fail("链路集群必须属于所选可用区");
      }
      if (id) {
        const [old] = await tx
          .select()
          .from(computeInterconnects)
          .where(eq(computeInterconnects.id, id));
        if (!old) fail("链路不存在", 404);
        const oldFrom = await centerForScope(tx, scope, old.fromCenterId);
        const oldTo = await centerForScope(tx, scope, old.toCenterId);
        // A diff spanning organizations stays in platform audit only.
        if (oldFrom.orgId !== orgId || oldTo.orgId !== orgId) orgId = null;
        await tx
          .update(computeInterconnects)
          .set({ ...input, updatedAt: new Date() })
          .where(eq(computeInterconnects.id, id));
        return { id, orgId };
      }
      const [row] = await tx
        .insert(computeInterconnects)
        .values(input)
        .returning({ id: computeInterconnects.id });
      if (!row) throw new Error("Inventory insert returned no row");
      return { id: row.id, orgId };
    });
  }

  async remove(scope: InterconnectScope, kind: "center" | "cluster" | "link", id: string) {
    return this.mutate(
      scope,
      kind,
      id,
      async (tx) => {
        let orgId: string | null;
        if (kind === "center") {
          orgId = (await centerForScope(tx, scope, id)).orgId;
          const children = await tx
            .select({ id: computeClusters.id })
            .from(computeClusters)
            .where(eq(computeClusters.centerId, id));
          const links = await tx
            .select({ id: computeInterconnects.id })
            .from(computeInterconnects)
            .where(
              sql`${computeInterconnects.fromCenterId} = ${id} OR ${computeInterconnects.toCenterId} = ${id}`,
            );
          if (children.length || links.length) fail("请先移除可用区下的集群和关联链路", 409);
          await tx.delete(computeCenters).where(eq(computeCenters.id, id));
        } else if (kind === "cluster") {
          const [row] = await tx
            .select()
            .from(computeClusters)
            .where(eq(computeClusters.id, id))
            .for("update");
          if (!row) fail("集群不存在", 404);
          orgId = (await centerForScope(tx, scope, row.centerId)).orgId;
          const links = await tx
            .select({ id: computeInterconnects.id })
            .from(computeInterconnects)
            .where(
              sql`${computeInterconnects.metadata}->>'fromClusterId' = ${id} OR ${computeInterconnects.metadata}->>'toClusterId' = ${id}`,
            );
          if (links.length) fail("请先移除集群关联的传输链路", 409);
          const [bound] = await tx
            .select({ id: computeClusterAgents.agentId })
            .from(computeClusterAgents)
            .where(eq(computeClusterAgents.clusterId, id))
            .limit(1);
          const [intent] = await tx
            .select({ id: agentRegistrationIntents.id })
            .from(agentRegistrationIntents)
            .where(
              and(
                eq(agentRegistrationIntents.resourceClusterId, id),
                isNull(agentRegistrationIntents.usedAt),
                isNull(agentRegistrationIntents.revokedAt),
                gt(agentRegistrationIntents.expiresAt, new Date()),
              ),
            )
            .limit(1);
          if (bound || intent) fail("请先迁移已绑定的 Agent 并撤销待接入令牌", 409);
          await tx.delete(computeClusters).where(eq(computeClusters.id, id));
        } else {
          const [row] = await tx
            .select()
            .from(computeInterconnects)
            .where(eq(computeInterconnects.id, id));
          if (!row) fail("链路不存在", 404);
          const from = await centerForScope(tx, scope, row.fromCenterId);
          const to = await centerForScope(tx, scope, row.toCenterId);
          orgId = from.orgId === to.orgId ? from.orgId : null;
          await tx.delete(computeInterconnects).where(eq(computeInterconnects.id, id));
        }
        return { id, orgId };
      },
      true,
    );
  }

  async saveView(scope: InterconnectScope, view: MapView) {
    await this.db
      .insert(interconnectMapViews)
      .values({ userId: scope.userId, scope: scope.key, view })
      .onConflictDoUpdate({
        target: [interconnectMapViews.userId, interconnectMapViews.scope],
        set: { view },
      });
  }

  private async mutate(
    scope: InterconnectScope,
    kind: "center" | "cluster" | "link",
    id: string | null,
    write: (tx: Db) => Promise<{ id: string; orgId: string | null }>,
    deleting = false,
  ) {
    if (!scope.canManage) fail("无权维护算力档案", 403);
    return this.db.transaction(async (tx) => {
      // Serialize inventory edits so validation and bindings remain atomic across concurrent requests.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(725104202)`);
      // Snapshot labels with the write so renames or deletions cannot change the history.
      const before = id ? await inventoryAuditSnapshot(tx, kind, id) : undefined;
      const { id: result, orgId } = await write(tx);
      const after = deleting ? undefined : await inventoryAuditSnapshot(tx, kind, result);
      await tx.insert(auditLog).values({
        orgId,
        actor: scope.userId,
        action: `interconnect.${kind}.${deleting ? "delete" : id ? "update" : "create"}`,
        target: result,
        diff: { before, after },
      });
      return { id: result };
    });
  }
}

async function inventoryAuditSnapshot(tx: Db, kind: "center" | "cluster" | "link", id: string) {
  const fields = {
    orgId: orgs.id,
    organizationName: orgs.name,
    centerId: computeCenters.id,
    centerName: sql<string>`${computeCenters.metadata}->>'name'`,
  };
  if (kind === "center") {
    const [row] = await tx
      .select({
        id: computeCenters.id,
        metadata: computeCenters.metadata,
        orgId: orgs.id,
        organizationName: orgs.name,
      })
      .from(computeCenters)
      .innerJoin(orgs, eq(orgs.id, computeCenters.orgId))
      .where(eq(computeCenters.id, id));
    return row;
  }
  if (kind === "cluster") {
    const [row] = await tx
      .select({ id: computeClusters.id, metadata: computeClusters.metadata, ...fields })
      .from(computeClusters)
      .innerJoin(computeCenters, eq(computeCenters.id, computeClusters.centerId))
      .innerJoin(orgs, eq(orgs.id, computeCenters.orgId))
      .where(eq(computeClusters.id, id));
    return row;
  }
  const [link] = await tx
    .select({
      id: computeInterconnects.id,
      metadata: computeInterconnects.metadata,
      fromCenterId: computeInterconnects.fromCenterId,
      toCenterId: computeInterconnects.toCenterId,
    })
    .from(computeInterconnects)
    .where(eq(computeInterconnects.id, id));
  if (!link) return undefined;
  const endpoints = await tx
    .select(fields)
    .from(computeCenters)
    .innerJoin(orgs, eq(orgs.id, computeCenters.orgId))
    .where(inArray(computeCenters.id, [link.fromCenterId, link.toCenterId]));
  return {
    ...link,
    from: endpoints.find((item) => item.centerId === link.fromCenterId),
    to: endpoints.find((item) => item.centerId === link.toCenterId),
  };
}
