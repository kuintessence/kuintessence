import {
  accountAssignmentDelegations,
  agents,
  clusterExecutionAccounts,
  orgs,
  type PgDb,
  userClusterAccountMappings,
  users,
} from "@kuintessence/db";
import { AppError, ErrorCode, hasRole, type RoleName } from "@kuintessence/shared";
import { and, desc, eq, inArray, isNotNull, lte, or, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { requirePlatformPermission } from "../authz/platform-guard";
import type { AuthzService } from "../authz/service";
import { type BoundPrincipal, schedulingOrganizationId } from "../middleware/principal-binder";
import { writeAudit } from "../services/audit-log-writer";
import { enqueueNotification } from "../services/notifications";
import type { QueueRegistryService } from "../services/queue-registry";

const UnixAccountSchema = z.strictObject({
  providerOrgId: z.string().uuid(),
  agentId: z.string().min(1).max(255),
  displayName: z.string().min(1).max(255),
  backendType: z.literal("unix"),
  username: z.string().min(1).max(255),
  uid: z.number().int().min(1),
  gid: z.number().int().min(1),
  schedulerAccount: z.string().min(1).max(255).optional(),
  allowedQueues: z.array(z.string().min(1).max(255)).default([]),
  sharedService: z.boolean().default(false),
});

const KubernetesAccountSchema = z.strictObject({
  providerOrgId: z.string().uuid(),
  agentId: z.string().min(1).max(255),
  displayName: z.string().min(1).max(255),
  backendType: z.literal("kubernetes"),
  namespace: z.string().regex(/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/),
  serviceAccount: z.string().regex(/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/),
  quotaPolicy: z.record(z.string(), z.string()).default({}),
  sharedService: z.boolean().default(false),
});

const AccountBodySchema = z.discriminatedUnion("backendType", [
  UnixAccountSchema,
  KubernetesAccountSchema,
]);
const MappingRequestSchema = z.strictObject({ accountId: z.string().uuid() });
const MappingDecisionSchema = z.strictObject({
  status: z.enum(["approved", "rejected", "revoked"]),
  expectedRequestedAt: z.string().datetime(),
  expiresAt: z.coerce.date().optional(),
});
const DelegationSchema = z.strictObject({ delegated: z.boolean() });
const AllowedQueuesBodySchema = z.strictObject({
  allowedQueues: z
    .array(z.string().min(1).max(255))
    .refine((queues) => new Set(queues).size === queues.length, "Queue names must be unique"),
});

type CanonicalPrincipal = BoundPrincipal & { userId: string };

function principal(c: Context): CanonicalPrincipal {
  const value = c.get("principal" as never) as BoundPrincipal | undefined;
  if (!value?.userId) throw new AppError(ErrorCode.FORBIDDEN, "Bound principal required", 403);
  return value as CanonicalPrincipal;
}

function isPlatform(value: BoundPrincipal): boolean {
  return hasRole(value.role as RoleName, "operator");
}

function isProviderAdmin(value: BoundPrincipal, providerOrgId: string): boolean {
  return (
    (value.orgIds.includes(providerOrgId) && value.role === "org_admin") ||
    value.memberships.some(
      (membership) =>
        membership.orgId === providerOrgId && ["owner", "admin"].includes(membership.role),
    )
  );
}

function providerReadScope(c: Context, value: BoundPrincipal): string[] | null {
  const requested =
    c.req.query("providerOrgId") || c.req.header("x-kq-active-organization") || value.orgId;
  const selected = requested ? z.string().uuid().parse(requested) : null;
  if (isPlatform(value)) return selected ? [selected] : null;
  const orgIds = value.orgIds.filter((id) => isProviderAdmin(value, id));
  if (orgIds.length === 0 || (selected && !orgIds.includes(selected))) {
    throw new AppError(ErrorCode.FORBIDDEN, "Provider account access denied", 403);
  }
  return selected ? [selected] : orgIds;
}

function assertAccountManager(value: BoundPrincipal, providerOrgId: string): void {
  if (isProviderAdmin(value, providerOrgId) || isPlatform(value)) return;
  throw new AppError(ErrorCode.FORBIDDEN, "Execution account management denied", 403);
}

async function loadAccount(db: PgDb, accountId: string) {
  const [account] = await db
    .select()
    .from(clusterExecutionAccounts)
    .where(eq(clusterExecutionAccounts.id, accountId))
    .limit(1);
  if (!account) throw new AppError(ErrorCode.NOT_FOUND, "Execution account not found", 404);
  return account;
}

function currentMapping(mapping: typeof userClusterAccountMappings.$inferSelect, now: Date) {
  // A withdrawal ends a pending request without an administrator's review.
  if (
    mapping.status === "revoked" &&
    mapping.revokedAt &&
    !mapping.reviewedAt &&
    !mapping.reviewedBy
  ) {
    return { ...mapping, status: "withdrawn" as const };
  }
  return mapping.status === "approved" && mapping.expiresAt && mapping.expiresAt <= now
    ? { ...mapping, status: "expired" as const }
    : mapping;
}

export interface SandboxAccountRoutesDeps {
  db: PgDb;
  authz?: AuthzService;
  queueRegistry?: Pick<QueueRegistryService, "listVisible">;
}

export function createSandboxAccountRoutes({
  db,
  authz,
  queueRegistry,
}: SandboxAccountRoutesDeps): Hono {
  const r = new Hono();
  r.use("*", async (c, next) => {
    if (isPlatform(principal(c))) {
      await requirePlatformPermission(
        c,
        authz,
        c.req.method === "GET" ? "view" : "operate",
        "execution-accounts",
      );
    }
    await next();
  });

  r.get("/sandbox/account-mappings", async (c) => {
    const value = principal(c);
    const requestedUserId = c.req.query("userId");
    const userId = requestedUserId && isPlatform(value) ? requestedUserId : value.userId;
    const rows = await db
      .select({
        mapping: userClusterAccountMappings,
        account: clusterExecutionAccounts,
        siteName: agents.siteName,
      })
      .from(userClusterAccountMappings)
      .innerJoin(
        clusterExecutionAccounts,
        eq(userClusterAccountMappings.accountId, clusterExecutionAccounts.id),
      )
      .leftJoin(agents, eq(clusterExecutionAccounts.agentId, agents.agentId))
      .where(eq(userClusterAccountMappings.userId, userId));
    const now = new Date();
    return c.json({
      success: true,
      data: rows.map((row) => ({
        ...row,
        mapping: currentMapping(row.mapping, now),
      })),
    });
  });

  r.get("/sandbox/account-candidates", async (c) => {
    const viewer = principal(c);
    const rows = await db
      .select({
        id: clusterExecutionAccounts.id,
        providerOrgId: clusterExecutionAccounts.providerOrgId,
        agentId: clusterExecutionAccounts.agentId,
        displayName: clusterExecutionAccounts.displayName,
        allowedQueues: clusterExecutionAccounts.allowedQueues,
        backendType: clusterExecutionAccounts.backendType,
        schedulerType: agents.schedulerType,
        siteName: agents.siteName,
      })
      .from(clusterExecutionAccounts)
      .innerJoin(agents, eq(clusterExecutionAccounts.agentId, agents.agentId))
      .where(
        and(
          eq(clusterExecutionAccounts.enabled, true),
          eq(clusterExecutionAccounts.sharedService, false),
        ),
      );
    // Only disclose account queues that are already visible to the same principal.
    const visible =
      queueRegistry && rows.some((account) => account.allowedQueues.length)
        ? await queueRegistry.listVisible({
            orgId: schedulingOrganizationId(viewer),
            userId: viewer.userId,
            email: viewer.email,
            role: viewer.role as RoleName,
            sub: viewer.sub,
          })
        : [];
    const data = rows.map(({ allowedQueues, ...account }) => ({
      ...account,
      visibleQueues: allowedQueues.filter((name) =>
        visible.some(
          (queue) =>
            queue.agentId === account.agentId &&
            queue.providerOrgId === account.providerOrgId &&
            (queue.queueName ?? queue.resolvedQueueName) === name,
        ),
      ),
    }));
    return c.json({ success: true, data });
  });

  r.post("/sandbox/account-mappings", async (c) => {
    const value = principal(c);
    const body = MappingRequestSchema.parse(await c.req.json());
    const account = await loadAccount(db, body.accountId);
    if (!account.enabled || account.sharedService) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        "Only enabled personal execution accounts can be requested",
        400,
      );
    }
    const mapping = await db.transaction(async (tx) => {
      const [requested] = await tx
        .insert(userClusterAccountMappings)
        .values({ userId: value.userId, accountId: account.id, status: "pending" })
        .onConflictDoUpdate({
          target: [userClusterAccountMappings.userId, userClusterAccountMappings.accountId],
          setWhere: or(
            inArray(userClusterAccountMappings.status, ["rejected", "revoked", "expired"]),
            and(
              eq(userClusterAccountMappings.status, "approved"),
              or(
                isNotNull(userClusterAccountMappings.revokedAt),
                lte(userClusterAccountMappings.expiresAt, sql`now()`),
              ),
            ),
          ),
          set: {
            status: "pending",
            // Workflows retain the mapping ID. Each request must have a distinct JS timestamp.
            requestedAt: sql`greatest(clock_timestamp() at time zone 'UTC', ${userClusterAccountMappings.requestedAt} + interval '1 millisecond')`,
            reviewedAt: null,
            reviewedBy: null,
            expiresAt: null,
            revokedAt: null,
            isDefault: false,
          },
        })
        .returning();
      if (!requested) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          "Account mapping already pending or approved",
          409,
        );
      }
      await writeAudit(tx, {
        actor: value.userId,
        action: "sandbox.account-mapping.request",
        target: requested.id,
        diff: { after: { requestedAt: requested.requestedAt } },
      });
      return requested;
    });
    return c.json({ success: true, data: mapping }, 201);
  });

  r.post("/sandbox/account-mappings/:id/withdraw", async (c) => {
    const { userId } = principal(c);
    const mappingId = z.string().uuid().parse(c.req.param("id"));
    const { expectedRequestedAt } = MappingDecisionSchema.pick({ expectedRequestedAt: true }).parse(
      await c.req.json(),
    );
    await db.transaction(async (tx) => {
      const [mapping] = await tx
        .select()
        .from(userClusterAccountMappings)
        .where(
          and(
            eq(userClusterAccountMappings.id, mappingId),
            eq(userClusterAccountMappings.userId, userId),
          ),
        )
        .for("update");
      if (!mapping) throw new AppError(ErrorCode.NOT_FOUND, "Account mapping not found", 404);
      if (
        mapping.status !== "pending" ||
        mapping.requestedAt.getTime() !== Date.parse(expectedRequestedAt)
      ) {
        throw new AppError(ErrorCode.VALIDATION_ERROR, "Account mapping changed", 409, {
          reason: "ACCOUNT_MAPPING_CHANGED",
        });
      }
      const revokedAt = new Date();
      await tx
        .update(userClusterAccountMappings)
        .set({ status: "revoked", revokedAt, isDefault: false })
        .where(eq(userClusterAccountMappings.id, mapping.id));
      await writeAudit(tx, {
        actor: userId,
        action: "sandbox.account-mapping.withdraw",
        target: mapping.id,
        diff: {
          before: { status: mapping.status, requestedAt: mapping.requestedAt },
          after: { status: "withdrawn", revokedAt },
        },
      });
    });
    return c.json({ success: true });
  });

  r.put("/sandbox/account-mappings/:id/default", async (c) => {
    const value = principal(c);
    const mappingId = z.string().uuid().parse(c.req.param("id"));
    await db.transaction(async (tx) => {
      // Serialize changes for this user before replacing their previous default.
      await tx.select({ id: users.id }).from(users).where(eq(users.id, value.userId)).for("update");
      const [row] = await tx
        .select({ mapping: userClusterAccountMappings, enabled: clusterExecutionAccounts.enabled })
        .from(userClusterAccountMappings)
        .innerJoin(
          clusterExecutionAccounts,
          eq(userClusterAccountMappings.accountId, clusterExecutionAccounts.id),
        )
        .where(
          and(
            eq(userClusterAccountMappings.id, mappingId),
            eq(userClusterAccountMappings.userId, value.userId),
            eq(userClusterAccountMappings.status, "approved"),
          ),
        )
        .for("update");
      if (
        !row ||
        row.mapping.revokedAt ||
        currentMapping(row.mapping, new Date()).status !== "approved"
      ) {
        throw new AppError(ErrorCode.NOT_FOUND, "Approved account mapping not found", 404);
      }
      if (!row.enabled) {
        throw new AppError(ErrorCode.VALIDATION_ERROR, "Execution account disabled", 409, {
          reason: "EXECUTION_ACCOUNT_DISABLED",
        });
      }
      await tx
        .update(userClusterAccountMappings)
        .set({ isDefault: false })
        .where(eq(userClusterAccountMappings.userId, value.userId));
      await tx
        .update(userClusterAccountMappings)
        .set({ isDefault: true })
        .where(eq(userClusterAccountMappings.id, mappingId));
    });
    await writeAudit(db, {
      actor: value.userId,
      action: "sandbox.account-mapping.default",
      target: mappingId,
    });
    return c.json({ success: true, data: { id: mappingId, isDefault: true } });
  });

  r.get("/sandbox/accounts", async (c) => {
    const value = principal(c);
    const providerIds = providerReadScope(c, value);
    const rows =
      providerIds !== null
        ? await db
            .select()
            .from(clusterExecutionAccounts)
            .where(inArray(clusterExecutionAccounts.providerOrgId, providerIds))
        : await db.select().from(clusterExecutionAccounts);
    const manageable = new Set(value.orgIds.filter((id) => isProviderAdmin(value, id)));
    if (isPlatform(value)) {
      const organizations = await db.select({ orgId: orgs.id }).from(orgs);
      for (const row of organizations) manageable.add(row.orgId);
    }
    return c.json({
      success: true,
      data: rows,
      manageableProviderOrgIds: [...manageable].filter(
        (id) => providerIds === null || providerIds.includes(id),
      ),
    });
  });

  r.post("/sandbox/accounts", async (c) => {
    const value = principal(c);
    const body = AccountBodySchema.parse(await c.req.json());
    assertAccountManager(value, body.providerOrgId);
    const [agent] = await db
      .select({ providerOrgId: agents.providerOrgId, schedulerType: agents.schedulerType })
      .from(agents)
      .where(eq(agents.agentId, body.agentId))
      .limit(1);
    if (!agent || agent.providerOrgId !== body.providerOrgId) {
      throw new AppError(ErrorCode.VALIDATION_ERROR, "Agent does not belong to provider", 400);
    }
    if ((agent.schedulerType === "kubernetes") !== (body.backendType === "kubernetes")) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        "Execution account backend does not match scheduler",
        400,
      );
    }
    const [created] = await db
      .insert(clusterExecutionAccounts)
      .values(
        body.backendType === "unix"
          ? {
              ...body,
              schedulerAccount: body.schedulerAccount ?? null,
              createdBy: value.userId,
            }
          : { ...body, createdBy: value.userId },
      )
      .onConflictDoNothing()
      .returning();
    if (!created) {
      throw new AppError(ErrorCode.VALIDATION_ERROR, "该接入代理上已登记相同执行身份", 409, {
        reason: "EXECUTION_IDENTITY_REGISTERED",
      });
    }
    await writeAudit(db, {
      actor: value.userId,
      action: "sandbox.execution-account.create",
      target: created.id,
      diff: { after: { displayName: created.displayName } },
    });
    return c.json({ success: true, data: created }, 201);
  });

  r.patch("/sandbox/accounts/:id/status", async (c) => {
    const value = principal(c);
    const id = z.string().uuid().parse(c.req.param("id"));
    const body = z.strictObject({ enabled: z.boolean() }).parse(await c.req.json());
    const account = await loadAccount(db, id);
    assertAccountManager(value, account.providerOrgId);
    const updated = await db.transaction(async (tx) => {
      const [changed] = await tx
        .update(clusterExecutionAccounts)
        .set({ enabled: body.enabled, updatedAt: sql`now()` })
        .where(eq(clusterExecutionAccounts.id, id))
        .returning();
      if (!body.enabled) {
        await tx
          .update(userClusterAccountMappings)
          .set({ isDefault: false })
          .where(
            and(
              eq(userClusterAccountMappings.accountId, id),
              eq(userClusterAccountMappings.isDefault, true),
            ),
          );
      }
      return changed;
    });
    await writeAudit(db, {
      actor: value.userId,
      action: "sandbox.execution-account.status",
      target: id,
      diff: { before: { enabled: account.enabled }, after: body },
    });
    return c.json({ success: true, data: updated });
  });

  r.patch("/sandbox/accounts/:id/allowed-queues", async (c) => {
    const value = principal(c);
    const accountId = z.string().uuid().parse(c.req.param("id"));
    const body = AllowedQueuesBodySchema.parse(await c.req.json());
    const account = await loadAccount(db, accountId);
    assertAccountManager(value, account.providerOrgId);
    const [updated] = await db
      .update(clusterExecutionAccounts)
      .set({ allowedQueues: body.allowedQueues, updatedAt: sql`now()` })
      .where(eq(clusterExecutionAccounts.id, account.id))
      .returning();
    if (!updated) {
      throw new AppError(ErrorCode.NOT_FOUND, "Execution account not found", 404);
    }
    await writeAudit(db, {
      actor: value.userId,
      action: "sandbox.execution-account.allowed-queues.update",
      target: account.id,
      diff: {
        before: { displayName: account.displayName, allowedQueues: account.allowedQueues },
        after: { displayName: updated.displayName, allowedQueues: updated.allowedQueues },
      },
    });
    return c.json({ success: true, data: updated });
  });

  r.get("/sandbox/account-mapping-review-queue", async (c) => {
    const value = principal(c);
    const providerIds = providerReadScope(c, value);
    const rows = await db
      .select({
        mapping: userClusterAccountMappings,
        account: clusterExecutionAccounts,
        applicant: { id: users.id, displayName: users.displayName, email: users.email },
        siteName: agents.siteName,
      })
      .from(userClusterAccountMappings)
      .innerJoin(
        clusterExecutionAccounts,
        eq(userClusterAccountMappings.accountId, clusterExecutionAccounts.id),
      )
      .leftJoin(users, eq(userClusterAccountMappings.userId, users.id))
      .leftJoin(
        agents,
        and(
          eq(clusterExecutionAccounts.agentId, agents.agentId),
          eq(clusterExecutionAccounts.providerOrgId, agents.providerOrgId),
        ),
      )
      .where(
        and(
          c.req.query("includeReviewed") === "true"
            ? undefined
            : eq(userClusterAccountMappings.status, "pending"),
          providerIds === null
            ? undefined
            : inArray(clusterExecutionAccounts.providerOrgId, providerIds),
        ),
      )
      .orderBy(desc(userClusterAccountMappings.requestedAt), userClusterAccountMappings.id);
    const now = new Date();
    const data = rows.map((row) => {
      const mapping = currentMapping(row.mapping, now);
      const canManage = isProviderAdmin(value, row.account.providerOrgId) || isPlatform(value);
      return {
        ...row,
        mapping,
        canReview: canManage && mapping.status === "pending",
        canRevoke: canManage && mapping.status === "approved" && !mapping.revokedAt,
      };
    });
    return c.json({ success: true, data });
  });

  r.patch("/sandbox/account-mappings/:id", async (c) => {
    const value = principal(c);
    const mappingId = z.string().uuid().parse(c.req.param("id"));
    const body = MappingDecisionSchema.parse(await c.req.json());
    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .select({ mapping: userClusterAccountMappings, account: clusterExecutionAccounts })
        .from(userClusterAccountMappings)
        .innerJoin(
          clusterExecutionAccounts,
          eq(userClusterAccountMappings.accountId, clusterExecutionAccounts.id),
        )
        .where(eq(userClusterAccountMappings.id, mappingId))
        .for("update")
        .limit(1);
      if (!row) throw new AppError(ErrorCode.NOT_FOUND, "Account mapping not found", 404);
      const { mapping, account } = row;
      assertAccountManager(value, account.providerOrgId);
      const now = new Date();
      const revoked = body.status === "revoked";
      const expectedStatus = revoked ? "approved" : "pending";
      if (
        mapping.status !== expectedStatus ||
        mapping.requestedAt.getTime() !== Date.parse(body.expectedRequestedAt) ||
        mapping.revokedAt ||
        (revoked && mapping.expiresAt && mapping.expiresAt <= now)
      ) {
        throw new AppError(ErrorCode.VALIDATION_ERROR, "Account mapping changed", 409, {
          reason: "ACCOUNT_MAPPING_CHANGED",
        });
      }
      if (body.status === "approved") {
        if (!account.enabled || account.sharedService) {
          throw new AppError(ErrorCode.VALIDATION_ERROR, "Execution account unavailable", 409);
        }
        if (body.expiresAt && body.expiresAt <= now) {
          throw new AppError(ErrorCode.VALIDATION_ERROR, "Approval must expire in the future", 400);
        }
      }
      const [reviewed] = await tx
        .update(userClusterAccountMappings)
        .set({
          status: body.status,
          reviewedAt: now,
          reviewedBy: value.userId,
          expiresAt: body.status === "approved" ? (body.expiresAt ?? null) : null,
          revokedAt: revoked ? now : null,
          isDefault: false,
        })
        .where(eq(userClusterAccountMappings.id, mappingId))
        .returning();
      if (!reviewed) throw new AppError(ErrorCode.NOT_FOUND, "Account mapping not found", 404);
      await writeAudit(tx, {
        actor: value.userId,
        action: `sandbox.account-mapping.${body.status}`,
        target: mappingId,
        diff: {
          before: { status: mapping.status, requestedAt: mapping.requestedAt },
          after: { status: reviewed.status, expiresAt: reviewed.expiresAt },
        },
      });
      // A renewal reuses the mapping row. Notify once per request and decision.
      await enqueueNotification(
        tx,
        {
          userId: reviewed.userId,
          orgId: account.providerOrgId,
          eventKey: `execution-account:${reviewed.id}:${reviewed.requestedAt.getTime()}:${reviewed.status}`,
          kind: `execution-account.${reviewed.status}`,
          message: account.displayName,
        },
        { inboxOnly: true },
      );
      return reviewed;
    });
    return c.json({ success: true, data: updated });
  });

  r.put("/sandbox/account-delegations/:providerOrgId", async (c) => {
    const value = principal(c);
    const providerOrgId = z.string().uuid().parse(c.req.param("providerOrgId"));
    if (!isProviderAdmin(value, providerOrgId)) {
      throw new AppError(ErrorCode.FORBIDDEN, "Provider admin required", 403);
    }
    const body = DelegationSchema.parse(await c.req.json());
    const [updated] = await db
      .insert(accountAssignmentDelegations)
      .values({ providerOrgId, delegated: body.delegated, updatedBy: value.userId })
      .onConflictDoUpdate({
        target: accountAssignmentDelegations.providerOrgId,
        set: { delegated: body.delegated, updatedBy: value.userId, updatedAt: sql`now()` },
      })
      .returning();
    await writeAudit(db, {
      actor: value.userId,
      action: "sandbox.account-delegation.update",
      target: providerOrgId,
      diff: { after: { delegated: body.delegated } },
    });
    return c.json({ success: true, data: updated });
  });

  return r;
}
