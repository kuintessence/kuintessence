import {
  federationInputImports,
  federationResultImports,
  netdriveFiles,
  netdriveTransferLog,
  netdriveUploadReservations,
  type PgDb,
  type PgTransaction,
  storageQuotaGrants,
  storageQuotaPolicies,
  storageQuotaRequests,
  users,
} from "@kuintessence/db";
import {
  AppError,
  type CloudStorageOverview,
  ErrorCode,
  type QuotaPeriod,
  quotaRequestImpact,
  type StorageQuotaGrantCreate,
  type StorageQuotaPolicyInput,
  type StorageQuotaRequestCreate,
  type StorageQuotaRequestDecision,
  type StorageQuotaSummary,
  type StorageScope,
} from "@kuintessence/shared";
import {
  and,
  desc,
  eq,
  exists,
  getTableColumns,
  gt,
  inArray,
  isNull,
  lte,
  or,
  sql,
} from "drizzle-orm";

import { enqueueNotification } from "./notifications";

async function notifyQuotaDecision(
  tx: PgTransaction,
  request: typeof storageQuotaRequests.$inferSelect,
) {
  if (request.scope !== "cloud" || request.scopeId !== "global") return;
  const gigabytes = request.requestedQuotaBytes / 1024 ** 3;
  await enqueueNotification(
    tx,
    {
      userId: request.userId,
      orgId: null,
      eventKey: `cloud-quota:${request.id}:${request.status}`,
      kind: `cloud-quota.${request.status}`,
      message: Number.isInteger(gigabytes)
        ? `${gigabytes} GiB`
        : `${request.requestedQuotaBytes} B`,
    },
    { inboxOnly: true },
  );
}

function quotaPeriod(grant: typeof storageQuotaGrants.$inferSelect): QuotaPeriod {
  return { quotaBytes: grant.quotaBytes, expiresAt: grant.expiresAt?.toISOString() ?? null };
}

const DEFAULT_CLOUD_QUOTA_BYTES = 50 * 1024 * 1024 * 1024;
const METERING_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

interface EffectivePolicy {
  defaultQuotaBytes: number;
  maxQuotaBytes: number | null;
  requestMode: "auto" | "manual" | "disabled";
  autoApproveLimitBytes: number | null;
}

export type StorageQuotaTransaction = Parameters<Parameters<PgDb["transaction"]>[0]>[0];

/** Shared by regular cloud commits and federation reservations/publication. */
export async function lockCloudWrites(
  tx: Pick<StorageQuotaTransaction, "execute">,
  userId: string,
) {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${"cloud-storage:"} || ${userId}, 0))`,
  );
}

function lockQuota(tx: PgTransaction, userId: string, scope: string, scopeId: string) {
  return tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify(["storage-quota-request", userId, scope, scopeId])}, 0))`,
  );
}

