import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  agents,
  clusterFileRoots,
  createPgDb,
  dataAssetImports,
  dataAssets,
  dataAssetVersions,
  dataScanRequests,
  netdriveFiles,
  orgs,
  type PgDb,
  users,
} from "@kuintessence/db";
import { testDatabaseUrl } from "@kuintessence/db/testing";
import { eq, inArray } from "drizzle-orm";
import { FakeMinioBackend } from "../storage/minio-client.test";
import { PgDataImportCoordinator } from "./data-import-coordinator-drizzle";
import { type DataMarketActor, DataMarketService, type DataUploadPort } from "./data-market";
import { PgDataMarketRepository } from "./data-market-repository-drizzle";
import {
  DataMarketObjectUploadService,
  PgDataMarketObjectUploadRepository,
} from "./data-market-upload";
import { DataScanCoordinator } from "./data-scan-coordinator";
import { NetDriveService } from "./netdrive";

const TEST_DB_URL = testDatabaseUrl();
const ASSET_IDS = [
  "00000000-0000-4000-8000-00000000da01",
  "00000000-0000-4000-8000-00000000da02",
  "00000000-0000-4000-8000-00000000da03",
] as const;

const unavailableUploadPort: DataUploadPort = {
  async commitUploadSession() {
    throw new Error("not used by CP-local import tests");
  },
  async createUploadSession() {
    throw new Error("not used by CP-local import tests");
  },
  async getUploadSessionAsset() {
    throw new Error("not used by CP-local import tests");
  },
};

