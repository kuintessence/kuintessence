import { jobs, type PgDb, queueNativeProfiles } from "@kuintessence/db";
import {
  AppError,
  ErrorCode,
  QueueIdSchema,
  QueueRegistryCreateSchema,
  QueueRegistryUpdateSchema,
  type RoleName,
} from "@kuintessence/shared";
import { and, eq } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { requirePlatformPermission } from "../authz/platform-guard";
import type { AuthzService } from "../authz/service";
import type { FederationClusterQueueService } from "../federation/cluster-queues";
import type { BoundPrincipal } from "../middleware/principal-binder";
import { assertRole } from "../middleware/rbac";
import { kqValidator } from "../middleware/validator";
import type { PreferenceService } from "../preferences/preference-service";
import {
  changedModuleBinding,
  indexModuleBindings,
  providerModules,
} from "../services/module-inventory";
import type { QueueAccessContext, QueueRegistryService } from "../services/queue-registry";

async function resolveQueueContext(
  _db: PgDb,
  principal: BoundPrincipal | undefined,
  requestedOrganizationId: string | undefined,
): Promise<QueueAccessContext> {
  if (!principal?.userId) {
    throw new AppError(ErrorCode.FORBIDDEN, "Authorization principal is not bound", 403);
  }
  const requestedOrgId = requestedOrganizationId?.trim() || null;
  const isPlatformWide =
    principal.role === "operator" ||
    principal.role === "platform_admin" ||
    principal.role === "super_admin";
  if (requestedOrgId && !isUuid(requestedOrgId)) {
    throw new AppError(ErrorCode.VALIDATION_ERROR, "Active organization must be a UUID", 400);
  }
  if (requestedOrgId && !isPlatformWide && !principal.orgIds.includes(requestedOrgId)) {
    throw new AppError(
      ErrorCode.FORBIDDEN,
      "Selected organization is not available to this user",
      403,
    );
  }
  const activeOrgId = requestedOrgId ?? (isPlatformWide ? null : principal.orgId);
  if (!isPlatformWide && !activeOrgId && principal.orgIds.length > 1) {
    throw new AppError(
      ErrorCode.VALIDATION_ERROR,
      "Select an active organization before reading queues",
      409,
    );
  }
  const orgIds = activeOrgId ? [activeOrgId] : isPlatformWide ? [] : principal.orgIds;
  return {
    role: principal.role as RoleName,
    orgId: activeOrgId ?? orgIds[0] ?? null,
    orgIds,
    userId: principal.userId,
    email: principal.email,
    sub: principal.sub,
  };
}

export interface QueueRouteOptions {
  authz?: AuthzService;
  federationClusters?: FederationClusterQueueService;
  preferences?: PreferenceService;
}

export function createQueueRoutes(
  service: QueueRegistryService,
  db: PgDb,
  options: QueueRouteOptions = {},
) {
  const routes = new Hono();

  routes.get("/queues/visible", async (c) => {
    const ctx = await resolveQueueContext(
      db,
      c.get("principal" as never) as BoundPrincipal | undefined,
      c.req.header("x-kq-active-organization"),
    );
    const [local, remote] = await Promise.all([
      service.listVisible(ctx),
      options.federationClusters?.listVisible(ctx) ?? [],
    ]);
    const globalRates = await options.preferences?.loadGlobal();
    const rates = await options.preferences?.resolveAgentCostRates(
      [...new Set(local.map((queue) => queue.agentId))],
      globalRates?.costRates,
    );
    const queues = [
      ...local.map((queue) =>
        rates && Object.hasOwn(rates, queue.agentId)
          ? { ...queue, costRate: rates[queue.agentId] }
          : queue,
      ),
      ...remote,
    ];
    return c.json({ queues });
  });

  routes.get("/queues/:id/native-environment", async (c) => {
    const id = QueueIdSchema.parse(c.req.param("id"));
    const ctx = await resolveQueueContext(
      db,
      c.get("principal" as never) as BoundPrincipal | undefined,
      c.req.header("x-kq-active-organization"),
    );
    const queue = (await service.listVisible(ctx)).find((q) => q.queueId === id);
    if (!queue) throw new AppError(ErrorCode.FORBIDDEN, "Queue outside visible scope", 403);
    const [row] = await db
      .select({ id: jobs.id, profile: jobs.nativeProfile })
      .from(queueNativeProfiles)
      .innerJoin(jobs, eq(jobs.id, queueNativeProfiles.jobId))
      .where(
        and(
          eq(queueNativeProfiles.queueId, id),
          eq(jobs.agentId, queue.agentId),
          eq(jobs.providerOrgId, queue.providerOrgId),
        ),
      );
    if (
      !row?.profile ||
      (row.profile.modules.length &&
        changedModuleBinding(
          row.profile.modules,
          indexModuleBindings(await providerModules(db, queue.agentId, queue.providerOrgId)),
        ))
    )
      return c.json({ environment: null });
    return c.json({ environment: { id: row.id, spec: row.profile.spec } });
  });

  routes.get("/admin/queues", async (c) => {
    await assertQueueAdminRouteAccess(c, options);
    const ctx = await resolveQueueContext(
      db,
      c.get("principal" as never) as BoundPrincipal | undefined,
      c.req.header("x-kq-active-organization"),
    );
    const queues = await service.listAdmin(ctx);
    return c.json({ queues });
  });

  routes.get("/admin/agents/:agentId/queue-inventory", async (c) => {
    await assertQueueAdminRouteAccess(c, options);
    const agentId = QueueIdSchema.parse(c.req.param("agentId"));
    const ctx = await resolveQueueContext(
      db,
      c.get("principal" as never) as BoundPrincipal | undefined,
      c.req.header("x-kq-active-organization"),
    );
    const inventory = await service.getAgentInventoryForAdmin(agentId, ctx);
    return c.json(inventory);
  });

  routes.post(
    "/admin/queues",
    kqValidator("json", QueueRegistryCreateSchema, "Invalid queue body"),
    async (c) => {
      await assertQueueAdminRouteAccess(c, options);
      const ctx = await resolveQueueContext(
        db,
        c.get("principal" as never) as BoundPrincipal | undefined,
        c.req.header("x-kq-active-organization"),
      );
      const queue = await service.create(c.req.valid("json"), ctx);
      return c.json(queue, 201);
    },
  );

  routes.patch(
    "/admin/queues/:queueId",
    kqValidator("json", QueueRegistryUpdateSchema, "Invalid queue patch body"),
    async (c) => {
      await assertQueueAdminRouteAccess(c, options);
      const queueId = QueueIdSchema.parse(c.req.param("queueId"));
      const ctx = await resolveQueueContext(
        db,
        c.get("principal" as never) as BoundPrincipal | undefined,
        c.req.header("x-kq-active-organization"),
      );
      const queue = await service.update(queueId, c.req.valid("json"), ctx);
      return c.json(queue);
    },
  );

  return routes;
}

async function assertQueueAdminRouteAccess(c: Context, options: QueueRouteOptions): Promise<void> {
  const principal = c.get("principal" as never) as BoundPrincipal | undefined;
  if (principal?.role === "operator") {
    await requirePlatformPermission(c, options.authz, "operate", "queue-operations");
    return;
  }
  if (options.authz?.mode === "enforce") return;
  assertRole(c, "org_admin");
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