export class StorageQuotaService {
  constructor(
    private readonly db: Pick<PgDb, "select" | "insert" | "update" | "transaction">,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private pendingUploads(userId: string) {
    const holds = netdriveUploadReservations;
    return this.db
      .select({ path: holds.path, size: sql<number>`max(${holds.size})`.as("pending_size") })
      .from(holds)
      .where(and(eq(holds.ownerId, userId), gt(holds.expiresAt, this.now())))
      .groupBy(holds.path)
      .as("pending_uploads");
  }

  async getSummary(
    userId: string,
    scope: StorageScope = "cloud",
    scopeId = "global",
  ): Promise<StorageQuotaSummary> {
    const capacity = await this.getCapacity(userId, scope, scopeId);
    const metering =
      scope === "cloud"
        ? await this.getCloudMetering(userId)
        : { uploadedBytes30d: 0, downloadedBytes30d: 0, storedByteHours30d: 0 };
    return { ...capacity, ...metering };
  }

  // An upload needs the current billable bytes, not a scan of 30 days of file history.
  private async getCapacity(userId: string, scope: StorageScope, scopeId: string) {
    const policy = await this.getEffectivePolicy(scope, scopeId);
    const grants = await this.activeGrants(scope, scopeId, [userId]);
    const activeGrant = grants[0];
    const quotaBytes = Math.max(policy.defaultQuotaBytes, activeGrant?.quotaBytes ?? 0);
    const [reservation] =
      scope === "cloud"
        ? await this.db
            .select({
              bytes: sql<number>`coalesce(sum(${federationResultImports.reservedBytes}), 0)`,
            })
            .from(federationResultImports)
            .where(eq(federationResultImports.requestedBy, userId))
        : [];
    const [inputs] =
      scope === "cloud"
        ? await this.db
            .select({
              bytes: sql<number>`coalesce(sum(${federationInputImports.reservedBytes}), 0)`,
            })
            .from(federationInputImports)
            .where(eq(federationInputImports.ownerId, userId))
        : [];
    const pending = this.pendingUploads(userId);
    const [uploads] =
      scope === "cloud"
        ? await this.db
            .select({
              bytes: sql<number>`coalesce(sum(greatest(${pending.size} - coalesce(${netdriveFiles.size}, 0), 0)), 0)`,
            })
            .from(pending)
            .leftJoin(
              netdriveFiles,
              and(
                eq(netdriveFiles.ownerId, userId),
                eq(netdriveFiles.path, pending.path),
                isNull(netdriveFiles.deletedAt),
              ),
            )
        : [];
    const reservedBytes =
      Number(reservation?.bytes ?? 0) + Number(inputs?.bytes ?? 0) + Number(uploads?.bytes ?? 0);
    const usage =
      scope === "cloud" ? await this.getCloudUsage(userId) : { usedBytes: 0, fileCount: 0 };
    return {
      scope,
      scopeId,
      ...usage,
      quotaBytes,
      reservedBytes,
      availableBytes: Math.max(0, quotaBytes - usage.usedBytes - reservedBytes),
      usagePercent:
        quotaBytes === 0 ? (usage.usedBytes > 0 ? 100 : 0) : (usage.usedBytes / quotaBytes) * 100,
      policy,
      activePeriods: grants.map(quotaPeriod),
      activeGrant: activeGrant
        ? {
            quotaBytes: activeGrant.quotaBytes,
            expiresAt: activeGrant.expiresAt?.toISOString() ?? null,
            source: activeGrant.source,
          }
        : null,
    };
  }

  async assertCloudWriteAllowed(userId: string, path: string, size: number): Promise<void> {
    await this.assertCloudWritesAllowed(userId, [{ path, size }]);
  }

  /** Call under lockCloudWrites when committing or reserving capacity. */
  async assertCloudWritesAllowed(
    userId: string,
    writes: ReadonlyArray<{ path: string; size: number }>,
    additionalReservationBytes = 0,
  ): Promise<void> {
    const requestedBytes = writes.reduce(
      (sum, file) => sum + file.size,
      additionalReservationBytes,
    );
    if (
      !Number.isSafeInteger(additionalReservationBytes) ||
      additionalReservationBytes < 0 ||
      writes.some((file) => !Number.isSafeInteger(file.size) || file.size < 0) ||
      !Number.isSafeInteger(requestedBytes) ||
      new Set(writes.map((file) => file.path)).size !== writes.length
    )
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        "Invalid cloud write sizes or duplicate paths",
        400,
      );
    const summary = await this.getCapacity(userId, "cloud", "global");
    let delta = additionalReservationBytes;
    if (writes.length) {
      const paths = writes.map((file) => file.path);
      const current = await this.db
        .select({ path: netdriveFiles.path, size: netdriveFiles.size })
        .from(netdriveFiles)
        .where(
          and(
            eq(netdriveFiles.ownerId, userId),
            inArray(netdriveFiles.path, paths),
            isNull(netdriveFiles.deletedAt),
          ),
        );
      const pending = this.pendingUploads(userId);
      const held = await this.db.select().from(pending).where(inArray(pending.path, paths));
      const sizes = new Map(current.map((file) => [file.path, file.size]));
      const reservations = new Map(held.map((file) => [file.path, Number(file.size)]));
      for (const file of writes) {
        // Concurrent uploads to one logical path can only publish one live file.
        const floor = reservations.get(file.path) ?? 0;
        delta += Math.max(floor, file.size) - Math.max(floor, sizes.get(file.path) ?? 0);
      }
    }
    const projectedBytes = summary.usedBytes + (summary.reservedBytes ?? 0) + delta;
    if (projectedBytes <= summary.quotaBytes) return;
    throw new AppError(
      ErrorCode.STORAGE_QUOTA_EXCEEDED,
      "云存储空间不足，请清理文件或申请更高配额",
      413,
      {
        usedBytes: summary.usedBytes,
        reservedBytes: summary.reservedBytes,
        quotaBytes: summary.quotaBytes,
        requestedWriteBytes: requestedBytes,
        projectedBytes,
        canRequestIncrease:
          summary.policy.requestMode !== "disabled" &&
          (summary.policy.maxQuotaBytes === null ||
            summary.policy.maxQuotaBytes > summary.quotaBytes),
      },
    );
  }