describe("PgDataMarketRepository", () => {
  let db: PgDb;
  let repository: PgDataMarketRepository;
  let providerOrgId: string;

  beforeAll(async () => {
    db = createPgDb(TEST_DB_URL);
    repository = new PgDataMarketRepository(db);
    const [org] = await db
      .insert(orgs)
      .values({ name: "test-data-market-provider-pagination" })
      .returning();
    if (!org) throw new Error("failed to create data market test organization");
    providerOrgId = org.id;

    await db.insert(dataAssets).values([
      {
        id: ASSET_IDS[0],
        providerOrgId,
        ownerKind: "provider",
        name: "Newest unrelated asset",
        metadata: { tags: ["unrelated"] },
        updatedAt: new Date("2026-08-12T03:00:00.000Z"),
      },
      {
        id: ASSET_IDS[1],
        providerOrgId,
        ownerKind: "provider",
        name: "Tagged asset A",
        metadata: { tags: ["climate"] },
        updatedAt: new Date("2026-08-12T02:00:00.000Z"),
      },
      {
        id: ASSET_IDS[2],
        providerOrgId,
        ownerKind: "provider",
        name: "Tagged asset B",
        metadata: { tags: ["climate", "simulation"] },
        updatedAt: new Date("2026-08-12T02:00:00.000Z"),
      },
    ]);
  });

  afterAll(async () => {
    await db.delete(dataAssets).where(inArray(dataAssets.id, [...ASSET_IDS]));
    await db.delete(orgs).where(eq(orgs.id, providerOrgId));
  });

  test("keeps private version labels and version searches in the owner's directory", async () => {
    const id = crypto.randomUUID();
    const [owner] = await db
      .insert(users)
      .values({ email: `${id}@example.test`, displayName: "Private owner", role: "user" })
      .returning();
    if (!owner) throw new Error("Missing private test owner");
    try {
      await db.insert(dataAssets).values({
        id,
        ownerKind: "user",
        ownerUserId: owner.id,
        name: "Sample",
        visibility: "private",
      });
      const backend = new FakeMinioBackend();
      const upload = new DataMarketObjectUploadService(
        new PgDataMarketObjectUploadRepository(db, backend.dataMarketImmutableBucket),
        backend,
      );
      const session = await upload.createUploadSession({
        assetId: id,
        version: "run-83",
        ownerUserId: owner.id,
        locationKind: "user-private-object",
        objectPath: "observations.csv",
        sizeBytes: 4,
        mediaType: "text/plain",
      });
      await backend.putStagingBlob(session.objectKey, Buffer.from("good"), "text/plain");
      await upload.commitUploadSession({ sessionId: session.id, ownerUserId: owner.id });
      const empty = crypto.randomUUID();
      expect(await repository.readyVersionSummaries([id, empty])).toEqual({
        [id]: { total: 1, latest: ["run-83"] },
        [empty]: { total: 0, latest: [] },
      });
      const query = { query: "run-83", privateOwnerId: owner.id };
      expect(await repository.listCatalogCandidates(query)).toMatchObject([
        { id, privateVersions: ["run-83"], privateReadyVersions: ["run-83"] },
      ]);
      expect(
        await repository.listCatalogCandidates({ ...query, privateOwnerId: crypto.randomUUID() }),
      ).toEqual([]);
      for (const key of [id.slice(-8).toUpperCase(), id, "observations.csv"]) {
        expect(await repository.listCatalogCandidates({ ...query, query: key })).toMatchObject([
          { id },
        ]);
        expect(
          await repository.listCatalogCandidates({
            query: key,
            privateOwnerId: crypto.randomUUID(),
          }),
        ).toEqual([]);
      }
      expect(
        await repository.listCatalogCandidates({ ...query, query: "observations.csv" }),
      ).toMatchObject([{ id, matchingPrivateVersions: ["run-83"] }]);
      expect(await repository.listCatalogCandidates({ ...query, query: id })).toMatchObject([
        { id, matchingPrivateVersions: [] },
      ]);
      expect(await repository.listCatalogCandidates({ query: "observations.csv" })).toEqual([]);
      expect(await repository.listCatalogCandidates({ query: "run-83" })).toEqual([]);
      expect(
        (await repository.listCatalogCandidates({ query: "Sample" })).find((row) => row.id === id)
          ?.privateVersions,
      ).toBeUndefined();
    } finally {
      await db.delete(dataAssets).where(eq(dataAssets.id, id));
      await db.delete(users).where(eq(users.id, owner.id));
    }
  });

  test("imports only the exact committed upload and replays the same receipt under concurrency", async () => {
    const [owner] = await db
      .insert(users)
      .values({ email: `${crypto.randomUUID()}@test.invalid`, displayName: "Owner", role: "user" })
      .returning();
    if (!owner) throw new Error("Missing test owner");
    try {
      const backend = new FakeMinioBackend();
      const upload = new DataMarketObjectUploadService(
        new PgDataMarketObjectUploadRepository(db, backend.dataMarketImmutableBucket),
        backend,
      );
      const session = await upload.createUploadSession({
        assetId: ASSET_IDS[0],
        version: "uploaded",
        ownerUserId: owner.id,
        locationKind: "platform-object",
        objectPath: "sample",
        sizeBytes: 4,
        mediaType: "text/plain",
      });
      await backend.putStagingBlob(session.objectKey, Buffer.from("good"), "text/plain");
      const version = await upload.commitUploadSession({
        sessionId: session.id,
        ownerUserId: owner.id,
      });
      const input = {
        assetId: ASSET_IDS[0],
        version: version.version,
        requesterId: owner.id,
        sessionId: session.id,
        idempotencyKey: "upload",
      };
      const pair = await Promise.all([
        repository.importCommittedUpload(input),
        repository.importCommittedUpload(input),
      ]);
      expect(pair.map((r) => r.replayed).sort()).toEqual([false, true]);
      expect(pair[0].dataImport.id).toBe(pair[1].dataImport.id);
      expect(pair[0].dataImport.sourceKind).toBe("platform-object");
      const repeated = await repository.importCommittedUpload({
        ...input,
        idempotencyKey: "another-click",
      });
      expect(repeated.replayed).toBe(true);
      expect(repeated.dataImport.id).toBe(pair[0].dataImport.id);
      for (const change of [
        { requesterId: crypto.randomUUID() },
        { assetId: ASSET_IDS[1] },
        { version: "different" },
      ]) {
        await expect(
          repository.importCommittedUpload({ ...input, ...change }),
        ).rejects.toMatchObject({ statusCode: 409 });
      }
    } finally {
      await db.delete(users).where(eq(users.id, owner.id));
    }
  });

  test("publishes a pinned NetDrive upload once and retains its referenced source", async () => {
    const [owner] = await db
      .insert(users)
      .values({ email: `${crypto.randomUUID()}@test.invalid`, role: "user" })
      .returning();
    if (!owner) throw new Error("Missing test owner");
    const backend = new FakeMinioBackend();
    const drive = new NetDriveService(db, backend, {
      commitSecret: "test-secret-test-secret-test-secret",
    });
    const market = new PgDataMarketRepository(db, { backend, retentionDays: 365 });
    try {
      const path = "inputs/sample.txt";
      const contentType = "text/plain";
      const upload = await drive.mintUploadUrl(owner.id, { path, size: 4, contentType });
      await backend.putBlob(upload.storageKey, Buffer.from("good"), contentType);
      const sha256 = await backend.sha256(upload.storageKey);
      if (!sha256) throw new Error("Missing test digest");
      const file = await drive.commitFile(owner.id, {
        path,
        contentType,
        storageKey: upload.storageKey,
        commitToken: upload.commitToken,
        size: 4,
        sha256,
      });
      const input = {
        assetId: ASSET_IDS[1],
        requesterId: owner.id,
        netdriveFileId: file.id,
        version: "from-drive",
        idempotencyKey: "copy",
      };
      await expect(
        market.importNetDriveFile({ ...input, requesterId: crypto.randomUUID() }),
      ).rejects.toMatchObject({ statusCode: 404 });
      const pair = await Promise.all([
        market.importNetDriveFile(input),
        market.importNetDriveFile(input),
      ]);
      expect(pair.map((r) => r.replayed).sort()).toEqual([false, true]);
      expect(pair[0].version.manifestDigest).toBe(sha256);
      expect(pair[0].dataImport.sourceKind).toBe("netdrive");
      expect(backend.copyAttempts).toHaveLength(1);
      await drive.deleteFile(owner.id, file.id);
      await drive.cleanDeletedVersions();
      expect(await backend.head(upload.storageKey)).not.toBeNull();
      expect((await market.importNetDriveFile(input)).dataImport.id).toBe(pair[0].dataImport.id);
      await expect(market.importNetDriveFile({ ...input, version: "other" })).rejects.toMatchObject(
        { statusCode: 409 },
      );
    } finally {
      await db.delete(dataAssetImports).where(eq(dataAssetImports.requesterUserId, owner.id));
      await db.delete(netdriveFiles).where(eq(netdriveFiles.ownerId, owner.id));
      await db.delete(users).where(eq(users.id, owner.id));
    }
  });

  test("filters provider assets by tag before stable pagination and count", async () => {
    const firstPage = await repository.listProviderAssets([providerOrgId], {
      tag: "climate",
      limit: 1,
      offset: 0,
    });
    const secondPage = await repository.listProviderAssets([providerOrgId], {
      tag: "climate",
      limit: 1,
      offset: 1,
    });

    for (const key of [ASSET_IDS[1], ASSET_IDS[1].slice(-8).toUpperCase()]) {
      const options = { query: key, limit: 10, offset: 0 };
      expect(await repository.listProviderAssets([providerOrgId], options)).toMatchObject({
        total: 1,
        assets: [{ id: ASSET_IDS[1] }],
      });
      expect(await repository.listProviderAssets([crypto.randomUUID()], options)).toEqual({
        total: 0,
        assets: [],
      });
    }
    expect(firstPage.total).toBe(2);
    expect(firstPage.assets.map((asset) => asset.id)).toEqual([ASSET_IDS[2]]);
    expect(secondPage.total).toBe(2);
    expect(secondPage.assets.map((asset) => asset.id)).toEqual([ASSET_IDS[1]]);
  });

  test("replays a CP-local import durably across service instances and rejects a reused key with different input", async () => {
    const suffix = crypto.randomUUID();
    const [owner] = await db
      .insert(users)
      .values({
        email: `data-market-idempotency-${suffix}@example.test`,
        orgId: providerOrgId,
        role: "org_admin",
      })
      .returning();
    if (!owner) throw new Error("failed to create CP data owner");
    const agentId = `data-market-agent-${suffix}`;
    await db.insert(agents).values({
      agentId,
      providerOrgId,
      schedulerType: "slurm",
      schedulerVersion: "23",
      siteName: "idempotency-test-site",
      status: "online",
    });
    const [root] = await db
      .insert(clusterFileRoots)
      .values({
        agentId,
        label: "Idempotency test root",
        path: `/data/${suffix}`,
        providerOrgId,
      })
      .returning();
    if (!root) throw new Error("failed to create cluster file root");
    await db
      .update(agents)
      .set({ topology: { managedDatasetRootIds: [root.id] } })
      .where(eq(agents.agentId, agentId));
    const [asset] = await db
      .insert(dataAssets)
      .values({
        createdBy: owner.id,
        name: `Idempotency dataset ${suffix}`,
        ownerKind: "provider",
        providerOrgId,
      })
      .returning();
    if (!asset) throw new Error("failed to create CP data asset");

    const actor: DataMarketActor = {
      orgId: providerOrgId,
      orgIds: [providerOrgId],
      role: "org_admin",
      userId: owner.id,
    };
    const source = {
      agentId,
      kind: "cp-local" as const,
      managedRootId: root.id,
      relativePath: "cohort/first",
    };
    let dispatchCount = 0;
    const coordinator = new DataScanCoordinator(
      new PgDataImportCoordinator(db),
      {
        pushDataScanRequest: () => {
          dispatchCount += 1;
          return true;
        },
      },
      { findByFingerprint: async () => null },
    );
    const createService = () =>
      new DataMarketService({
        dataScanCoordinator: coordinator,
        repository: new PgDataMarketRepository(db),
        uploadPort: unavailableUploadPort,
      });

    try {
      await db.update(agents).set({ topology: {} }).where(eq(agents.agentId, agentId));
      await expect(
        createService().startProviderImport(
          actor,
          { assetId: asset.id, source, version: "v1" },
          "cp-import-replay-key",
        ),
      ).rejects.toThrow("Agent has not registered this dataset root");
      expect(
        await db
          .select()
          .from(dataAssetVersions)
          .where(eq(dataAssetVersions.dataAssetId, asset.id)),
      ).toHaveLength(0);
      expect(
        await db
          .select()
          .from(dataAssetImports)
          .where(eq(dataAssetImports.requesterUserId, owner.id)),
      ).toHaveLength(0);
      expect(dispatchCount).toBe(0);
      await db
        .update(agents)
        .set({ topology: { managedDatasetRootIds: [root.id] } })
        .where(eq(agents.agentId, agentId));
      const first = await createService().startProviderImport(
        actor,
        { assetId: asset.id, source, version: "v1" },
        "cp-import-replay-key",
      );
      const replay = await createService().startProviderImport(
        actor,
        { assetId: asset.id, source, version: "v1" },
        "cp-import-replay-key",
      );

      expect(replay).toMatchObject({
        dataImport: { id: first.dataImport.id },
        replayed: true,
        version: { id: first.version.id },
      });
      expect(first.replayed).toBe(false);
      expect(dispatchCount).toBe(1);
      await db
        .update(dataAssetImports)
        .set({ errorMessage: "Agent scan failed", status: "failed" })
        .where(eq(dataAssetImports.id, first.dataImport.id));
      const failedReplay = await createService().startProviderImport(
        actor,
        { assetId: asset.id, source, version: "v1" },
        "cp-import-replay-key",
      );
      expect(failedReplay).toMatchObject({
        dataImport: { errorMessage: "Agent scan failed", status: "failed" },
        replayed: true,
      });
      expect(dispatchCount).toBe(1);

      await db
        .update(dataAssetImports)
        .set({ errorMessage: null, status: "completed" })
        .where(eq(dataAssetImports.id, first.dataImport.id));
      const completedReplay = await createService().startProviderImport(
        actor,
        { assetId: asset.id, source, version: "v1" },
        "cp-import-replay-key",
      );
      expect(completedReplay).toMatchObject({
        dataImport: { status: "completed" },
        replayed: true,
      });
      expect(dispatchCount).toBe(1);
      const imports = await db
        .select()
        .from(dataAssetImports)
        .where(eq(dataAssetImports.requesterUserId, owner.id));
      expect(imports).toHaveLength(1);

      await expect(
        createService().startProviderImport(
          actor,
          {
            assetId: asset.id,
            source: { ...source, relativePath: "cohort/different" },
            version: "conflicting-import",
          },
          "cp-import-replay-key",
        ),
      ).rejects.toMatchObject({ statusCode: 409 });
      const cancelInput = { assetId: asset.id, source, version: "cancel-test" };
      const pending = await createService().startProviderImport(
        actor,
        cancelInput,
        "cancel-import",
      );
      await expect(
        createService().cancelProviderImport(
          { ...actor, orgIds: [], orgId: null },
          asset.id,
          pending.dataImport.id,
        ),
      ).rejects.toThrow();
      await createService().cancelProviderImport(actor, asset.id, pending.dataImport.id);
      await createService().cancelProviderImport(actor, asset.id, pending.dataImport.id);
      const canceled = await createService().startProviderImport(
        actor,
        cancelInput,
        "cancel-import",
      );
      expect(canceled).toMatchObject({
        replayed: true,
        version: { status: "failed" },
        dataImport: { status: "canceled" },
      });
      const scan = await new PgDataImportCoordinator(db).getCpLocalScan(pending.dataImport.id);
      expect(scan?.status).toBe("failed");
      const withdrawn = await createService().startProviderImport(
        actor,
        { assetId: asset.id, source, version: "withdrawn-root" },
        "withdrawn-root",
      );
      await db
        .update(clusterFileRoots)
        .set({ enabled: false })
        .where(eq(clusterFileRoots.id, root.id));
      const scanStore = new PgDataImportCoordinator(db);
      const receipt = {
        requestId: withdrawn.dataImport.id,
        importId: withdrawn.dataImport.id,
        providerOrgId,
        agentId,
        managedRootId: root.id,
        relativePath: source.relativePath,
        manifestDigest: "a".repeat(64),
        contentHash: "a".repeat(64),
        sizeBytes: 1,
        format: "file",
        entries: [{ path: "x", digest: "a".repeat(64), sizeBytes: 1 }],
        scannedAt: new Date(),
        attestationPayload: "fixture",
        attestationSignature: "fixture",
      };
      await scanStore.acceptCpLocalScanAttestation(receipt);
      expect((await scanStore.getCpLocalScan(withdrawn.dataImport.id))?.status).toBe("failed");
      expect(
        await new PgDataMarketRepository(db).getVersionById(withdrawn.version.id),
      ).toMatchObject({ status: "failed", manifestDigest: null });
      await expect(
        scanStore.acceptCpLocalScanAttestation({
          ...receipt,
          requestId: pending.dataImport.id,
          importId: pending.dataImport.id,
        }),
      ).rejects.toMatchObject({ statusCode: 409 });
    } finally {
      await db.delete(dataAssets).where(eq(dataAssets.id, asset.id));
      await db.delete(clusterFileRoots).where(eq(clusterFileRoots.id, root.id));
      await db.delete(agents).where(eq(agents.agentId, agentId));
      await db.delete(users).where(eq(users.id, owner.id));
    }
  });

  test("repairs a missing scan request on idempotent replay without duplicating the import", async () => {
    const suffix = crypto.randomUUID();
    const [owner] = await db
      .insert(users)
      .values({
        email: `data-market-repair-${suffix}@example.test`,
        orgId: providerOrgId,
        role: "org_admin",
      })
      .returning();
    if (!owner) throw new Error("failed to create repair-import owner");
    const agentId = `data-market-repair-agent-${suffix}`;
    await db.insert(agents).values({
      agentId,
      providerOrgId,
      schedulerType: "slurm",
      schedulerVersion: "23",
      siteName: "repair-import-test-site",
      status: "online",
    });
    const [root] = await db
      .insert(clusterFileRoots)
      .values({
        agentId,
        label: "Repair import root",
        path: `/data/${suffix}`,
        providerOrgId,
      })
      .returning();
    if (!root) throw new Error("failed to create repair-import root");
    await db
      .update(agents)
      .set({ topology: { managedDatasetRootIds: [root.id] } })
      .where(eq(agents.agentId, agentId));
    const [asset] = await db
      .insert(dataAssets)
      .values({
        createdBy: owner.id,
        name: `Repair import dataset ${suffix}`,
        ownerKind: "provider",
        providerOrgId,
      })
      .returning();
    if (!asset) throw new Error("failed to create repair-import asset");
    const actor: DataMarketActor = {
      orgId: providerOrgId,
      orgIds: [providerOrgId],
      role: "org_admin",
      userId: owner.id,
    };
    const source = {
      agentId,
      kind: "cp-local" as const,
      managedRootId: root.id,
      relativePath: "cohort/repair",
    };

    try {
      const failingService = new DataMarketService({
        dataScanCoordinator: {
          requestScan: async () => {
            throw new Error("scan request persistence unavailable");
          },
        },
        repository: new PgDataMarketRepository(db),
        uploadPort: unavailableUploadPort,
      });
      await expect(
        failingService.startProviderImport(
          actor,
          { assetId: asset.id, source, version: "v1" },
          "cp-import-repair-key",
        ),
      ).rejects.toThrow("scan request persistence unavailable");

      let dispatchCount = 0;
      const recoveringService = new DataMarketService({
        dataScanCoordinator: new DataScanCoordinator(
          new PgDataImportCoordinator(db),
          {
            pushDataScanRequest: () => {
              dispatchCount += 1;
              return true;
            },
          },
          { findByFingerprint: async () => null },
        ),
        repository: new PgDataMarketRepository(db),
        uploadPort: unavailableUploadPort,
      });
      const replay = await recoveringService.startProviderImport(
        actor,
        { assetId: asset.id, source, version: "v1" },
        "cp-import-repair-key",
      );

      expect(replay).toMatchObject({ dispatchState: "dispatched", replayed: true });
      expect(dispatchCount).toBe(1);
      const [imports, versions, scans] = await Promise.all([
        db.select().from(dataAssetImports).where(eq(dataAssetImports.targetAssetId, asset.id)),
        db.select().from(dataAssetVersions).where(eq(dataAssetVersions.dataAssetId, asset.id)),
        db
          .select()
          .from(dataScanRequests)
          .where(eq(dataScanRequests.importId, replay.dataImport.id)),
      ]);
      expect(imports).toHaveLength(1);
      expect(versions).toHaveLength(1);
      expect(scans).toHaveLength(1);
    } finally {
      await db.delete(dataAssets).where(eq(dataAssets.id, asset.id));
      await db.delete(clusterFileRoots).where(eq(clusterFileRoots.id, root.id));
      await db.delete(agents).where(eq(agents.agentId, agentId));
      await db.delete(users).where(eq(users.id, owner.id));
    }
  });

  test("keeps a queued CP-local import pending until the reconnected Agent accepts dispatch", async () => {
    const suffix = crypto.randomUUID();
    const [owner] = await db
      .insert(users)
      .values({
        email: `data-market-queued-${suffix}@example.test`,
        orgId: providerOrgId,
        role: "org_admin",
      })
      .returning();
    if (!owner) throw new Error("failed to create queued-import owner");
    const agentId = `data-market-queued-agent-${suffix}`;
    await db.insert(agents).values({
      agentId,
      providerOrgId,
      schedulerType: "slurm",
      schedulerVersion: "23",
      siteName: "queued-import-test-site",
      status: "offline",
    });
    const [root] = await db
      .insert(clusterFileRoots)
      .values({
        agentId,
        label: "Queued import root",
        path: `/data/${suffix}`,
        providerOrgId,
      })
      .returning();
    if (!root) throw new Error("failed to create queued-import root");
    await db
      .update(agents)
      .set({ topology: { managedDatasetRootIds: [root.id] } })
      .where(eq(agents.agentId, agentId));
    const [asset] = await db
      .insert(dataAssets)
      .values({
        createdBy: owner.id,
        name: `Queued import dataset ${suffix}`,
        ownerKind: "provider",
        providerOrgId,
      })
      .returning();
    if (!asset) throw new Error("failed to create queued-import asset");

    let acceptsDispatch = false;
    const coordinator = new DataScanCoordinator(
      new PgDataImportCoordinator(db),
      {
        pushDataScanRequest: () => acceptsDispatch,
      },
      { findByFingerprint: async () => null },
    );
    const service = new DataMarketService({
      dataScanCoordinator: coordinator,
      repository: new PgDataMarketRepository(db),
      uploadPort: unavailableUploadPort,
    });
    const actor: DataMarketActor = {
      orgId: providerOrgId,
      orgIds: [providerOrgId],
      role: "org_admin",
      userId: owner.id,
    };

    try {
      const created = await service.startProviderImport(
        actor,
        {
          assetId: asset.id,
          source: {
            agentId,
            kind: "cp-local",
            managedRootId: root.id,
            relativePath: "cohort/queued",
          },
          version: "v1",
        },
        "cp-import-queued-key",
      );

      const [queued] = await db
        .select({ status: dataAssetImports.status })
        .from(dataAssetImports)
        .where(eq(dataAssetImports.id, created.dataImport.id));
      expect(queued?.status).toBe("pending");

      acceptsDispatch = true;
      await coordinator.onAgentConnected(agentId);

      const [running] = await db
        .select({ status: dataAssetImports.status })
        .from(dataAssetImports)
        .where(eq(dataAssetImports.id, created.dataImport.id));
      expect(running?.status).toBe("running");
    } finally {
      await db.delete(dataAssets).where(eq(dataAssets.id, asset.id));
      await db.delete(clusterFileRoots).where(eq(clusterFileRoots.id, root.id));
      await db.delete(agents).where(eq(agents.agentId, agentId));
      await db.delete(users).where(eq(users.id, owner.id));
    }
  });
});
