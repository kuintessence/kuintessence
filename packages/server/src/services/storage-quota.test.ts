import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  createPgDb,
  netdriveFiles,
  netdriveTransferLog,
  notifications,
  type PgDb,
  storageQuotaGrants,
  storageQuotaPolicies,
  storageQuotaRequests,
  users,
} from "@kuintessence/db";
import { testDatabaseUrl } from "@kuintessence/db/testing";
import { ErrorCode } from "@kuintessence/shared";
import { eq, sql } from "drizzle-orm";
import { StorageQuotaService } from "./storage-quota";

const TEST_DB_URL = testDatabaseUrl();
const USER_ID = "00000000-0000-0000-0000-00000000d401";
const ADMIN_ID = "00000000-0000-0000-0000-00000000d402";
const AUTO_SCOPE_ID = "storage-quota-auto-test";
const LIMITED_SCOPE_ID = "storage-quota-limited-test";
const NOW = new Date("2026-07-20T08:00:00.000Z");

describe("StorageQuotaService", () => {
  let db: PgDb;
  let service: StorageQuotaService;

  beforeAll(async () => {
    db = createPgDb(TEST_DB_URL, { max: 4 });
    service = new StorageQuotaService(db, () => NOW);
    await db
      .insert(users)
      .values([
        { id: USER_ID, email: "storage-quota-user@test", displayName: "quota user", role: "user" },
        {
          id: ADMIN_ID,
          email: "storage-quota-admin@test",
          displayName: "quota admin",
          role: "platform_admin",
        },
      ])
      .onConflictDoNothing();
  });

  beforeEach(async () => {
    await db.delete(storageQuotaGrants).where(eq(storageQuotaGrants.userId, USER_ID));
    await db.delete(storageQuotaRequests).where(eq(storageQuotaRequests.userId, USER_ID));
    await db.delete(storageQuotaPolicies).where(eq(storageQuotaPolicies.scopeId, AUTO_SCOPE_ID));
    await db.delete(storageQuotaPolicies).where(eq(storageQuotaPolicies.scopeId, LIMITED_SCOPE_ID));
    await db.delete(netdriveTransferLog).where(eq(netdriveTransferLog.actorId, USER_ID));
    await db.delete(netdriveFiles).where(eq(netdriveFiles.ownerId, USER_ID));
  });

  afterAll(async () => {
    await db.delete(storageQuotaGrants).where(eq(storageQuotaGrants.userId, USER_ID));
    await db.delete(storageQuotaRequests).where(eq(storageQuotaRequests.userId, USER_ID));
    await db.delete(storageQuotaPolicies).where(eq(storageQuotaPolicies.scopeId, AUTO_SCOPE_ID));
    await db.delete(storageQuotaPolicies).where(eq(storageQuotaPolicies.scopeId, LIMITED_SCOPE_ID));
    await db.delete(netdriveTransferLog).where(eq(netdriveTransferLog.actorId, USER_ID));
    await db.delete(netdriveFiles).where(eq(netdriveFiles.ownerId, USER_ID));
    await db.delete(users).where(eq(users.id, USER_ID));
    await db.delete(users).where(eq(users.id, ADMIN_ID));
  });

  test("reports live object usage and 30-day transfer metering", async () => {
    const [file] = await db
      .insert(netdriveFiles)
      .values({
        ownerId: USER_ID,
        path: "research/input.dat",
        size: 4096,
        sha256: "a".repeat(64),
        storageKey: `netdrive/${USER_ID}/research/input.dat`,
        createdAt: new Date("2026-07-19T08:00:00.000Z"),
      })
      .returning();
    expect(file).toBeDefined();
    await db.insert(netdriveTransferLog).values([
      { fileId: file?.id, actorId: USER_ID, direction: "upload", bytes: 4096, occurredAt: NOW },
      { fileId: file?.id, actorId: USER_ID, direction: "download", bytes: 1024, occurredAt: NOW },
    ]);

    const summary = await service.getSummary(USER_ID);

    expect(summary.usedBytes).toBe(4096);
    expect(summary.fileCount).toBe(1);
    expect(summary.uploadedBytes30d).toBe(4096);
    expect(summary.downloadedBytes30d).toBe(1024);
    expect(summary.storedByteHours30d).toBe(4096 * 24);
    expect(summary.quotaBytes).toBe(50 * 1024 * 1024 * 1024);
  });

  test("turns an approved request into an expiry-aware quota grant", async () => {
    const request = await service.createRequest(USER_ID, {
      scope: "cloud",
      scopeId: "global",
      requestedQuotaBytes: 80 * 1024 * 1024 * 1024,
      requestedExpiresAt: "2026-08-20T08:00:00.000Z",
      reason: "temporary dataset",
    });
    expect(request.status).toBe("pending");

    await service.decideRequest(request.id, ADMIN_ID, {
      decision: "approved",
      note: "approved for project window",
    });
    const summary = await service.getSummary(USER_ID);

    const [receipt] = await db
      .select()
      .from(notifications)
      .where(eq(notifications.eventKey, `cloud-quota:${request.id}:approved`));
    expect(receipt).toMatchObject({
      userId: USER_ID,
      kind: "cloud-quota.approved",
      message: "80 GiB",
    });
    expect(summary.quotaBytes).toBe(80 * 1024 * 1024 * 1024);
    expect(summary.activeGrant?.source).toBe("request");
    expect(summary.activeGrant?.expiresAt).toBe("2026-08-20T08:00:00.000Z");
  });

  test("rejects covered totals but retains an increase that outlasts temporary storage", async () => {
    const gigabyte = 1024 ** 3;
    const input = {
      scope: "cloud" as const,
      scopeId: "global",
      requestedQuotaBytes: 10 * gigabyte,
      reason: "archive",
    };
    await expect(service.createRequest(USER_ID, input)).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_ERROR,
    });

    const expiresAt = "2026-08-20T08:00:00.000Z";
    await service.createGrant(ADMIN_ID, {
      userId: USER_ID,
      scope: "cloud",
      scopeId: "global",
      quotaBytes: 100 * gigabyte,
      expiresAt,
      note: "temporary workspace",
    });
    const archive = { ...input, requestedQuotaBytes: 80 * gigabyte };
    await expect(
      service.createRequest(USER_ID, { ...archive, requestedExpiresAt: expiresAt }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR });
    const request = await service.createRequest(USER_ID, archive);
    await service.decideRequest(request.id, ADMIN_ID, { decision: "approved", note: "archive" });
    expect((await service.getSummary(USER_ID)).quotaBytes).toBe(100 * gigabyte);
    const afterExpiry = new StorageQuotaService(db, () => new Date(expiresAt));
    expect((await afterExpiry.getSummary(USER_ID)).quotaBytes).toBe(80 * gigabyte);
  });

  test("rejects writes whose projected usage exceeds the effective quota", async () => {
    await expect(
      service.assertCloudWriteAllowed(USER_ID, "research/oversized.bin", 51 * 1024 * 1024 * 1024),
    ).rejects.toMatchObject({ code: ErrorCode.STORAGE_QUOTA_EXCEEDED, statusCode: 413 });
  });

  test("auto-approves within an auto policy when no additional approval cap is set", async () => {
    await service.upsertPolicy(ADMIN_ID, {
      scope: "cluster_root",
      scopeId: AUTO_SCOPE_ID,
      defaultQuotaBytes: 1024,
      maxQuotaBytes: 4096,
      requestMode: "auto",
      autoApproveLimitBytes: null,
      enabled: true,
    });

    const request = await service.createRequest(USER_ID, {
      scope: "cluster_root",
      scopeId: AUTO_SCOPE_ID,
      requestedQuotaBytes: 2048,
      reason: "scratch workspace",
    });

    const requests = await service.listRequests("cluster_root", AUTO_SCOPE_ID);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      userId: USER_ID,
      currentQuotaBytes: 2048,
      userDisplayName: "quota user",
      userEmail: "storage-quota-user@test",
    });
    expect(await service.listRequests("cluster_root", LIMITED_SCOPE_ID)).toHaveLength(0);
    expect(request.status).toBe("approved");
    expect((await service.getSummary(USER_ID, "cluster_root", AUTO_SCOPE_ID)).quotaBytes).toBe(
      2048,
    );
  });

  test("a failed grant insert rolls back automatic and manual approvals", async () => {
    const input = {
      scope: "cluster_root" as const,
      scopeId: AUTO_SCOPE_ID,
      requestedQuotaBytes: 2048,
      reason: "grant rollback",
    };
    await db.transaction(async (tx) => {
      // Fault injection stays on this connection and affects only the grant insert.
      await tx.execute(sql`create temporary table storage_quota_grants
        (like public.storage_quota_grants including all, constraint test_failure check (quota_bytes <> 2048))
        on commit drop`);
      const transactional = new StorageQuotaService(tx, () => NOW);
      const request = await transactional.createRequest(USER_ID, input);
      await expect(
        transactional.decideRequest(request.id, ADMIN_ID, { decision: "approved", note: "" }),
      ).rejects.toThrow();
      expect((await transactional.getRequest(request.id))?.status).toBe("pending");
      await transactional.decideRequest(request.id, ADMIN_ID, { decision: "rejected", note: "" });
      await transactional.upsertPolicy(ADMIN_ID, {
        scope: input.scope,
        scopeId: input.scopeId,
        defaultQuotaBytes: 1024,
        requestMode: "auto",
        enabled: true,
      });
      await expect(transactional.createRequest(USER_ID, input)).rejects.toThrow();
      expect(await transactional.listUserRequests(USER_ID)).toMatchObject([{ status: "rejected" }]);
      await tx.execute(sql`alter table pg_temp.storage_quota_grants drop constraint test_failure`);
      expect((await transactional.createRequest(USER_ID, input)).status).toBe("approved");
    });
  });

  test("concurrent overlapping manual grants only allocate once", async () => {
    const input = {
      userId: USER_ID,
      scope: "cloud" as const,
      scopeId: "global",
      quotaBytes: 70 * 1024 ** 3,
      note: "test",
    };
    const results = await Promise.allSettled([
      service.createGrant(ADMIN_ID, input),
      service.createGrant(ADMIN_ID, input),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({
      reason: { code: ErrorCode.VALIDATION_ERROR },
    });
    expect((await service.cloudGrantContext(USER_ID)).activePeriods).toEqual([
      { quotaBytes: input.quotaBytes, expiresAt: null },
    ]);
  });

  test("rejects manual grants that have already expired", async () => {
    await expect(
      service.createGrant(ADMIN_ID, {
        userId: USER_ID,
        scope: "cloud",
        scopeId: "global",
        quotaBytes: 1024,
        expiresAt: "2026-07-20T07:59:59.000Z",
        note: "expired",
      }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR });
  });

  test("only the requester may withdraw a pending request, without affecting the grant", async () => {
    const input = {
      scope: "cloud" as const,
      scopeId: "global",
      requestedQuotaBytes: 65 * 1024 ** 3,
      reason: "archive",
    };
    const request = await service.createRequest(USER_ID, input);
    await expect(service.withdrawRequest(ADMIN_ID, request.id)).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(await service.withdrawRequest(USER_ID, request.id)).toMatchObject({
      status: "cancelled",
      decidedBy: USER_ID,
    });
    await expect(
      service.decideRequest(request.id, ADMIN_ID, { decision: "approved", note: "" }),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(
      await db
        .select()
        .from(storageQuotaGrants)
        .where(eq(storageQuotaGrants.requestId, request.id)),
    ).toHaveLength(0);
    const replacement = await service.createRequest(USER_ID, input);
    const results = await Promise.allSettled([
      service.withdrawRequest(USER_ID, replacement.id),
      service.decideRequest(replacement.id, ADMIN_ID, { decision: "approved", note: "" }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({
      reason: { statusCode: 409 },
    });
    const actual = await service.getRequest(replacement.id);
    expect(
      await db
        .select()
        .from(storageQuotaGrants)
        .where(eq(storageQuotaGrants.requestId, replacement.id)),
    ).toHaveLength(actual?.status === "approved" ? 1 : 0);
  });

  test("serializes concurrent requests and concurrent decisions for the same storage scope", async () => {
    const input = {
      scope: "cloud" as const,
      scopeId: "global",
      requestedQuotaBytes: 60 * 1024 * 1024 * 1024,
      reason: "first request",
    };
    const attempts = await Promise.allSettled([
      service.createRequest(USER_ID, input),
      service.createRequest(USER_ID, input),
    ]);
    expect(attempts.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(attempts.find((r) => r.status === "rejected")).toMatchObject({
      reason: { statusCode: 409 },
    });
    const requests = await service.listUserRequests(USER_ID);
    expect(requests).toHaveLength(1);
    const id = requests[0]?.id;
    if (!id) throw new Error("Missing pending request");
    const approve = () => service.decideRequest(id, ADMIN_ID, { decision: "approved", note: "" });
    const decisions = await Promise.allSettled([approve(), approve()]);
    expect(decisions.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(decisions.find((r) => r.status === "rejected")).toMatchObject({
      reason: { statusCode: 409 },
    });
    expect(
      await db.select().from(storageQuotaGrants).where(eq(storageQuotaGrants.requestId, id)),
    ).toHaveLength(1);
  });

  test("rechecks the current policy limit before approving a pending request", async () => {
    const request = await service.createRequest(USER_ID, {
      scope: "cluster_root",
      scopeId: LIMITED_SCOPE_ID,
      requestedQuotaBytes: 4096,
      reason: "large workspace",
    });
    await service.upsertPolicy(ADMIN_ID, {
      scope: "cluster_root",
      scopeId: LIMITED_SCOPE_ID,
      defaultQuotaBytes: 1024,
      maxQuotaBytes: 2048,
      requestMode: "manual",
      autoApproveLimitBytes: null,
      enabled: true,
    });

    await expect(
      service.decideRequest(request.id, ADMIN_ID, {
        decision: "approved",
        note: "stale approval",
      }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR, statusCode: 409 });
  });

  test("rejects a manual grant for an unknown user", async () => {
    await expect(
      service.createGrant(ADMIN_ID, {
        userId: "00000000-0000-0000-0000-00000000ffff",
        scope: "cloud",
        scopeId: "global",
        quotaBytes: 1024,
        note: "unknown user",
      }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND, statusCode: 404 });
  });
});