  async createRequest(userId: string, input: StorageQuotaRequestCreate) {
    return this.db.transaction(async (tx) => {
      const service = new StorageQuotaService(tx, this.now);
      await lockQuota(tx, userId, input.scope, input.scopeId);
      const policy = await service.getEffectivePolicy(input.scope, input.scopeId);
      if (policy.requestMode === "disabled") {
        throw new AppError(ErrorCode.FORBIDDEN, "当前存储范围暂不接受配额申请", 403);
      }
      if (policy.maxQuotaBytes != null && input.requestedQuotaBytes > policy.maxQuotaBytes) {
        throw new AppError(ErrorCode.VALIDATION_ERROR, "申请配额超过当前策略允许的上限", 400, {
          maxQuotaBytes: policy.maxQuotaBytes,
        });
      }
      const requestedExpiresAt = input.requestedExpiresAt
        ? new Date(input.requestedExpiresAt)
        : null;
      if (requestedExpiresAt && requestedExpiresAt <= this.now()) {
        throw new AppError(ErrorCode.VALIDATION_ERROR, "临时配额到期时间必须晚于当前时间", 400);
      }
      const [pendingRequest] = await tx
        .select({ id: storageQuotaRequests.id })
        .from(storageQuotaRequests)
        .where(
          and(
            eq(storageQuotaRequests.userId, userId),
            eq(storageQuotaRequests.scope, input.scope),
            eq(storageQuotaRequests.scopeId, input.scopeId),
            eq(storageQuotaRequests.status, "pending"),
          ),
        )
        .limit(1);
      if (pendingRequest) {
        throw new AppError(ErrorCode.VALIDATION_ERROR, "当前存储范围已有待审批的配额申请", 409, {
          requestId: pendingRequest.id,
        });
      }
      await service.validateIncrease(
        userId,
        input.scope,
        input.scopeId,
        policy,
        input.requestedQuotaBytes,
        requestedExpiresAt,
      );
      const autoApproved =
        policy.requestMode === "auto" &&
        (policy.autoApproveLimitBytes == null ||
          input.requestedQuotaBytes <= policy.autoApproveLimitBytes);
      const timestamp = this.now();
      const [request] = await tx
        .insert(storageQuotaRequests)
        .values({
          userId,
          scope: input.scope,
          scopeId: input.scopeId,
          requestedQuotaBytes: input.requestedQuotaBytes,
          requestedExpiresAt,
          reason: input.reason,
          status: autoApproved ? "approved" : "pending",
          decidedBy: autoApproved ? userId : null,
          decisionNote: autoApproved ? "根据配额策略自动批准" : null,
          decidedAt: autoApproved ? timestamp : null,
          createdAt: timestamp,
          updatedAt: timestamp,
        })
        .returning();
      if (!request) {
        throw new AppError(ErrorCode.INTERNAL_ERROR, "Failed to create storage quota request", 500);
      }
      if (autoApproved) {
        await service.createGrantRow({
          userId,
          scope: input.scope,
          scopeId: input.scopeId,
          quotaBytes: input.requestedQuotaBytes,
          expiresAt: requestedExpiresAt,
          source: "auto",
          requestId: request.id,
          grantedBy: userId,
          note: "根据配额策略自动批准",
        });
        await notifyQuotaDecision(tx, request);
      }
      return request;
    });
  }

  async withdrawRequest(userId: string, requestId: string) {
    // The conditional update serializes with the row lock taken by decideRequest.
    const own = and(
      eq(storageQuotaRequests.id, requestId),
      eq(storageQuotaRequests.userId, userId),
    );
    const now = this.now();
    const [request] = await this.db
      .update(storageQuotaRequests)
      .set({ status: "cancelled", updatedAt: now, decidedAt: now, decidedBy: userId })
      .where(and(own, eq(storageQuotaRequests.status, "pending")))
      .returning();
    if (request) return request;
    const [current] = await this.db
      .select({ status: storageQuotaRequests.status })
      .from(storageQuotaRequests)
      .where(own)
      .limit(1);
    if (!current) throw new AppError(ErrorCode.NOT_FOUND, "Storage quota request not found", 404);
    throw new AppError(
      ErrorCode.VALIDATION_ERROR,
      "Storage quota request is no longer pending",
      409,
    );
  }

