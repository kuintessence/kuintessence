// Test isolation: every row inserted is keyed by `OWNER_ID` so the cleanup
// step at the bottom of each test removes only this suite's data.

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  authzOutbox,
  createPgDb,
  fileTransfers,
  netdriveFiles,
  netdriveReplicas,
  netdriveTransferLog,
  netdriveUploadReservations,
  type PgDb,
  users,
  workflowRuns,
} from "@kuintessence/db";
import { testDatabaseUrl } from "@kuintessence/db/testing";
import { and, eq } from "drizzle-orm";
import * as jose from "jose";
import { AuthzService } from "../authz/service";
import { FakeMinioBackend } from "../storage/minio-client.test";
import { WorkflowExecutionJournalStore } from "../workflow/execution-journal";
import { publishGeneratedFiles } from "../workflow/generated-files";
import { NetDriveService } from "./netdrive";
import { StorageQuotaService } from "./storage-quota";
import { PgTransferSessionStore } from "./transfer-session-store";

const TEST_DB_URL = testDatabaseUrl();
const COMMIT_SECRET = "netdrive-service-test-commit-secret-please-rotate-in-prod";

// Two distinct owners so the test can assert per-owner scoping.
const OWNER_ID = "00000000-0000-0000-0000-00000000c303";
const OTHER_OWNER_ID = "00000000-0000-0000-0000-00000000c304";

async function seedUser(db: PgDb, id: string, email: string): Promise<void> {
  await db
    .insert(users)
    .values({ id, email, displayName: "netdrive-test", role: "user" })
    .onConflictDoNothing();
}

function partUploadId(url: string): string {
  const id = new URL(url).searchParams.get("uploadId");
  if (!id) throw new Error("Missing presigned upload ID");
  return id;
}

function bytesOf(s: string): Buffer {
  return Buffer.from(s);
}