  // Decisions stay immutable. A reviewer can grant a different expiry than
  // the applicant requested, so report expiry from the linked grant.
  private expiredGrant() {
    return exists(
      this.db
        .select({ id: storageQuotaGrants.id })
        .from(storageQuotaGrants)
        .where(
          and(
            eq(storageQuotaGrants.requestId, storageQuotaRequests.id),
            eq(storageQuotaGrants.userId, storageQuotaRequests.userId),
            eq(storageQuotaGrants.scope, storageQuotaRequests.scope),
            eq(storageQuotaGrants.scopeId, storageQuotaRequests.scopeId),
            isNull(storageQuotaGrants.revokedAt),
            lte(storageQuotaGrants.expiresAt, this.now()),
          ),
        ),
    ).mapWith(Boolean);
  }

  async listUserRequests(userId: string) {
    return this.db
      .select({ ...getTableColumns(storageQuotaRequests), grantExpired: this.expiredGrant() })
      .from(storageQuotaRequests)
      .where(eq(storageQuotaRequests.userId, userId))
      .orderBy(desc(storageQuotaRequests.createdAt));
  }

  async listRequests(scope: StorageScope, scopeId: string) {
    const requests = await this.db
      .select({
        ...getTableColumns(storageQuotaRequests),
        grantExpired: this.expiredGrant(),
        userDisplayName: users.displayName,
        userEmail: users.email,
      })
      .from(storageQuotaRequests)
      .leftJoin(users, eq(users.id, storageQuotaRequests.userId))
      .where(and(eq(storageQuotaRequests.scope, scope), eq(storageQuotaRequests.scopeId, scopeId)))
      .orderBy(desc(storageQuotaRequests.createdAt));
    if (!requests.length) return requests;
    const requestUsers = [...new Set(requests.map((request) => request.userId))];
    const policy = await this.getEffectivePolicy(scope, scopeId);
    const periods = new Map<string, QuotaPeriod[]>();
    for (const grant of await this.activeGrants(scope, scopeId, requestUsers)) {
      const userPeriods = periods.get(grant.userId) ?? [];
      userPeriods.push(quotaPeriod(grant));
      periods.set(grant.userId, userPeriods);
    }
    return requests.map((request) => {
      const impact = quotaRequestImpact(
        policy.defaultQuotaBytes,
        periods.get(request.userId) ?? [],
        request.requestedQuotaBytes,
        request.requestedExpiresAt?.toISOString() ?? null,
      );
      // A past decision may have expired or been superseded. Report today's
      // effective quota separately from the amount in the original request.
      return {
        ...request,
        currentQuotaBytes: impact.currentBytes,
        ...(request.status === "pending" ? { impact } : {}),
      };
    });
  }

  async getRequest(requestId: string) {
    const [request] = await this.db
      .select()
      .from(storageQuotaRequests)
      .where(eq(storageQuotaRequests.id, requestId))
      .limit(1);
    return request ?? null;
  }

  async decideRequest(requestId: string, actorUserId: string, input: StorageQuotaRequestDecision) {
    return this.db.transaction(async (tx) => {
      const service = new StorageQuotaService(tx, this.now);
      const [request] = await tx
        .select()
        .from(storageQuotaRequests)
        .where(eq(storageQuotaRequests.id, requestId))
        .limit(1)
        .for("update");
      if (!request) {
        throw new AppError(ErrorCode.NOT_FOUND, "Storage quota request not found", 404);
      }
      if (request.status !== "pending") {
        throw new AppError(ErrorCode.VALIDATION_ERROR, "该配额申请已经处理", 409);
      }
      await lockQuota(tx, request.userId, request.scope, request.scopeId);
      const policy = await service.getEffectivePolicy(
        request.scope as StorageScope,
        request.scopeId,
      );
      if (
        input.decision === "approved" &&
        policy.maxQuotaBytes != null &&
        request.requestedQuotaBytes > policy.maxQuotaBytes
      ) {
        throw new AppError(ErrorCode.VALIDATION_ERROR, "申请配额已超过当前策略上限", 409, {
          maxQuotaBytes: policy.maxQuotaBytes,
        });
      }
      const expiresAt = input.expiresAt ? new Date(input.expiresAt) : request.requestedExpiresAt;
      if (input.decision === "approved" && expiresAt && expiresAt <= this.now()) {
        throw new AppError(ErrorCode.VALIDATION_ERROR, "临时配额到期时间必须晚于当前时间", 400);
      }
      const impact = await service.validateIncrease(
        request.userId,
        request.scope as StorageScope,
        request.scopeId,
        policy,
        request.requestedQuotaBytes,
        expiresAt,
        input.decision === "approved",
      );
      const timestamp = this.now();
      const [updated] = await tx
        .update(storageQuotaRequests)
        .set({
          status: input.decision,
          decidedBy: actorUserId,
          decisionNote: input.note,
          decidedAt: timestamp,
          updatedAt: timestamp,
        })
        .where(eq(storageQuotaRequests.id, requestId))
        .returning();
      if (input.decision === "approved") {
        await service.createGrantRow({
          userId: request.userId,
          scope: request.scope as StorageScope,
          scopeId: request.scopeId,
          quotaBytes: request.requestedQuotaBytes,
          expiresAt,
          source: "request",
          requestId,
          grantedBy: actorUserId,
          note: input.note,
        });
      }
      if (updated) await notifyQuotaDecision(tx, updated);
      return updated && { ...updated, previousQuotaBytes: impact.currentBytes };
    });
  }

  async upsertPolicy(actorUserId: string, input: StorageQuotaPolicyInput) {
    const timestamp = this.now();
    const [row] = await this.db
      .insert(storageQuotaPolicies)
      .values({
        ...input,
        providerOrgId: input.providerOrgId ?? null,
        maxQuotaBytes: input.maxQuotaBytes ?? null,
        autoApproveLimitBytes: input.autoApproveLimitBytes ?? null,
        updatedBy: actorUserId,
        createdAt: timestamp,
        updatedAt: timestamp,
      })
      .onConflictDoUpdate({
        target: [storageQuotaPolicies.scope, storageQuotaPolicies.scopeId],
        set: {
          providerOrgId: input.providerOrgId ?? null,
          defaultQuotaBytes: input.defaultQuotaBytes,
          maxQuotaBytes: input.maxQuotaBytes ?? null,
          requestMode: input.requestMode,
          autoApproveLimitBytes: input.autoApproveLimitBytes ?? null,
          enabled: input.enabled,
          updatedBy: actorUserId,
          updatedAt: timestamp,
        },
      })
      .returning();
    return row;
  }

  async getPolicy(scope: StorageScope, scopeId: string) {
    const [row] = await this.db
      .select()
      .from(storageQuotaPolicies)
      .where(and(eq(storageQuotaPolicies.scope, scope), eq(storageQuotaPolicies.scopeId, scopeId)))
      .limit(1);
    return row ?? null;
  }

  async cloudGrantContext(userId: string) {
    const { defaultQuotaBytes, maxQuotaBytes } = await this.getEffectivePolicy("cloud", "global");
    const grants = await this.activeGrants("cloud", "global", [userId]);
    return { defaultQuotaBytes, maxQuotaBytes, activePeriods: grants.map(quotaPeriod) };
  }

  async createGrant(actorUserId: string, input: StorageQuotaGrantCreate) {
    return this.db.transaction(async (tx) => {
      await lockQuota(tx, input.userId, input.scope, input.scopeId);
      return new StorageQuotaService(tx, this.now).grantUnderLock(actorUserId, input);
    });
  }