async function sha256Hex(s: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

describe("NetDriveService", () => {
  let db: PgDb;

  // Shared factory used by the multipart tests (Tasks 4-8). Returns the
  // service plus the `FakeMinioBackend` instance so tests can stage parts
  // directly via the backend's test-only helpers.
  function makeService(): { service: NetDriveService; backend: FakeMinioBackend } {
    const backend = new FakeMinioBackend();
    const service = new NetDriveService(db, backend, { commitSecret: COMMIT_SECRET });
    return { service, backend };
  }

  beforeAll(async () => {
    db = createPgDb(TEST_DB_URL, { max: 4 });
    await seedUser(db, OWNER_ID, `netdrive-${OWNER_ID}@test`);
    await seedUser(db, OTHER_OWNER_ID, `netdrive-${OTHER_OWNER_ID}@test`);
  });

  beforeEach(async () => {
    await db
      .delete(netdriveUploadReservations)
      .where(eq(netdriveUploadReservations.ownerId, OWNER_ID));
    await db.delete(netdriveFiles).where(eq(netdriveFiles.ownerId, OWNER_ID));
    await db.delete(netdriveFiles).where(eq(netdriveFiles.ownerId, OTHER_OWNER_ID));
  });

  afterAll(async () => {
    await db.delete(netdriveFiles).where(eq(netdriveFiles.ownerId, OWNER_ID));
    await db.delete(netdriveFiles).where(eq(netdriveFiles.ownerId, OTHER_OWNER_ID));
    await db.delete(users).where(eq(users.id, OWNER_ID));
    await db.delete(users).where(eq(users.id, OTHER_OWNER_ID));
  });

  test("retries a partially staged workflow batch, publishes permissions atomically and preserves referenced versions", async () => {
    const runId = crypto.randomUUID();
    const { service, backend } = makeService();
    const authz = new AuthzService({
      db,
      mode: "off",
      endpoint: "localhost:50051",
      token: "fixture",
      schemaPath: "authz/schema.zed",
      platformAdminDegrade: false,
    });
    await db
      .insert(workflowRuns)
      .values({ id: runId, name: "generated batch", submittedBy: OWNER_ID, status: "running" });
    try {
      const lease = await new WorkflowExecutionJournalStore(db).acquire(runId);
      if (!lease) throw new Error("Missing lease");
      const publish = () =>
        publishGeneratedFiles(service, lease, authz, OWNER_ID, null, "generate", [
          { n: 1 },
          { n: 2 },
        ]);
      const put = backend.putBlob.bind(backend);
      let puts = 0;
      backend.putBlob = async (...args) => {
        if (++puts === 2) throw new Error("interrupted upload");
        return put(...args);
      };
      await expect(publish()).rejects.toThrow("interrupted upload");
      const files = () =>
        db.select().from(netdriveFiles).where(eq(netdriveFiles.ownerId, OWNER_ID));
      expect(await files()).toHaveLength(0);
      const enqueue = authz.enqueueMany.bind(authz);
      let calls = 0;
      authz.enqueueMany = async (...args) => {
        await enqueue(...args);
        if (++calls === 2) throw new Error("outbox unavailable");
      };
      await expect(publish()).rejects.toThrow("outbox unavailable");
      expect(await files()).toHaveLength(0);
      const ownerTuples = () =>
        db
          .select()
          .from(authzOutbox)
          .where(
            and(eq(authzOutbox.resourceType, "netdrive_file"), eq(authzOutbox.subjectId, OWNER_ID)),
          );
      expect(await ownerTuples()).toHaveLength(0);
      const published = await publish();
      expect(await publish()).toEqual(published);
      expect(await ownerTuples()).toHaveLength(2);
      expect(await files()).toHaveLength(2);
      const first = published[0];
      if (!first) throw new Error("Missing published file");
      expect(await service.readGenerateFile(OWNER_ID, first.fileMetadataId)).toBe('{"n":1}');
      await expect(
        service.readGenerateFile(OTHER_OWNER_ID, first.fileMetadataId),
      ).rejects.toMatchObject({ statusCode: 404 });
      const exported = await publishGeneratedFiles(
        service,
        lease,
        authz,
        OWNER_ID,
        null,
        "gather",
        ["a,b\n1,2"],
        { kind: "SingleFile", descriptor: "table", fileName: "summary.csv" },
      );
      expect(exported[0]?.fileMetadataName).toBe("summary.csv");
      expect(await service.readGenerateFile(OWNER_ID, exported[0]!.fileMetadataId)).toBe(
        "a,b\n1,2",
      );
      const ordered = await publishGeneratedFiles(
        service,
        lease,
        authz,
        OWNER_ID,
        null,
        "folder",
        [first, exported[0]],
        { kind: "OrderedFolder", descriptor: "files", fileName: "data" },
      );
      expect(ordered.map((file) => file.fileMetadataName)).toEqual(["0001-data", "0002-data"]);
      expect(await service.readGenerateFile(OWNER_ID, ordered[0]!.fileMetadataId)).toBe('{"n":1}');
      const quotas = await new StorageQuotaService(db).getSummary(OWNER_ID);
      expect(quotas.reservedBytes).toBe(0);
      const deleted = await service.deleteFile(OWNER_ID, first.fileMetadataId);
      await service.cleanDeletedVersions();
      expect(
        await backend.head(deleted.storageKey, deleted.storageVersionId ?? undefined),
      ).toBeTruthy();
      await expect(
        publishGeneratedFiles(service, lease, authz, OWNER_ID, null, "generate", [1, 2]),
      ).rejects.toThrow("content changed");
      await lease.release();
    } finally {
      const rows = await db.select().from(netdriveFiles).where(eq(netdriveFiles.ownerId, OWNER_ID));
      for (const row of rows)
        await db.delete(authzOutbox).where(eq(authzOutbox.resourceId, row.id));
      await db.delete(workflowRuns).where(eq(workflowRuns.id, runId));
    }
  });

  test("abandoned generated bytes release quota and retry failed version cleanup", async () => {
    const backend = new FakeMinioBackend();
    let now = Date.now();
    const drive = new NetDriveService(db, backend, {
      commitSecret: COMMIT_SECRET,
      now: () => now,
      uploadTtlSec: 5,
    });
    const blob = await drive.stageGeneratedFile(
      OWNER_ID,
      crypto.randomUUID(),
      crypto.randomUUID(),
      bytesOf("123"),
      await sha256Hex("123"),
    );
    now += 6_000;
    const remove = backend.delete.bind(backend);
    backend.delete = async () => {
      throw new Error("storage offline");
    };
    await drive.pruneExpiredReservations();
    const holds = () =>
      db
        .select()
        .from(netdriveUploadReservations)
        .where(eq(netdriveUploadReservations.storageKey, blob.storageKey));
    expect(await holds()).toHaveLength(1);
    backend.delete = remove;
    await drive.pruneExpiredReservations();
    expect(await holds()).toHaveLength(0);
    expect(await backend.head(blob.storageKey)).toBeNull();
  });

  test("mintUploadUrl returns a signed commit token bound to ownerId/storageKey/size", async () => {
    const fake = new FakeMinioBackend();
    const svc = new NetDriveService(db, fake, { commitSecret: COMMIT_SECRET });
    const minted = await svc.mintUploadUrl(OWNER_ID, {
      path: "uploads/x.txt",
      size: 12,
      contentType: "text/plain",
    });
    expect(new URL(minted.uploadUrl).searchParams.get("partNumber")).toBe("1");
    expect(minted.storageKey).toMatch(/^netdrive\/objects\/[a-f0-9-]{36}$/);
    expect(minted.storageKey).not.toContain(OWNER_ID);
    expect(minted.commitToken.split(".")).toHaveLength(3); // JWS format
    expect(minted.expiresAt).toMatch(/Z$/);
  });

  test("mintUploadUrl checks the owner's current storage quota before presigning", async () => {
    const fake = new FakeMinioBackend();
    const checks: Array<{ ownerId: string; path: string; size: number }> = [];
    const svc = new NetDriveService(db, fake, {
      commitSecret: COMMIT_SECRET,
      quotaGuard: async (ownerId, path, size) => {
        checks.push({ ownerId, path, size });
      },
    });

    await svc.mintUploadUrl(OWNER_ID, {
      path: "uploads/quota-checked.bin",
      size: 4096,
    });

    expect(checks).toEqual([{ ownerId: OWNER_ID, path: "uploads/quota-checked.bin", size: 4096 }]);
  });

  test("mintUploadUrl does not issue a URL when the quota guard rejects the write", async () => {
    const fake = new FakeMinioBackend();
    const svc = new NetDriveService(db, fake, {
      commitSecret: COMMIT_SECRET,
      quotaGuard: async () => {
        throw new Error("quota exceeded");
      },
    });

    await expect(
      svc.mintUploadUrl(OWNER_ID, { path: "uploads/too-large.bin", size: 4096 }),
    ).rejects.toThrow("quota exceeded");
  });

  test("initiateMultipart mints an uploadId + a multipart-kind commit token", async () => {
    const { service } = makeService();
    const res = await service.initiateMultipart(OWNER_ID, {
      path: "outputs/run1/big.dat",
      size: 5_000_000_000,
    });
    expect(res.uploadId).toMatch(/.+/);
    expect(res.storageKey).toMatch(/^netdrive\/objects\/[a-f0-9-]{36}$/);
    expect(res.storageKey).not.toContain(OWNER_ID);
    expect(res.partSize).toBeGreaterThanOrEqual(5 * 1024 * 1024);
    expect(typeof res.commitToken).toBe("string");
    const verified = await jose.jwtVerify(res.commitToken, new TextEncoder().encode(COMMIT_SECRET));
    expect((verified.payload as { kind?: string }).kind).toBe("multipart");
    expect((verified.payload as { uploadId?: string }).uploadId).toBe(res.uploadId);
  });

  test("commitFile happy path inserts row and round-trips metadata", async () => {
    const fake = new FakeMinioBackend();
    const svc = new NetDriveService(db, fake, { commitSecret: COMMIT_SECRET });
    const body = bytesOf("netdrive-rocks");
    const sha = await sha256Hex("netdrive-rocks");
    const minted = await svc.mintUploadUrl(OWNER_ID, {
      path: "data/r.bin",
      size: body.length,
      contentType: "application/octet-stream",
    });
    // Simulate the client uploading via the presigned URL.
    const { etag } = await fake.putUploadedPart(
      minted.storageKey,
      partUploadId(minted.uploadUrl),
      1,
      body,
    );

    const file = await svc.commitFile(OWNER_ID, {
      path: "data/r.bin",
      size: body.length,
      contentType: "application/octet-stream",
      sha256: sha,
      etag,
      storageKey: minted.storageKey,
      commitToken: minted.commitToken,
    });
    expect(file.path).toBe("data/r.bin");
    expect(file.size).toBe(body.length);
    expect(file.sha256).toBe(sha);
    const stored = await fake.head(file.storageKey);
    if (!stored) throw new Error("Missing assembled object");
    expect(file.etag).toBe(stored.etag);
    expect(file.etag).not.toBe(etag);
  });

  test("recordReplica upserts replica status and records mirror transfer when available", async () => {
    const fake = new FakeMinioBackend();
    const svc = new NetDriveService(db, fake, { commitSecret: COMMIT_SECRET });
    const body = bytesOf("replicated");
    const sha = await sha256Hex("replicated");
    const minted = await svc.mintUploadUrl(OWNER_ID, {
      path: "replica/input.bin",
      size: body.length,
    });
    await fake.putBlob(minted.storageKey, body, "application/octet-stream");
    const file = await svc.commitFile(OWNER_ID, {
      path: "replica/input.bin",
      size: body.length,
      contentType: "application/octet-stream",
      sha256: sha,
      storageKey: minted.storageKey,
      commitToken: minted.commitToken,
    });

    const identity = { ownerId: OWNER_ID, fileId: file.id, siteId: "site-alpha" };
    // A missing job makes the accounting insert fail; retry must still be able to confirm this copy.
    await expect(
      svc.recordReplica({ ...identity, context: { jobId: crypto.randomUUID() } }),
    ).rejects.toThrow();
    expect(
      await db.select().from(netdriveReplicas).where(eq(netdriveReplicas.fileId, file.id)),
    ).toEqual([]);
    const report = () => svc.recordReplica(identity);
    await Promise.all([report(), report(), report()]);

    const [replica] = await db
      .select()
      .from(netdriveReplicas)
      .where(and(eq(netdriveReplicas.fileId, file.id), eq(netdriveReplicas.siteId, "site-alpha")))
      .limit(1);
    expect(replica?.status).toBe("available");
    expect(replica?.size).toBe(body.length);
    expect(replica?.sha256).toBe(sha);

    const mirrors = await db
      .select()
      .from(netdriveTransferLog)
      .where(
        and(
          eq(netdriveTransferLog.fileId, file.id),
          eq(netdriveTransferLog.direction, "mirror"),
          eq(netdriveTransferLog.siteId, "site-alpha"),
        ),
      );
    expect(mirrors).toHaveLength(1);
    expect(mirrors[0]?.bytes).toBe(body.length);
  });

  test("recordReplica updates failed status without adding mirror traffic", async () => {
    const fake = new FakeMinioBackend();
    const svc = new NetDriveService(db, fake, { commitSecret: COMMIT_SECRET });
    const body = bytesOf("failed-replica");
    const sha = await sha256Hex("failed-replica");
    const minted = await svc.mintUploadUrl(OWNER_ID, {
      path: "replica/failed.bin",
      size: body.length,
    });
    await fake.putBlob(minted.storageKey, body, "application/octet-stream");
    const file = await svc.commitFile(OWNER_ID, {
      path: "replica/failed.bin",
      size: body.length,
      contentType: "application/octet-stream",
      sha256: sha,
      storageKey: minted.storageKey,
      commitToken: minted.commitToken,
    });

    await svc.recordReplica({
      ownerId: OWNER_ID,
      fileId: file.id,
      siteId: "site-beta",
      status: "failed",
      errorMessage: "copy failed",
    });

    const [replica] = await db
      .select()
      .from(netdriveReplicas)
      .where(and(eq(netdriveReplicas.fileId, file.id), eq(netdriveReplicas.siteId, "site-beta")))
      .limit(1);
    expect(replica?.status).toBe("failed");
    expect(replica?.errorMessage).toBe("copy failed");

    const mirrors = await db
      .select()
      .from(netdriveTransferLog)
      .where(
        and(
          eq(netdriveTransferLog.fileId, file.id),
          eq(netdriveTransferLog.direction, "mirror"),
          eq(netdriveTransferLog.siteId, "site-beta"),
        ),
      );
    expect(mirrors).toHaveLength(0);
  });

  test("commitFile rejects when token's ownerId mismatches caller", async () => {
    const fake = new FakeMinioBackend();
    const svc = new NetDriveService(db, fake, { commitSecret: COMMIT_SECRET });
    const body = bytesOf("x");
    const sha = await sha256Hex("x");
    const minted = await svc.mintUploadUrl(OWNER_ID, {
      path: "a.bin",
      size: 1,
    });
    await fake.putBlob(minted.storageKey, body, "application/octet-stream");
    await expect(
      svc.commitFile(OTHER_OWNER_ID, {
        path: "a.bin",
        size: 1,
        contentType: "application/octet-stream",
        sha256: sha,
        storageKey: minted.storageKey,
        commitToken: minted.commitToken,
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  test("commitFile rejects when blob never landed in MinIO", async () => {
    const fake = new FakeMinioBackend();
    const svc = new NetDriveService(db, fake, { commitSecret: COMMIT_SECRET });
    const minted = await svc.mintUploadUrl(OWNER_ID, { path: "noupload.bin", size: 5 });
    await expect(
      svc.commitFile(OWNER_ID, {
        path: "noupload.bin",
        size: 5,
        contentType: "application/octet-stream",
        sha256: await sha256Hex("xxxxx"),
        storageKey: minted.storageKey,
        commitToken: minted.commitToken,
      }),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  test("commitFile rejects when blob size differs from committed size", async () => {
    const fake = new FakeMinioBackend();
    const svc = new NetDriveService(db, fake, { commitSecret: COMMIT_SECRET });
    const minted = await svc.mintUploadUrl(OWNER_ID, { path: "wrong.bin", size: 4 });
    // Upload a 3-byte body even though we committed 4.
    await fake.putBlob(minted.storageKey, bytesOf("abc"), "application/octet-stream");
    await expect(
      svc.commitFile(OWNER_ID, {
        path: "wrong.bin",
        size: 4,
        contentType: "application/octet-stream",
        sha256: await sha256Hex("abc"),
        storageKey: minted.storageKey,
        commitToken: minted.commitToken,
      }),
    ).rejects.toThrow(/does not match/);
  });

  test("commitFile rejects token-bound sha256 mismatch", async () => {
    const fake = new FakeMinioBackend();
    const svc = new NetDriveService(db, fake, { commitSecret: COMMIT_SECRET });
    const sha = await sha256Hex("real");
    const wrongSha = await sha256Hex("fake");
    const minted = await svc.mintUploadUrl(OWNER_ID, {
      path: "shabound.bin",
      size: 4,
      sha256: sha,
    });
    await fake.putBlob(minted.storageKey, bytesOf("real"), "application/octet-stream");
    await expect(
      svc.commitFile(OWNER_ID, {
        path: "shabound.bin",
        size: 4,
        contentType: "application/octet-stream",
        sha256: wrongSha,
        storageKey: minted.storageKey,
        commitToken: minted.commitToken,
      }),
    ).rejects.toThrow(/sha256/);
  });

  test("commitFile tombstones a prior live row at the same path", async () => {
    const fake = new FakeMinioBackend();
    const svc = new NetDriveService(db, fake, { commitSecret: COMMIT_SECRET });
    const path = "overwrite.bin";
    for (const content of ["initial", "replacement"]) {
      const minted = await svc.mintUploadUrl(OWNER_ID, { path, size: content.length });
      await fake.putBlob(minted.storageKey, bytesOf(content), "application/octet-stream");
      await svc.commitFile(OWNER_ID, {
        path,
        size: content.length,
        contentType: "application/octet-stream",
        sha256: await sha256Hex(content),
        storageKey: minted.storageKey,
        commitToken: minted.commitToken,
      });
    }
    const { files, total } = await svc.listFiles(OWNER_ID, { limit: 50, offset: 0 });
    const live = files.filter((f) => f.path === path);
    expect(live).toHaveLength(1);
    expect(total).toBe(1);
    const versions = await db
      .select()
      .from(netdriveFiles)
      .where(and(eq(netdriveFiles.ownerId, OWNER_ID), eq(netdriveFiles.path, path)));
    expect(versions.find((row) => row.deletedAt)?.deletedAt?.toISOString()).toBe(
      live[0]?.createdAt,
    );
  });

  test("listFiles is per-owner scoped and supports prefix + paging", async () => {
    const fake = new FakeMinioBackend();
    const svc = new NetDriveService(db, fake, { commitSecret: COMMIT_SECRET });
    for (const p of ["a/1.bin", "a/2.bin", "b/3.bin"]) {
      const minted = await svc.mintUploadUrl(OWNER_ID, { path: p, size: 1 });
      await fake.putBlob(minted.storageKey, bytesOf("x"), "application/octet-stream");
      await svc.commitFile(OWNER_ID, {
        path: p,
        size: 1,
        contentType: "application/octet-stream",
        sha256: await sha256Hex("x"),
        storageKey: minted.storageKey,
        commitToken: minted.commitToken,
      });
    }
    // Other owner gets a noisy file at the same prefix to verify scoping.
    const otherMinted = await svc.mintUploadUrl(OTHER_OWNER_ID, { path: "a/leak.bin", size: 1 });
    await fake.putBlob(otherMinted.storageKey, bytesOf("x"), "application/octet-stream");
    await svc.commitFile(OTHER_OWNER_ID, {
      path: "a/leak.bin",
      size: 1,
      contentType: "application/octet-stream",
      sha256: await sha256Hex("x"),
      storageKey: otherMinted.storageKey,
      commitToken: otherMinted.commitToken,
    });

    const { files: prefixed, total } = await svc.listFiles(OWNER_ID, {
      prefix: "a/",
      limit: 10,
      offset: 0,
    });
    expect(total).toBe(2);
    expect(prefixed.map((f) => f.path).sort()).toEqual(["a/1.bin", "a/2.bin"]);

    const { files: page1 } = await svc.listFiles(OWNER_ID, { limit: 1, offset: 0 });
    const { files: page2 } = await svc.listFiles(OWNER_ID, { limit: 1, offset: 1 });
    expect(page1).toHaveLength(1);
    expect(page2).toHaveLength(1);
    expect(page1[0]?.id).not.toBe(page2[0]?.id);
  });

  test("getFile returns null for tombstoned rows and for other owners", async () => {
    const fake = new FakeMinioBackend();
    const svc = new NetDriveService(db, fake, { commitSecret: COMMIT_SECRET });
    const minted = await svc.mintUploadUrl(OWNER_ID, { path: "g.bin", size: 1 });
    await fake.putBlob(minted.storageKey, bytesOf("x"), "application/octet-stream");
    const file = await svc.commitFile(OWNER_ID, {
      path: "g.bin",
      size: 1,
      contentType: "application/octet-stream",
      sha256: await sha256Hex("x"),
      storageKey: minted.storageKey,
      commitToken: minted.commitToken,
    });
    expect(await svc.getFile(OWNER_ID, file.id)).not.toBeNull();
    expect(await svc.getFile(OTHER_OWNER_ID, file.id)).toBeNull();
    await svc.deleteFile(OWNER_ID, file.id);
    expect(await svc.getFile(OWNER_ID, file.id)).toBeNull();
  });

  test("findFilesByPath returns only live exact-path matches for the owner", async () => {
    const firstId = "00000000-0000-0000-0000-00000000c311";
    const secondId = "00000000-0000-0000-0000-00000000c312";
    await db.insert(netdriveFiles).values([
      {
        id: firstId,
        ownerId: OWNER_ID,
        path: "inputs/exact.dat",
        size: 1,
        sha256: "a".repeat(64),
        contentType: "application/octet-stream",
        storageKey: "netdrive/test/exact-a.dat",
      },
      {
        id: secondId,
        ownerId: OWNER_ID,
        path: "inputs/exact.dat",
        size: 1,
        sha256: "b".repeat(64),
        contentType: "application/octet-stream",
        storageKey: "netdrive/test/exact-b.dat",
      },
      {
        id: "00000000-0000-0000-0000-00000000c313",
        ownerId: OWNER_ID,
        path: "inputs/exact.dat.child",
        size: 1,
        sha256: "c".repeat(64),
        contentType: "application/octet-stream",
        storageKey: "netdrive/test/prefix-only.dat",
      },
    ]);
    const svc = new NetDriveService(db, new FakeMinioBackend(), {
      commitSecret: COMMIT_SECRET,
    });

    const matches = await svc.findFilesByPath(OWNER_ID, "inputs/exact.dat");

    expect(matches.map((file) => file.id).sort()).toEqual([firstId, secondId]);
    expect(await svc.findFilesByPath(OTHER_OWNER_ID, "inputs/exact.dat")).toEqual([]);
    await db
      .update(netdriveFiles)
      .set({ deletedAt: new Date() })
      .where(eq(netdriveFiles.id, firstId));
    expect(
      (await svc.findFilesByPath(OWNER_ID, "inputs/exact.dat")).map((file) => file.id),
    ).toEqual([secondId]);
  });

  test.each(["single", "multipart"] as const)(
    "pins the committed storage version for %s downloads after overwrite",
    async (kind) => {
      const { service, backend } = makeService();
      const path = `pinned/${kind}.txt`,
        bytes = Buffer.from("original");
      const sha256 = await sha256Hex("original");
      let file: Awaited<ReturnType<NetDriveService["commitFile"]>>;
      if (kind === "single") {
        const minted = await service.mintUploadUrl(OWNER_ID, { path, size: bytes.length });
        await backend.putBlob(minted.storageKey, bytes, "text/plain");
        file = await service.commitFile(OWNER_ID, { ...minted, path, size: bytes.length, sha256 });
      } else {
        const init = await service.initiateMultipart(OWNER_ID, { path, size: bytes.length });
        const { etag } = await backend.putUploadedPart(init.storageKey, init.uploadId, 1, bytes);
        file = await service.completeMultipart(OWNER_ID, {
          ...init,
          path,
          size: bytes.length,
          sha256,
          parts: [{ partNumber: 1, etag }],
        });
      }
      const version = (await backend.head(file.storageKey))?.versionId;
      expect(version).toBeTruthy();
      expect(file.storageVersionId).toBe(version);
      await backend.putBlob(file.storageKey, Buffer.from("new body"), "text/plain");
      const fetched = await service.getFile(OWNER_ID, file.id);
      expect(fetched?.storageVersionId).toBe(version);
      const download = await service.mintDownloadUrl(OWNER_ID, file.id);
      expect(new URL(download.downloadUrl).searchParams.get("versionId")).toBe(version ?? null);
    },
  );

  test("mintDownloadUrl returns a presigned URL only for live owned rows", async () => {
    const fake = new FakeMinioBackend();
    const svc = new NetDriveService(db, fake, { commitSecret: COMMIT_SECRET });
    const minted = await svc.mintUploadUrl(OWNER_ID, { path: "d.bin", size: 1 });
    await fake.putBlob(minted.storageKey, bytesOf("x"), "application/octet-stream");
    const file = await svc.commitFile(OWNER_ID, {
      path: "d.bin",
      size: 1,
      contentType: "application/octet-stream",
      sha256: await sha256Hex("x"),
      storageKey: minted.storageKey,
      commitToken: minted.commitToken,
    });
    const dl = await svc.mintDownloadUrl(OWNER_ID, file.id);
    expect(dl.downloadUrl).toContain("/download/");
    await expect(svc.mintDownloadUrl(OTHER_OWNER_ID, file.id)).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  test("mintDownloadUrl requests a download filename from the NetDrive path basename", async () => {
    const fake = new FakeMinioBackend();
    const svc = new NetDriveService(db, fake, { commitSecret: COMMIT_SECRET });
    const minted = await svc.mintUploadUrl(OWNER_ID, {
      path: "outputs/run-1/chunks_a.txt",
      size: 1,
    });
    await fake.putBlob(minted.storageKey, bytesOf("x"), "application/octet-stream");
    const file = await svc.commitFile(OWNER_ID, {
      path: "outputs/run-1/chunks_a.txt",
      size: 1,
      contentType: "application/octet-stream",
      sha256: await sha256Hex("x"),
      storageKey: minted.storageKey,
      commitToken: minted.commitToken,
    });

    const dl = await svc.mintDownloadUrl(OWNER_ID, file.id);
    const url = new URL(dl.downloadUrl);
    expect(url.searchParams.get("response-content-disposition")).toBe(
      'attachment; filename="chunks_a.txt"',
    );
  });

  test("deleteFile is idempotent and tombstones once", async () => {
    const fake = new FakeMinioBackend();
    const svc = new NetDriveService(db, fake, { commitSecret: COMMIT_SECRET });
    const minted = await svc.mintUploadUrl(OWNER_ID, { path: "del.bin", size: 1 });
    await fake.putBlob(minted.storageKey, bytesOf("x"), "application/octet-stream");
    const file = await svc.commitFile(OWNER_ID, {
      path: "del.bin",
      size: 1,
      contentType: "application/octet-stream",
      sha256: await sha256Hex("x"),
      storageKey: minted.storageKey,
      commitToken: minted.commitToken,
    });
    await svc.deleteFile(OWNER_ID, file.id);
    await expect(svc.deleteFile(OWNER_ID, file.id)).rejects.toMatchObject({ statusCode: 404 });
  });

  test("reserves competing uploads under the owner lock and releases abandoned holds on expiry", async () => {
    let now = Date.now();
    const service = new NetDriveService(db, new FakeMinioBackend(), {
      commitSecret: COMMIT_SECRET,
      now: () => now,
      uploadTtlSec: 30,
    });
    const quota = new StorageQuotaService(db, () => new Date(now));
    const size = (await quota.getSummary(OWNER_ID)).availableBytes;
    const results = await Promise.allSettled(
      ["a", "b"].map((path) => service.mintUploadUrl(OWNER_ID, { path, size })),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await quota.getSummary(OWNER_ID)).reservedBytes).toBe(size);
    now += 31_000;
    await service.pruneExpiredReservations();
    expect((await quota.getSummary(OWNER_ID)).reservedBytes).toBe(0);
  });

  test("reclaims abandoned PUTs, retries assembled bytes, and preserves resumable transfers", async () => {
    let now = Date.now();
    const backend = new FakeMinioBackend();
    const service = new NetDriveService(db, backend, {
      commitSecret: COMMIT_SECRET,
      now: () => now,
      uploadTtlSec: 5,
      multipartTtlSec: 5,
    });
    const abandoned = await service.mintUploadUrl(OWNER_ID, { path: "a", size: 3 });
    const uploadId = partUploadId(abandoned.uploadUrl);
    await backend.putUploadedPart(abandoned.storageKey, uploadId, 1, bytesOf("abc"));
    const assembled = await service.mintUploadUrl(OWNER_ID, { path: "b", size: 3 });
    const assembledId = partUploadId(assembled.uploadUrl);
    const part = await backend.putUploadedPart(
      assembled.storageKey,
      assembledId,
      1,
      bytesOf("abc"),
    );
    await backend.completeMultipartUpload(assembled.storageKey, assembledId, [
      { partNumber: 1, ...part },
    ]);
    const resume = await service.initiateMultipart(OWNER_ID, { path: "c", size: 3 });
    await backend.putUploadedPart(resume.storageKey, resume.uploadId, 1, bytesOf("abc"));
    const [transfer] = await db
      .insert(fileTransfers)
      .values({
        userId: OWNER_ID,
        direction: "cluster_to_cloud",
        source: "/c",
        target: "c",
        state: "failed",
        resumeSession: { storageKey: resume.storageKey },
      })
      .returning();
    if (!transfer) throw new Error("Missing resumable transfer");
    try {
      now += 6000;
      const remove = backend.delete.bind(backend);
      backend.delete = async () => {
        throw new Error("storage unavailable");
      };
      await service.pruneExpiredReservations();
      expect(
        await db
          .select()
          .from(netdriveUploadReservations)
          .where(eq(netdriveUploadReservations.ownerId, OWNER_ID)),
      ).toHaveLength(2);
      await expect(
        backend.putUploadedPart(abandoned.storageKey, uploadId, 1, bytesOf("late")),
      ).rejects.toThrow("NoSuchUpload");
      backend.delete = remove;
      await service.pruneExpiredReservations();
      expect(await backend.head(assembled.storageKey)).toBeNull();
      expect(await backend.listUploadParts(resume.storageKey, resume.uploadId)).toHaveLength(1);
    } finally {
      await db.delete(fileTransfers).where(eq(fileTransfers.id, transfer.id));
    }
  });

  test("expiry cannot reclaim bytes while a verified upload is committing", async () => {
    let now = Date.now();
    const backend = new FakeMinioBackend();
    const service = new NetDriveService(db, backend, {
      commitSecret: COMMIT_SECRET,
      now: () => now,
      uploadTtlSec: 5,
    });
    const minted = await service.mintUploadUrl(OWNER_ID, { path: "slow", size: 3 });
    await backend.putUploadedPart(
      minted.storageKey,
      partUploadId(minted.uploadUrl),
      1,
      bytesOf("abc"),
    );
    const verified = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const hash = backend.sha256.bind(backend);
    backend.sha256 = async (key, version) => {
      verified.resolve();
      await resume.promise;
      return hash(key, version);
    };
    const commit = service.commitFile(OWNER_ID, {
      ...minted,
      path: "slow",
      size: 3,
      sha256: await sha256Hex("abc"),
    });
    await Promise.race([
      verified.promise,
      commit.then(() => {
        throw new Error("Expected verification");
      }),
    ]);
    now += 6000;
    const sweep = service.pruneExpiredReservations();
    try {
      let waiting = false;
      for (let i = 0; i < 200 && !waiting; i++) {
        const [lock] =
          await db.$client`select exists(select 1 from pg_locks where locktype = 'advisory'
            and not granted and objid = (hashtextextended(${minted.storageKey}, 0) & 4294967295)::oid) as waiting`;
        waiting = lock?.waiting === true;
        if (!waiting) await Bun.sleep(5);
      }
      expect(waiting).toBe(true);
    } finally {
      resume.resolve();
    }
    const [file] = await Promise.all([commit, sweep]);
    const stored = await backend.head(file.storageKey);
    if (!stored?.versionId) throw new Error("Missing committed version after sweep");
    expect(file.storageVersionId).toBe(stored.versionId);
  });

  test("replays a committed upload once and retries a failed delete against its exact version", async () => {
    let now = Date.now();
    const backend = new FakeMinioBackend();
    const service = new NetDriveService(db, backend, {
      commitSecret: COMMIT_SECRET,
      now: () => now,
    });
    const minted = await service.mintUploadUrl(OWNER_ID, { path: "test.bin", size: 1 });
    await backend.putBlob(minted.storageKey, bytesOf("x"), "application/octet-stream");
    const request = { ...minted, path: "test.bin", size: 1, sha256: await sha256Hex("x") };
    // An absent job makes the real ledger FK fail after the file insert.
    await expect(
      service.commitFile(OWNER_ID, request, { jobId: crypto.randomUUID() }),
    ).rejects.toThrow();
    expect(
      await db.select().from(netdriveFiles).where(eq(netdriveFiles.storageKey, minted.storageKey)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(netdriveUploadReservations)
        .where(eq(netdriveUploadReservations.storageKey, minted.storageKey)),
    ).toHaveLength(1);
    const [first, second] = await Promise.all([
      service.commitFile(OWNER_ID, request),
      service.commitFile(OWNER_ID, request),
    ]);
    expect(first.id).toBe(second.id);
    expect(
      await db.select().from(netdriveTransferLog).where(eq(netdriveTransferLog.fileId, first.id)),
    ).toMatchObject([{ direction: "upload", bytes: 1 }]);
    expect((await new StorageQuotaService(db).getSummary(OWNER_ID)).reservedBytes).toBe(0);
    await service.deleteFile(OWNER_ID, first.id);
    const remove = backend.delete.bind(backend);
    backend.delete = async () => {
      throw new Error("storage unavailable");
    };
    await service.cleanDeletedVersions();
    expect(await backend.head(first.storageKey)).toBeTruthy();
    backend.delete = async (key, version) => {
      expect(version).toBe(first.storageVersionId ?? undefined);
      await remove(key, version);
    };
    await backend.putBlob(first.storageKey, bytesOf("newer bytes"), "text/plain");
    const otherVersion = await backend.head(first.storageKey);
    expect(otherVersion?.versionId).not.toBe(first.storageVersionId);
    now += 61_000;
    await service.cleanDeletedVersions();
    expect(await backend.head(first.storageKey)).toEqual(otherVersion);
    const [cleaned] = await db.select().from(netdriveFiles).where(eq(netdriveFiles.id, first.id));
    expect(cleaned?.cleanupAfter).toBeNull();
  });

  test("mintPartUrls returns one presigned URL per requested part", async () => {
    const { service } = makeService();
    const init = await service.initiateMultipart(OWNER_ID, {
      path: "outputs/run1/big.dat",
      size: 5_000_000_000,
    });
    const res = await service.mintPartUrls(OWNER_ID, {
      storageKey: init.storageKey,
      uploadId: init.uploadId,
      commitToken: init.commitToken,
      partNumbers: [1, 2, 5],
    });
    expect(res.urls.map((u) => u.partNumber)).toEqual([1, 2, 5]);
    for (const u of res.urls) expect(u.url).toContain("partNumber=");
  });

  test("mintPartUrls rejects a single-shot (non-multipart) token", async () => {
    const { service } = makeService();
    const single = await service.mintUploadUrl(OWNER_ID, {
      path: "outputs/x.dat",
      size: 10,
    });
    await expect(
      service.mintPartUrls(OWNER_ID, {
        storageKey: single.storageKey,
        uploadId: "whatever",
        commitToken: single.commitToken,
        partNumbers: [1],
      }),
    ).rejects.toThrow(/multipart/i);
  });

  test("listUploadParts reflects parts staged in the backend", async () => {
    const { service, backend } = makeService();
    const init = await service.initiateMultipart(OWNER_ID, {
      path: "outputs/run1/big.dat",
      size: 100,
    });
    // Stage two parts directly via the fake backend's test helper.
    const e1 = await backend.putUploadedPart(
      init.storageKey,
      init.uploadId,
      1,
      Buffer.from("aaaa"),
    );
    const e2 = await backend.putUploadedPart(init.storageKey, init.uploadId, 2, Buffer.from("bb"));
    const res = await service.listUploadParts(OWNER_ID, {
      storageKey: init.storageKey,
      uploadId: init.uploadId,
      commitToken: init.commitToken,
    });
    expect(res.parts).toEqual([
      { partNumber: 1, etag: e1.etag },
      { partNumber: 2, etag: e2.etag },
    ]);
  });

  test("completeMultipart assembles parts, verifies size, and inserts a file row", async () => {
    const { service, backend } = makeService();
    const init = await service.initiateMultipart(OWNER_ID, {
      path: "outputs/run1/big.dat",
      size: 6,
    });
    const e1 = await backend.putUploadedPart(
      init.storageKey,
      init.uploadId,
      1,
      Buffer.from("AAAA"),
    );
    const e2 = await backend.putUploadedPart(init.storageKey, init.uploadId, 2, Buffer.from("BB"));
    const file = await service.completeMultipart(OWNER_ID, {
      path: "outputs/run1/big.dat",
      size: 6,
      sha256: await sha256Hex("AAAABB"),
      storageKey: init.storageKey,
      uploadId: init.uploadId,
      commitToken: init.commitToken,
      parts: [
        { partNumber: 1, etag: e1.etag },
        { partNumber: 2, etag: e2.etag },
      ],
    });
    expect(file.path).toBe("outputs/run1/big.dat");
    expect(file.size).toBe(6);
    expect(file.sha256).toBe(await sha256Hex("AAAABB"));
    // The assembled object is now retrievable from the backend.
    expect((await backend.getBlob(init.storageKey)).toString()).toBe("AAAABB");
  });

  test("completeMultipart defers size check to head when intendedSize is 0", async () => {
    // Live cluster->cloud uploads do not know the size at initiateMultipart
    // time, so the token binds intendedSize=0. completeMultipart must skip the
    // token equality check in that case and rely on the authoritative MinIO
    // head size-check against the real assembled size.
    const { service, backend } = makeService();
    const init = await service.initiateMultipart(OWNER_ID, {
      path: "outputs/run1/unknown-size.dat",
      size: 0,
    });
    const e1 = await backend.putUploadedPart(
      init.storageKey,
      init.uploadId,
      1,
      Buffer.from("AAAA"),
    );
    const e2 = await backend.putUploadedPart(init.storageKey, init.uploadId, 2, Buffer.from("BB"));
    const assembledSize = 6;
    const file = await service.completeMultipart(OWNER_ID, {
      path: "outputs/run1/unknown-size.dat",
      size: assembledSize,
      sha256: await sha256Hex("AAAABB"),
      storageKey: init.storageKey,
      uploadId: init.uploadId,
      commitToken: init.commitToken,
      parts: [
        { partNumber: 1, etag: e1.etag },
        { partNumber: 2, etag: e2.etag },
      ],
    });
    expect(file.path).toBe("outputs/run1/unknown-size.dat");
    expect(file.size).toBe(assembledSize);
    expect((await backend.getBlob(init.storageKey)).toString()).toBe("AAAABB");
  });

  test("completeMultipart with intendedSize 0 still rejects a head-size mismatch", async () => {
    const { service, backend } = makeService();
    const init = await service.initiateMultipart(OWNER_ID, {
      path: "outputs/run1/lying-size.dat",
      size: 0,
    });
    const e1 = await backend.putUploadedPart(
      init.storageKey,
      init.uploadId,
      1,
      Buffer.from("AAAA"),
    );
    await expect(
      service.completeMultipart(OWNER_ID, {
        path: "outputs/run1/lying-size.dat",
        size: 999,
        sha256: "f".repeat(64),
        storageKey: init.storageKey,
        uploadId: init.uploadId,
        commitToken: init.commitToken,
        parts: [{ partNumber: 1, etag: e1.etag }],
      }),
    ).rejects.toThrow(/size/i);
  });

  test("completeMultipart rejects when assembled size != intended size", async () => {
    const { service, backend } = makeService();
    const init = await service.initiateMultipart(OWNER_ID, {
      path: "outputs/run1/wrong.dat",
      size: 999,
    });
    const e1 = await backend.putUploadedPart(
      init.storageKey,
      init.uploadId,
      1,
      Buffer.from("AAAA"),
    );
    await expect(
      service.completeMultipart(OWNER_ID, {
        path: "outputs/run1/wrong.dat",
        size: 999,
        sha256: "d".repeat(64),
        storageKey: init.storageKey,
        uploadId: init.uploadId,
        commitToken: init.commitToken,
        parts: [{ partNumber: 1, etag: e1.etag }],
      }),
    ).rejects.toThrow(/size/i);
  });

  test("concurrent multipart retries commit one row and enqueue authorization once", async () => {
    const { service, backend } = makeService();
    const init = await service.initiateMultipart(OWNER_ID, { path: "outputs/retry.dat", size: 4 });
    const part = await backend.putUploadedPart(
      init.storageKey,
      init.uploadId,
      1,
      Buffer.from("real"),
    );
    const request = {
      ...init,
      path: "outputs/retry.dat",
      size: 4,
      sha256: await sha256Hex("real"),
      parts: [{ partNumber: 1, etag: part.etag }],
    };
    await expect(
      service.completeMultipart(OWNER_ID, request, { jobId: crypto.randomUUID() }),
    ).rejects.toThrow();
    expect(
      await db.select().from(netdriveFiles).where(eq(netdriveFiles.storageKey, init.storageKey)),
    ).toHaveLength(0);
    let authorized = 0;
    const onCommit = async () => {
      authorized++;
    };
    const results = await Promise.all([
      service.completeMultipartWithReplacements(OWNER_ID, request, undefined, onCommit),
      service.completeMultipartWithReplacements(OWNER_ID, request, undefined, onCommit),
    ]);
    expect(results[0]?.file.id).toBe(results[1]?.file.id);
    expect(authorized).toBe(1);
    expect(
      await db
        .select()
        .from(netdriveTransferLog)
        .where(eq(netdriveTransferLog.fileId, results[0].file.id)),
    ).toMatchObject([{ direction: "upload", bytes: 4 }]);
    const rows = await db
      .select()
      .from(netdriveFiles)
      .where(eq(netdriveFiles.storageKey, init.storageKey));
    expect(rows).toHaveLength(1);
  });

  test("authorization failure rolls metadata back and leaves assembled object recoverable", async () => {
    const { service, backend } = makeService();
    const init = await service.initiateMultipart(OWNER_ID, {
      path: "outputs/rollback.dat",
      size: 4,
    });
    const part = await backend.putUploadedPart(
      init.storageKey,
      init.uploadId,
      1,
      Buffer.from("real"),
    );
    const request = {
      ...init,
      path: "outputs/rollback.dat",
      size: 4,
      sha256: await sha256Hex("real"),
      parts: [{ partNumber: 1, etag: part.etag }],
    };
    await expect(
      service.completeMultipartWithReplacements(OWNER_ID, request, undefined, async () => {
        throw new Error("authorization outbox unavailable");
      }),
    ).rejects.toThrow("authorization outbox unavailable");
    expect(
      await db.select().from(netdriveFiles).where(eq(netdriveFiles.storageKey, init.storageKey)),
    ).toHaveLength(0);
    const recovered = await service.completeMultipart(OWNER_ID, request);
    expect(recovered.sha256).toBe(request.sha256);
  });

  test("PG session row lock preserves completion across stale concurrent writers", async () => {
    const [row] = await db
      .insert(fileTransfers)
      .values({
        userId: OWNER_ID,
        direction: "cluster_to_cloud",
        source: "/output",
        target: "output",
        state: "running",
      })
      .returning();
    if (!row) throw new Error("Missing transfer row");
    try {
      const store = new PgTransferSessionStore(db);
      const session = {
        storageKey: `netdrive/${OWNER_ID}/object`,
        uploadId: "upload",
        partSize: 5242880,
        agentId: "agent",
        source: "/output",
        target: "output",
        size: 4,
      };
      const completion = {
        copiedBytes: 4,
        sha256: await sha256Hex("real"),
        parts: [{ partNumber: 1, etag: "part" }],
      };
      await store.save(OWNER_ID, row.id, session);
      await Promise.all([
        store.save(OWNER_ID, row.id, { ...session, completion }),
        store.save(OWNER_ID, row.id, session),
      ]);
      expect((await store.load(OWNER_ID, row.id))?.completion).toEqual(completion);
      expect((await store.save(OWNER_ID, row.id, session))?.completion).toEqual(completion);
      await expect(store.save(OTHER_OWNER_ID, row.id, session)).rejects.toThrow(
        "owner binding unavailable",
      );
      await expect(store.save(OWNER_ID, row.id, { ...session, uploadId: "other" })).rejects.toThrow(
        "binding changed",
      );
    } finally {
      await db.delete(fileTransfers).where(eq(fileTransfers.id, row.id));
    }
  });

  test("abortMultipart discards the upload so list-parts then fails", async () => {
    const { service, backend } = makeService();
    const init = await service.initiateMultipart(OWNER_ID, {
      path: "outputs/run1/abort.dat",
      size: 10,
    });
    await backend.putUploadedPart(init.storageKey, init.uploadId, 1, Buffer.from("xxxxx"));
    await service.abortMultipart(OWNER_ID, {
      storageKey: init.storageKey,
      uploadId: init.uploadId,
      commitToken: init.commitToken,
    });
    await expect(
      service.listUploadParts(OWNER_ID, {
        storageKey: init.storageKey,
        uploadId: init.uploadId,
        commitToken: init.commitToken,
      }),
    ).rejects.toThrow(/NoSuchUpload/);
  });
});