  private async grantUnderLock(actorUserId: string, input: StorageQuotaGrantCreate) {
    const [targetUser] = await this.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, input.userId))
      .limit(1);
    if (!targetUser) {
      throw new AppError(ErrorCode.NOT_FOUND, "目标用户不存在", 404);
    }
    const policy = await this.getEffectivePolicy(input.scope, input.scopeId);
    if (policy.maxQuotaBytes != null && input.quotaBytes > policy.maxQuotaBytes) {
      throw new AppError(ErrorCode.VALIDATION_ERROR, "分配配额超过策略上限", 400);
    }
    const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;
    if (expiresAt && expiresAt <= this.now()) {
      throw new AppError(ErrorCode.VALIDATION_ERROR, "临时配额到期时间必须晚于当前时间", 400);
    }
    if (input.scope === "cloud") {
      await this.validateIncrease(
        input.userId,
        input.scope,
        input.scopeId,
        policy,
        input.quotaBytes,
        expiresAt,
      );
    }
    return this.createGrantRow({
      userId: input.userId,
      scope: input.scope,
      scopeId: input.scopeId,
      quotaBytes: input.quotaBytes,
      expiresAt,
      source: input.expiresAt ? "temporary" : "manual",
      requestId: null,
      grantedBy: actorUserId,
      note: input.note,
    });
  }

  async getCloudOverview(): Promise<CloudStorageOverview> {
    const now = this.now();
    const windowStart = new Date(now.getTime() - METERING_WINDOW_MS);
    const [objects] = await this.db
      .select({
        usedBytes: sql<number>`coalesce(sum(${netdriveFiles.size}), 0)`,
        fileCount: sql<number>`count(*)`,
      })
      .from(netdriveFiles)
      .where(isNull(netdriveFiles.deletedAt));
    const transfers = await this.db
      .select({
        direction: netdriveTransferLog.direction,
        bytes: sql<number>`coalesce(sum(${netdriveTransferLog.bytes}), 0)`,
      })
      .from(netdriveTransferLog)
      .where(gt(netdriveTransferLog.occurredAt, windowStart))
      .groupBy(netdriveTransferLog.direction);
    const lifecycleRows = await this.db
      .select({
        size: netdriveFiles.size,
        createdAt: netdriveFiles.createdAt,
        deletedAt: netdriveFiles.deletedAt,
      })
      .from(netdriveFiles)
      .where(or(isNull(netdriveFiles.deletedAt), gt(netdriveFiles.deletedAt, windowStart)));
    const [grantAggregate] = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(storageQuotaGrants)
      .where(
        and(
          eq(storageQuotaGrants.scope, "cloud"),
          eq(storageQuotaGrants.scopeId, "global"),
          lte(storageQuotaGrants.startsAt, now),
          isNull(storageQuotaGrants.revokedAt),
          or(isNull(storageQuotaGrants.expiresAt), gt(storageQuotaGrants.expiresAt, now)),
        ),
      );
    const [requestAggregate] = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(storageQuotaRequests)
      .where(
        and(
          eq(storageQuotaRequests.scope, "cloud"),
          eq(storageQuotaRequests.scopeId, "global"),
          eq(storageQuotaRequests.status, "pending"),
        ),
      );
    const storedByteHours30d = lifecycleRows.reduce((total, row) => {
      const start = Math.max(windowStart.getTime(), row.createdAt.getTime());
      const end = Math.min(now.getTime(), row.deletedAt?.getTime() ?? now.getTime());
      return total + row.size * (Math.max(0, end - start) / 3_600_000);
    }, 0);
    const byDirection = new Map(transfers.map((row) => [row.direction, Number(row.bytes)]));
    return {
      usedBytes: Number(objects?.usedBytes ?? 0),
      fileCount: Number(objects?.fileCount ?? 0),
      uploadedBytes30d: byDirection.get("upload") ?? 0,
      downloadedBytes30d: byDirection.get("download") ?? 0,
      storedByteHours30d,
      activeGrantCount: Number(grantAggregate?.count ?? 0),
      pendingRequestCount: Number(requestAggregate?.count ?? 0),
    };
  }

  private async getEffectivePolicy(scope: StorageScope, scopeId: string): Promise<EffectivePolicy> {
    const row = await this.getPolicy(scope, scopeId);
    if (!row?.enabled) {
      return {
        defaultQuotaBytes: scope === "cloud" ? DEFAULT_CLOUD_QUOTA_BYTES : 0,
        maxQuotaBytes: null,
        requestMode: "manual",
        autoApproveLimitBytes: null,
      };
    }
    return {
      defaultQuotaBytes: row.defaultQuotaBytes,
      maxQuotaBytes: row.maxQuotaBytes,
      requestMode: row.requestMode as EffectivePolicy["requestMode"],
      autoApproveLimitBytes: row.autoApproveLimitBytes,
    };
  }

  private async validateIncrease(
    userId: string,
    scope: StorageScope,
    scopeId: string,
    policy: EffectivePolicy,
    requestedBytes: number,
    expiresAt: Date | null,
    requireIncrease = true,
  ) {
    const grants = await this.activeGrants(scope, scopeId, [userId]);
    const impact = quotaRequestImpact(
      policy.defaultQuotaBytes,
      grants.map(quotaPeriod),
      requestedBytes,
      expiresAt?.toISOString() ?? null,
    );
    if (requireIncrease && impact.redundant) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        "申请期间已有足够的总配额，批准后空间不会增加",
        400,
        { reason: "QUOTA_ALREADY_COVERED", currentBytes: impact.currentBytes },
      );
    }
    return impact;
  }

  private async activeGrants(scope: StorageScope, scopeId: string, userIds: string[]) {
    const now = this.now();
    return this.db
      .select()
      .from(storageQuotaGrants)
      .where(
        and(
          inArray(storageQuotaGrants.userId, userIds),
          eq(storageQuotaGrants.scope, scope),
          eq(storageQuotaGrants.scopeId, scopeId),
          lte(storageQuotaGrants.startsAt, now),
          isNull(storageQuotaGrants.revokedAt),
          or(isNull(storageQuotaGrants.expiresAt), gt(storageQuotaGrants.expiresAt, now)),
        ),
      )
      .orderBy(desc(storageQuotaGrants.quotaBytes), desc(storageQuotaGrants.createdAt));
  }

  private async getCloudUsage(userId: string) {
    const [aggregate] = await this.db
      .select({
        usedBytes: sql<number>`coalesce(sum(${netdriveFiles.size}), 0)`,
        fileCount: sql<number>`count(*)`,
      })
      .from(netdriveFiles)
      .where(and(eq(netdriveFiles.ownerId, userId), isNull(netdriveFiles.deletedAt)));
    return {
      usedBytes: Number(aggregate?.usedBytes ?? 0),
      fileCount: Number(aggregate?.fileCount ?? 0),
    };
  }

  private async getCloudMetering(userId: string) {
    const windowStart = new Date(this.now().getTime() - METERING_WINDOW_MS);
    const transfers = await this.db
      .select({
        direction: netdriveTransferLog.direction,
        bytes: sql<number>`coalesce(sum(${netdriveTransferLog.bytes}), 0)`,
      })
      .from(netdriveTransferLog)
      .where(
        and(
          eq(netdriveTransferLog.actorId, userId),
          gt(netdriveTransferLog.occurredAt, windowStart),
        ),
      )
      .groupBy(netdriveTransferLog.direction);
    const lifecycleRows = await this.db
      .select({
        size: netdriveFiles.size,
        createdAt: netdriveFiles.createdAt,
        deletedAt: netdriveFiles.deletedAt,
      })
      .from(netdriveFiles)
      .where(
        and(
          eq(netdriveFiles.ownerId, userId),
          or(isNull(netdriveFiles.deletedAt), gt(netdriveFiles.deletedAt, windowStart)),
        ),
      );
    const windowEndMs = this.now().getTime();
    const storedByteHours30d = lifecycleRows.reduce((total, row) => {
      const start = Math.max(windowStart.getTime(), row.createdAt.getTime());
      const end = Math.min(windowEndMs, row.deletedAt?.getTime() ?? windowEndMs);
      return total + row.size * (Math.max(0, end - start) / 3_600_000);
    }, 0);
    const byDirection = new Map(transfers.map((row) => [row.direction, Number(row.bytes)]));
    return {
      uploadedBytes30d: byDirection.get("upload") ?? 0,
      downloadedBytes30d: byDirection.get("download") ?? 0,
      storedByteHours30d,
    };
  }

  private async createGrantRow(input: {
    userId: string;
    scope: StorageScope;
    scopeId: string;
    quotaBytes: number;
    expiresAt: Date | null;
    source: "manual" | "temporary" | "auto" | "request";
    requestId: string | null;
    grantedBy: string;
    note: string;
  }) {
    const timestamp = this.now();
    const [grant] = await this.db
      .insert(storageQuotaGrants)
      .values({ ...input, startsAt: timestamp, createdAt: timestamp })
      .returning();
    if (!grant) {
      throw new AppError(ErrorCode.INTERNAL_ERROR, "Failed to create storage quota grant", 500);
    }
    return grant;
  }
}
