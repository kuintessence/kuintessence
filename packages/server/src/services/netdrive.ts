import { createHash } from "node:crypto";
import {
  auditLog,
  dataAssetFiles,
  dataAssetImports,
  federationOutbound,
  federationWorkflowInputExports,
  fileTransfers,
  jobs,
  netdriveFiles,
  netdriveReplicas,
  netdriveTransferLog,
  netdriveUploadReservations,
  type PgDb,
  userOrgMemberships,
  workflowArtifactFiles,
  workflowArtifacts,
  workflowExecutionJournal,
} from "@kuintessence/db";
import {
  AppError,
  createLogger,
  ErrorCode,
  type NetDriveCommitRequest,
  type NetDriveFile,
  type NetDriveListPartsRequest,
  type NetDriveListPartsResponse,
  type NetDriveMoveRequest,
  type NetDriveMultipartAbortRequest,
  type NetDriveMultipartCompleteRequest,
  type NetDriveMultipartInitRequest,
  type NetDrivePartUrlsRequest,
  type NetDrivePartUrlsResponse,
  type NetDriveUploadUrlRequest,
} from "@kuintessence/shared";
import { and, asc, desc, eq, gt, inArray, isNull, like, lte, sql } from "drizzle-orm";
import * as jose from "jose";
import type { Logger } from "pino";
import type { MinioBackend } from "../storage/minio-client";
import {
  lockCloudWrites,
  StorageQuotaService,
  type StorageQuotaTransaction,
} from "./storage-quota";

/**
 * NetDrive metadata service.
 *
 * Owns the file-metadata side of the NetDrive split:
 *
 *   1. `mintUploadUrl(ownerId, req)` allocates a synthetic storage key,
 *      asks the MinIO wrapper for a presigned PUT URL, and returns a
 *      `commitToken` that hashes (storage_key, owner_id, intended size,
 *      optional sha256). The token uses HS256 with `commitSecret`.
 *
 *   2. The client uploads bytes directly to MinIO via the presigned URL.
 *
 *   3. `commitFile(ownerId, req)` verifies the commit token, sanity-checks
 *      the actual blob via `head()`, and inserts a `netdrive_files` row.
 *
 *   4. `mintDownloadUrl(ownerId, fileId)` issues a presigned GET URL.
 *
 *   5. `softDelete(ownerId, fileId)` tombstones the row and queues an
 *      object-store delete (best-effort; final consistency is acceptable
 *      for the foundation slice).
 *
 * RBAC is enforced at the route layer; the service trusts the `ownerId`
 * argument it receives. Per-owner rows are scoped by `ownerId IS owner OR
 * caller has admin override` — the override is the route's responsibility.
 */

const STORAGE_PREFIX = "netdrive";
const DEFAULT_UPLOAD_TTL_SEC = 15 * 60;
const DEFAULT_DOWNLOAD_TTL_SEC = 15 * 60;
const DEFAULT_MULTIPART_PART_SIZE = 64 * 1024 * 1024;
const MIN_S3_PART_SIZE = 5 * 1024 * 1024;

export interface NetDriveServiceOptions {
  /** HS256 signing secret for the commit token. Distinct from JWT_SECRET. */
  commitSecret: string;
  /** Override TTLs — primarily for tests. */
  uploadTtlSec?: number;
  downloadTtlSec?: number;
  /**
   * Presign window for multipart init/part URLs. Isolated from `uploadTtlSec`
   * so the (longer) multipart TTL never widens the single-shot upload window.
   */
  multipartTtlSec?: number;
  /** Part size (bytes) for multipart uploads. Defaults to 64 MiB. Min 5 MiB (S3 rule). */
  multipartPartSize?: number;
  /**
   * Optional clock override for deterministic tests. Returns Date.now()
   * by default.
   */
  now?: () => number;
  /**
   * Optional logger. When omitted, the service builds its own pino logger
   * scoped to `netdrive-service` so failed best-effort transfer-log inserts
   * still surface in JSON logs without forcing every caller to wire one up.
   */
  logger?: Logger;
  /** Enforces the owner's current logical storage quota before bytes are accepted. */
  quotaGuard?: (ownerId: string, path: string, size: number) => Promise<void>;
}

type TransferDirection = "upload" | "download" | "mirror";
export type NetDriveReplicaStatus = "pending" | "syncing" | "available" | "failed";

interface RecordTransferInput {
  fileId: string | null;
  actorId: string | null;
  direction: TransferDirection;
  bytes: number;
  siteId?: string;
  context?: NetDriveTransferContext;
}

export interface NetDriveTransferContext {
  jobId?: string;
  workflowRunId?: string;
  netdriveFileIds?: string[];
}

export interface NetDriveCommitResult {
  file: NetDriveFile;
  replacedFiles: NetDriveFile[];
}

export interface RecordReplicaInput {
  ownerId: string;
  fileId: string;
  siteId: string;
  status?: NetDriveReplicaStatus;
  errorMessage?: string;
  context?: NetDriveTransferContext;
}

export type NetDriveCommitDb = Pick<
  PgDb,
  "select" | "insert" | "update" | "delete" | "execute" | "transaction"
>;

interface CommitTokenPayload extends jose.JWTPayload {
  path?: string;
  ownerId: string;
  storageKey: string;
  intendedSize: number;
  sha256?: string;
  /** Present only on multipart tokens; guards against cross-endpoint replay. */
  kind?: "multipart";
  uploadId?: string;
  partSize?: number;
}

export class NetDriveService {
  private readonly db: PgDb;
  private readonly minio: MinioBackend;
  private readonly commitSecret: Uint8Array;
  private readonly uploadTtlSec: number;
  private readonly downloadTtlSec: number;
  private readonly multipartTtlSec: number;
  private readonly multipartPartSize: number;
  private readonly now: () => number;
  private readonly logger: Logger;
  private readonly quotaGuard?: NetDriveServiceOptions["quotaGuard"];

  constructor(db: PgDb, minio: MinioBackend, opts: NetDriveServiceOptions) {
    this.db = db;
    this.minio = minio;
    this.commitSecret = new TextEncoder().encode(opts.commitSecret);
    this.uploadTtlSec = opts.uploadTtlSec ?? DEFAULT_UPLOAD_TTL_SEC;
    this.downloadTtlSec = opts.downloadTtlSec ?? DEFAULT_DOWNLOAD_TTL_SEC;
    this.multipartTtlSec = opts.multipartTtlSec ?? DEFAULT_UPLOAD_TTL_SEC;
    this.multipartPartSize = Math.max(
      opts.multipartPartSize ?? DEFAULT_MULTIPART_PART_SIZE,
      MIN_S3_PART_SIZE,
    );
    this.now = opts.now ?? (() => Date.now());
    this.logger = opts.logger ?? createLogger("netdrive-service");
    this.quotaGuard = opts.quotaGuard;
  }

  private async checkUploadQuota(
    tx: StorageQuotaTransaction,
    ownerId: string,
    path: string,
    size: number,
  ) {
    await lockCloudWrites(tx, ownerId);
    const checkedAt = new Date(this.now());
    await new StorageQuotaService(tx, () => checkedAt).assertCloudWriteAllowed(ownerId, path, size);
  }

  // Advisory only. File hashing may take time, so reserving and committing each recheck quota.
  async preflightUpload(ownerId: string, path: string, size: number): Promise<void> {
    await this.quotaGuard?.(ownerId, path, size);
    await this.db.transaction((tx) => this.checkUploadQuota(tx, ownerId, path, size));
  }

  private async reserveUpload(
    ownerId: string,
    path: string,
    size: number,
    storageKey: string,
    expiresAt: string,
    generated = false,
  ) {
    await this.db.transaction(async (tx) => {
      await this.checkUploadQuota(tx, ownerId, path, size);
      const rows = await tx
        .insert(netdriveUploadReservations)
        .values({ ownerId, path, size, storageKey, generated, expiresAt: new Date(expiresAt) })
        .onConflictDoUpdate({
          target: netdriveUploadReservations.storageKey,
          set: { expiresAt: new Date(expiresAt) },
          setWhere: and(
            eq(netdriveUploadReservations.ownerId, ownerId),
            eq(netdriveUploadReservations.path, path),
            eq(netdriveUploadReservations.size, size),
          ),
        })
        .returning({ key: netdriveUploadReservations.storageKey });
      if (!rows.length)
        throw new AppError(ErrorCode.FORBIDDEN, "Upload reservation binding changed", 403);
    });
  }

  async pruneExpiredReservations(): Promise<void> {
    const holds = netdriveUploadReservations;
    const expired = and(
      lte(holds.expiresAt, new Date(this.now())),
      sql`not exists (select 1 from ${fileTransfers} where ${fileTransfers.userId} = ${holds.ownerId}
        and ${fileTransfers.state} not in ('succeeded', 'cancelled')
        and ${fileTransfers.resumeSession}->>'storageKey' = ${holds.storageKey})`,
    );
    let after: string | undefined;
    for (;;) {
      const candidates = await this.db
        .select({ storageKey: holds.storageKey, ownerId: holds.ownerId })
        .from(holds)
        .where(and(expired, after ? gt(holds.storageKey, after) : undefined))
        .orderBy(asc(holds.storageKey))
        .limit(25);
      if (!candidates.length) return;
      for (const candidate of candidates) {
        after = candidate.storageKey;
        try {
          await this.db.transaction(async (tx) => {
            await tx.execute(
              sql`select pg_advisory_xact_lock(hashtextextended(${candidate.storageKey}, 0))`,
            );
            await lockCloudWrites(tx, candidate.ownerId);
            const where = and(eq(holds.storageKey, candidate.storageKey), expired);
            const [hold] = await tx.select().from(holds).where(where).for("update");
            if (!hold) return;
            const [receipt] = await tx
              .select({ id: netdriveFiles.id })
              .from(netdriveFiles)
              .where(eq(netdriveFiles.storageKey, hold.storageKey))
              .limit(1);
            if (!receipt) {
              if (!hold.generated) await this.minio.abortIncompleteNetDriveUploads(hold.storageKey);
              let stat = await this.minio.head(hold.storageKey);
              while (stat) {
                if (!stat.versionId || stat.versionId === "null")
                  throw new Error("Upload has no storage version");
                await this.minio.delete(hold.storageKey, stat.versionId);
                const removed = stat.versionId;
                stat = await this.minio.head(hold.storageKey);
                if (stat?.versionId === removed) throw new Error("Upload version still visible");
              }
            }
            await tx.delete(holds).where(where);
          });
        } catch (err) {
          this.logger.warn(
            { err, storageKey: candidate.storageKey },
            "Expired upload cleanup will retry",
          );
        }
      }
    }
  }

  private async beginReservedUpload(
    ownerId: string,
    path: string,
    size: number,
    key: string,
    expiresAt: string,
    contentType: string,
  ) {
    await this.reserveUpload(ownerId, path, size, key, expiresAt);
    // Keep the reservation after an uncertain CreateMultipartUpload response.
    return this.db.transaction(async (tx) => {
      const [hold] = await tx
        .select({ key: netdriveUploadReservations.storageKey })
        .from(netdriveUploadReservations)
        .where(eq(netdriveUploadReservations.storageKey, key))
        .for("update");
      if (!hold) throw new AppError(ErrorCode.VALIDATION_ERROR, "Upload reservation expired", 409);
      return this.minio.createMultipartUpload(key, contentType);
    });
  }

  /** Mint a presigned PUT URL + commit token. */
  async mintUploadUrl(
    ownerId: string,
    req: NetDriveUploadUrlRequest,
  ): Promise<{
    uploadUrl: string;
    storageKey: string;
    commitToken: string;
    expiresAt: string;
  }> {
    await this.quotaGuard?.(ownerId, req.path, req.size);
    // Presigned URLs can cross institutions; object keys must not contain the owner identity.
    const storageKey = `${STORAGE_PREFIX}/objects/${crypto.randomUUID()}`;
    const contentType = req.contentType ?? "application/octet-stream";
    const expiresAt = new Date(this.now() + this.uploadTtlSec * 1000).toISOString();

    const { uploadId } = await this.beginReservedUpload(
      ownerId,
      req.path,
      req.size,
      storageKey,
      expiresAt,
      contentType,
    );
    // An expired or completed uploadId cannot write a late version of the published file.
    const uploadUrl = await this.minio.presignUploadPart(
      storageKey,
      uploadId,
      1,
      this.uploadTtlSec,
    );
    const tokenPayload: CommitTokenPayload = {
      path: req.path,
      ownerId,
      storageKey,
      intendedSize: req.size,
      uploadId,
    };
    if (req.sha256) tokenPayload.sha256 = req.sha256;
    const commitToken = await new jose.SignJWT(tokenPayload)
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime(Math.floor(Date.parse(expiresAt) / 1000))
      .sign(this.commitSecret);

    return { uploadUrl, storageKey, commitToken, expiresAt };
  }

  /** Begin a resumable multipart upload; returns uploadId + a multipart commit token. */
  async initiateMultipart(
    ownerId: string,
    req: NetDriveMultipartInitRequest,
  ): Promise<{
    storageKey: string;
    uploadId: string;
    commitToken: string;
    partSize: number;
    expiresAt: string;
  }> {
    if (req.size > 0) {
      await this.quotaGuard?.(ownerId, req.path, req.size);
    }
    const storageKey = `${STORAGE_PREFIX}/objects/${crypto.randomUUID()}`;
    const contentType = req.contentType ?? "application/octet-stream";
    const expiresAt = new Date(this.now() + this.multipartTtlSec * 1000).toISOString();

    const { uploadId } = await this.beginReservedUpload(
      ownerId,
      req.path,
      req.size,
      storageKey,
      expiresAt,
      contentType,
    );

    const tokenPayload: CommitTokenPayload = {
      kind: "multipart",
      path: req.path,
      ownerId,
      storageKey,
      uploadId,
      intendedSize: req.size,
      partSize: this.multipartPartSize,
    };
    const commitToken = await new jose.SignJWT(tokenPayload)
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime(Math.floor(Date.parse(expiresAt) / 1000))
      .sign(this.commitSecret);

    return { storageKey, uploadId, commitToken, partSize: this.multipartPartSize, expiresAt };
  }

  /** Internal only: called after restoring an owner-bound, reauthorized database transfer session. */
  async restoreMultipartSession(
    ownerId: string,
    session: {
      storageKey: string;
      uploadId: string;
      partSize: number;
      size: number;
      target: string;
    },
    renewReservation = true,
  ) {
    if (
      !/^netdrive\/objects\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(
        session.storageKey,
      ) ||
      !session.uploadId ||
      !Number.isSafeInteger(session.partSize) ||
      session.partSize < MIN_S3_PART_SIZE
    )
      throw new Error("Invalid persisted multipart session");
    if (renewReservation) {
      const [committed] = await this.db
        .select({ id: netdriveFiles.id })
        .from(netdriveFiles)
        .where(
          and(eq(netdriveFiles.storageKey, session.storageKey), eq(netdriveFiles.ownerId, ownerId)),
        )
        .limit(1);
      if (!committed)
        await this.reserveUpload(
          ownerId,
          session.target,
          session.size,
          session.storageKey,
          new Date(this.now() + this.multipartTtlSec * 1000).toISOString(),
        );
    }
    const commitToken = await new jose.SignJWT({
      kind: "multipart",
      path: session.target,
      ownerId,
      storageKey: session.storageKey,
      uploadId: session.uploadId,
      intendedSize: session.size,
      partSize: session.partSize,
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime(Math.floor(this.now() / 1000) + this.multipartTtlSec)
      .sign(this.commitSecret);
    return {
      storageKey: session.storageKey,
      uploadId: session.uploadId,
      partSize: session.partSize,
      commitToken,
    };
  }

  /** Verify the commit token and persist a `netdrive_files` row. */
  async commitFile(
    ownerId: string,
    req: NetDriveCommitRequest,
    context?: NetDriveTransferContext,
  ): Promise<NetDriveFile> {
    return (await this.commitFileWithReplacements(ownerId, req, context)).file;
  }

  async commitFileWithReplacements(
    ownerId: string,
    req: NetDriveCommitRequest,
    context?: NetDriveTransferContext,
    onCommit?: (result: NetDriveCommitResult, db: NetDriveCommitDb) => Promise<void>,
  ): Promise<NetDriveCommitResult> {
    await this.quotaGuard?.(ownerId, req.path, req.size);
    let payload: CommitTokenPayload;
    try {
      const verified = await jose.jwtVerify<CommitTokenPayload>(req.commitToken, this.commitSecret);
      payload = verified.payload;
    } catch {
      throw new AppError(ErrorCode.VALIDATION_ERROR, "Invalid or expired commit token", 400);
    }

    if (payload.ownerId !== ownerId) {
      throw new AppError(ErrorCode.FORBIDDEN, "Commit token owner mismatch", 403);
    }
    if (payload.storageKey !== req.storageKey) {
      throw new AppError(ErrorCode.VALIDATION_ERROR, "Commit token storage key mismatch", 400);
    }
    if (payload.kind || payload.path !== req.path || payload.intendedSize !== req.size) {
      throw new AppError(ErrorCode.VALIDATION_ERROR, "Commit token size mismatch", 400);
    }
    if (payload.sha256 && payload.sha256.toLowerCase() !== req.sha256.toLowerCase()) {
      throw new AppError(ErrorCode.VALIDATION_ERROR, "Commit token sha256 mismatch", 400);
    }

    return this.finalizeUpload(ownerId, req, payload.uploadId, context, onCommit);
  }

  /**
   * Shared commit tail: tombstone any live (owner, path) row, insert the new
   * netdrive_files row, and record the upload bytes in the same transaction. Used by both
   * single-shot `commitFile` and `completeMultipart`.
   */
  private async persistCommittedFile(
    ownerId: string,
    args: {
      path: string;
      size: number;
      sha256: string;
      contentType: string;
      etag: string | null;
      storageKey: string;
      storageVersionId?: string | null;
    },
    context?: NetDriveTransferContext,
    db: NetDriveCommitDb = this.db,
    recordUpload = true,
    onCommit?: (result: NetDriveCommitResult, db: NetDriveCommitDb) => Promise<void>,
  ): Promise<NetDriveCommitResult> {
    const persist = async (tx: NetDriveCommitDb) => {
      await lockCloudWrites(tx, ownerId);
      const [receipt] = await tx
        .select()
        .from(netdriveFiles)
        .where(eq(netdriveFiles.storageKey, args.storageKey))
        .limit(1);
      if (receipt) {
        if (
          receipt.deletedAt ||
          receipt.ownerId !== ownerId ||
          receipt.path !== args.path ||
          receipt.size !== args.size ||
          receipt.sha256 !== args.sha256.toLowerCase() ||
          receipt.storageVersionId !== (args.storageVersionId ?? null) ||
          receipt.contentType !== args.contentType
        ) {
          throw new AppError(ErrorCode.VALIDATION_ERROR, "Committed upload binding changed", 409);
        }
        return { file: rowToFile(receipt), replacedFiles: [] };
      }
      await tx
        .delete(netdriveUploadReservations)
        .where(
          and(
            eq(netdriveUploadReservations.storageKey, args.storageKey),
            eq(netdriveUploadReservations.ownerId, ownerId),
          ),
        );
      await new StorageQuotaService(tx, () => new Date(this.now())).assertCloudWriteAllowed(
        ownerId,
        args.path,
        args.size,
      );
      // Soft-delete-aware uniqueness: we allow the same `(owner_id, path)`
      // to be re-uploaded as long as the prior row is tombstoned. To keep
      // active uniqueness we tombstone any existing live row first.
      const publicationTime = sql`date_trunc('milliseconds', clock_timestamp() at time zone 'UTC')`;
      const replacedRows = await tx
        .update(netdriveFiles)
        .set({ deletedAt: publicationTime, cleanupAfter: new Date(this.now()) })
        .where(
          and(
            eq(netdriveFiles.ownerId, ownerId),
            eq(netdriveFiles.path, args.path),
            isNull(netdriveFiles.deletedAt),
          ),
        )
        .returning();

      const [row] = await tx
        .insert(netdriveFiles)
        .values({
          ownerId,
          path: args.path,
          size: args.size,
          sha256: args.sha256.toLowerCase(),
          contentType: args.contentType,
          etag: args.etag,
          storageKey: args.storageKey,
          storageVersionId: args.storageVersionId,
          createdAt: replacedRows[0]?.deletedAt ?? publicationTime,
          mtime: new Date(this.now()),
        })
        .returning();

      if (!row) {
        throw new AppError(ErrorCode.INTERNAL_ERROR, "Failed to insert netdrive_files row", 500);
      }

      if (recordUpload) {
        await this.insertTransfer(tx, {
          fileId: row.id,
          actorId: ownerId,
          direction: "upload",
          bytes: row.size,
          context,
        });
      }
      const result = { file: rowToFile(row), replacedFiles: replacedRows.map(rowToFile) };
      await onCommit?.(result, tx);
      return result;
    };
    return db === this.db ? this.db.transaction(persist) : persist(db);
  }

  async stageGeneratedFile(
    ownerId: string,
    runId: string,
    id: string,
    bytes: Buffer,
    sha256: string,
    named?: { relativePath: string; contentType: string },
  ) {
    const path = `workflows/${runId}/generated/${named?.relativePath ?? id + ".json"}`;
    const storageKey = `netdrive/objects/${id}`;
    const contentType = named?.contentType ?? "application/json";
    const [existing] = await this.db
      .select()
      .from(netdriveFiles)
      .where(eq(netdriveFiles.storageKey, storageKey))
      .limit(1);
    if (existing) {
      if (
        existing.ownerId !== ownerId ||
        existing.path !== path ||
        existing.sha256 !== sha256 ||
        existing.deletedAt ||
        !existing.storageVersionId
      )
        throw new AppError(ErrorCode.VALIDATION_ERROR, "Generated file binding changed", 409);
      return {
        path,
        storageKey,
        contentType,
        etag: existing.etag,
        storageVersionId: existing.storageVersionId,
        size: existing.size,
        sha256,
      };
    }
    await this.reserveUpload(
      ownerId,
      path,
      bytes.length,
      storageKey,
      new Date(this.now() + this.uploadTtlSec * 1000).toISOString(),
      true,
    );
    // The reservation survives a crash during PUT. Its row lock excludes the expiry worker.
    return this.db.transaction(async (tx) => {
      const [hold] = await tx
        .select()
        .from(netdriveUploadReservations)
        .where(eq(netdriveUploadReservations.storageKey, storageKey))
        .for("update");
      if (!hold?.generated || hold.ownerId !== ownerId)
        throw new Error("Generated upload reservation expired");
      let stat = await this.minio.head(storageKey);
      if (!stat) {
        await this.minio.putBlob(storageKey, bytes, contentType);
        stat = await this.minio.head(storageKey);
      }
      if (
        !stat?.versionId ||
        stat.versionId === "null" ||
        stat.size !== bytes.length ||
        (await this.minio.sha256(storageKey, stat.versionId)) !== sha256
      )
        throw new AppError(ErrorCode.VALIDATION_ERROR, "Generated object verification failed", 409);
      return {
        path,
        storageKey,
        contentType,
        etag: stat.etag,
        storageVersionId: stat.versionId,
        size: bytes.length,
        sha256,
      };
    });
  }

  async publishGeneratedFile(
    ownerId: string,
    blob: Awaited<ReturnType<NetDriveService["stageGeneratedFile"]>>,
    tx: NetDriveCommitDb,
    onCommit: (result: NetDriveCommitResult, db: NetDriveCommitDb) => Promise<void>,
  ) {
    await lockCloudWrites(tx, ownerId);
    if (!(await this.minio.head(blob.storageKey, blob.storageVersionId)))
      throw new AppError(ErrorCode.NOT_FOUND, "Generated object version expired", 409);
    return this.persistCommittedFile(ownerId, blob, undefined, tx, false, onCommit);
  }

  async readGenerateFile(ownerId: string, fileId: string): Promise<string> {
    const { bytes } = await this.readWorkflowFile(ownerId, fileId);
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  }

  async readWorkflowFile(ownerId: string, fileId: string) {
    const file = await this.getFile(ownerId, fileId);
    if (!file) throw new AppError(ErrorCode.NOT_FOUND, "Workflow input file not found", 404);
    const maxBytes = 8 * 1024 * 1024;
    if (!file.storageVersionId || file.storageVersionId === "null" || file.size > maxBytes)
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        "Generate requires a versioned file of at most 8 MiB",
        400,
      );
    const bytes = await this.minio.getBlob(file.storageKey, file.storageVersionId, maxBytes);
    if (
      bytes.length !== file.size ||
      createHash("sha256").update(bytes).digest("hex") !== file.sha256
    )
      throw new AppError(ErrorCode.VALIDATION_ERROR, "Generate input digest mismatch", 409);
    return { bytes, contentType: file.contentType };
  }

  async getFile(ownerId: string, fileId: string): Promise<NetDriveFile | null> {
    const [row] = await this.db
      .select()
      .from(netdriveFiles)
      .where(
        and(
          eq(netdriveFiles.id, fileId),
          eq(netdriveFiles.ownerId, ownerId),
          isNull(netdriveFiles.deletedAt),
        ),
      )
      .limit(1);
    return row ? rowToFile(row) : null;
  }

  async findFilesByPath(ownerId: string, path: string, limit = 2): Promise<NetDriveFile[]> {
    const rows = await this.db
      .select()
      .from(netdriveFiles)
      .where(
        and(
          eq(netdriveFiles.ownerId, ownerId),
          eq(netdriveFiles.path, path),
          isNull(netdriveFiles.deletedAt),
        ),
      )
      .orderBy(desc(netdriveFiles.createdAt), desc(netdriveFiles.id))
      .limit(limit);
    return rows.map(rowToFile);
  }

  /** Authorization-scoped lookup by id. Callers must check access before returning it. */
  async getFileById(fileId: string): Promise<NetDriveFile | null> {
    const [row] = await this.db
      .select()
      .from(netdriveFiles)
      .where(and(eq(netdriveFiles.id, fileId), isNull(netdriveFiles.deletedAt)))
      .limit(1);
    return row ? rowToFile(row) : null;
  }

  /** Owner-scoped, prefix-filtered, paginated listing. */
  async listFiles(
    ownerId: string,
    opts: { prefix?: string; limit: number; offset: number },
  ): Promise<{ files: NetDriveFile[]; total: number }> {
    const filters = [eq(netdriveFiles.ownerId, ownerId), isNull(netdriveFiles.deletedAt)];
    if (opts.prefix) {
      // ESCAPE the like-meta chars so a user can list `dir%suspicious/` without
      // accidentally matching every other prefix. Drizzle's `like()` does not
      // do this for us.
      const escaped = opts.prefix.replace(/[\\%_]/g, (c) => `\\${c}`);
      filters.push(like(netdriveFiles.path, `${escaped}%`));
    }
    const where = and(...filters);

    const rows = await this.db
      .select()
      .from(netdriveFiles)
      .where(where)
      .orderBy(desc(netdriveFiles.createdAt), desc(netdriveFiles.id))
      .limit(opts.limit)
      .offset(opts.offset);

    const totalRow = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(netdriveFiles)
      .where(where);
    const total = totalRow[0]?.count ?? 0;

    return { files: rows.map(rowToFile), total };
  }

  async listFilesByIds(
    fileIds: string[],
    opts: { prefix?: string; limit: number; offset: number },
  ): Promise<{ files: NetDriveFile[]; total: number }> {
    if (fileIds.length === 0) return { files: [], total: 0 };
    const filters = [inArray(netdriveFiles.id, fileIds), isNull(netdriveFiles.deletedAt)];
    if (opts.prefix) {
      const escaped = opts.prefix.replace(/[\\%_]/g, (c) => `\\${c}`);
      filters.push(like(netdriveFiles.path, `${escaped}%`));
    }
    const where = and(...filters);
    const rows = await this.db
      .select()
      .from(netdriveFiles)
      .where(where)
      .orderBy(desc(netdriveFiles.createdAt), desc(netdriveFiles.id))
      .limit(opts.limit)
      .offset(opts.offset);
    const totalRow = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(netdriveFiles)
      .where(where);
    return { files: rows.map(rowToFile), total: totalRow[0]?.count ?? 0 };
  }

  /** Mint a presigned GET URL for a previously committed file. */
  async mintDownloadUrl(
    ownerId: string,
    fileId: string,
    context?: NetDriveTransferContext,
  ): Promise<{ downloadUrl: string; expiresAt: string }> {
    const file = await this.requireOwnedFile(ownerId, fileId);
    return this.mintDownloadUrlForAuthorizedFile(ownerId, file, context);
  }

  async mintDownloadUrlForAuthorizedFile(
    actorId: string,
    file: NetDriveFile,
    context?: NetDriveTransferContext,
  ): Promise<{ downloadUrl: string; expiresAt: string }> {
    const url = await this.minio.presignDownload(
      file.storageKey,
      this.downloadTtlSec,
      filenameFromPath(file.path),
      file.storageVersionId ?? undefined,
    );
    const expiresAt = new Date(this.now() + this.downloadTtlSec * 1000).toISOString();

    // minting the download URL is the latest authoritative point
    // before bytes leave the platform; we count the file's full size as the
    // download payload. The presigned URL could theoretically be unused, but
    // the dashboard treats this as "the user asked to pull bytes" which is
    // the right granularity for CP-side accounting. Best-effort insert.
    await this.recordTransfer({
      fileId: file.id,
      actorId,
      direction: "download",
      bytes: file.size,
      context: {
        ...context,
        netdriveFileIds: context?.netdriveFileIds ?? [file.id],
      },
    });

    return { downloadUrl: url, expiresAt };
  }

  async recordReplica(input: RecordReplicaInput): Promise<void> {
    const siteId = input.siteId.trim();
    if (!siteId) {
      throw new AppError(ErrorCode.VALIDATION_ERROR, "Replica siteId is required", 400);
    }
    await this.db.transaction(async (tx) => {
      // Lock the file even on the first report when there is no replica row to lock yet.
      const [file] = await tx
        .select()
        .from(netdriveFiles)
        .where(
          and(
            eq(netdriveFiles.id, input.fileId),
            eq(netdriveFiles.ownerId, input.ownerId),
            isNull(netdriveFiles.deletedAt),
          ),
        )
        .for("update");
      if (!file) throw new AppError(ErrorCode.NOT_FOUND, "NetDrive file not found", 404);
      const [previous] = await tx
        .select()
        .from(netdriveReplicas)
        .where(and(eq(netdriveReplicas.fileId, file.id), eq(netdriveReplicas.siteId, siteId)));
      const now = new Date(this.now());
      const state = {
        status: input.status ?? "available",
        size: file.size,
        sha256: file.sha256,
        errorMessage: input.errorMessage ?? null,
        lastSeenAt: now,
        updatedAt: now,
      };
      await tx
        .insert(netdriveReplicas)
        .values({ fileId: file.id, siteId, ...state })
        .onConflictDoUpdate({
          target: [netdriveReplicas.fileId, netdriveReplicas.siteId],
          set: state,
        });
      if (
        state.status === "available" &&
        (previous?.status !== "available" ||
          previous.sha256 !== file.sha256 ||
          previous.size !== file.size)
      ) {
        await this.insertTransfer(tx, {
          fileId: file.id,
          actorId: input.ownerId,
          direction: "mirror",
          bytes: file.size,
          siteId,
          context: input.context,
        });
      }
    });
  }

  async movePersonalFile(
    ownerId: string,
    orgId: string | null,
    { fileId, from, to }: NetDriveMoveRequest,
  ): Promise<NetDriveFile> {
    return this.db.transaction(async (tx) => {
      await lockCloudWrites(tx, ownerId);
      const current = and(
        eq(netdriveFiles.id, fileId),
        eq(netdriveFiles.ownerId, ownerId),
        isNull(netdriveFiles.deletedAt),
      );
      const [file] = await tx.select().from(netdriveFiles).where(current).for("update");
      if (!file) throw new AppError(ErrorCode.NOT_FOUND, "NetDrive file not found", 404);
      if (file.path === to) return rowToFile(file);
      if (file.path !== from) {
        throw new AppError(ErrorCode.VALIDATION_ERROR, "File path changed", 409, {
          reason: "NETDRIVE_PATH_CHANGED",
        });
      }
      const [collision] = await tx
        .select({ id: netdriveFiles.id })
        .from(netdriveFiles)
        .where(
          and(
            eq(netdriveFiles.ownerId, ownerId),
            isNull(netdriveFiles.deletedAt),
            sql`(${netdriveFiles.path} = ${to}
            or starts_with(${netdriveFiles.path}, ${`${to}/`})
            or starts_with(${to}, ${netdriveFiles.path} || '/'))`,
          ),
        )
        .limit(1);
      if (collision) {
        throw new AppError(ErrorCode.VALIDATION_ERROR, "File or directory already exists", 409, {
          reason: "NETDRIVE_PATH_EXISTS",
        });
      }
      const now = new Date(this.now());
      const holds = netdriveUploadReservations;
      const [refs] = await tx
        .select({
          busy: sql<boolean>`${fileHasReferences(file, now)}
            or exists (select 1 from ${holds}
              where ${holds.ownerId} = ${ownerId} and ${holds.expiresAt} > ${now.toISOString()}::timestamptz
              and (${holds.path} in (${from}, ${to}) or starts_with(${holds.path}, ${`${to}/`})
                or starts_with(${to}, ${holds.path} || '/')))
            or exists (select 1 from ${fileTransfers} where ${fileTransfers.userId} = ${ownerId}
              and ${fileTransfers.direction} = 'cluster_to_cloud'
              and ${fileTransfers.target} in (${from}, ${to}))`,
        })
        .from(netdriveFiles)
        .where(current);
      if (!refs || refs.busy || !file.storageKey.startsWith(`${STORAGE_PREFIX}/objects/`)) {
        throw new AppError(ErrorCode.VALIDATION_ERROR, "File path is in use", 409, {
          reason: "NETDRIVE_PATH_IN_USE",
        });
      }
      const [moved] = await tx.update(netdriveFiles).set({ path: to }).where(current).returning();
      if (!moved) throw new AppError(ErrorCode.NOT_FOUND, "NetDrive file not found", 404);
      await tx.insert(auditLog).values({
        actor: ownerId,
        orgId,
        action: "netdrive.file.move",
        target: fileId,
        diff: { before: { path: from }, after: { path: to } },
      });
      return rowToFile(moved);
    });
  }

  async deleteFile(ownerId: string, fileId: string, expectedPath?: string): Promise<NetDriveFile> {
    const [row] = await this.db
      .update(netdriveFiles)
      .set({
        deletedAt: sql`clock_timestamp() at time zone 'UTC'`,
        cleanupAfter: new Date(this.now()),
      })
      .where(
        and(
          eq(netdriveFiles.id, fileId),
          expectedPath === undefined ? undefined : eq(netdriveFiles.path, expectedPath),
          eq(netdriveFiles.ownerId, ownerId),
          isNull(netdriveFiles.deletedAt),
        ),
      )
      .returning();
    if (!row) throw new AppError(ErrorCode.NOT_FOUND, "NetDrive file not found", 404);
    return rowToFile(row);
  }

  async cleanDeletedVersions(): Promise<void> {
    const now = new Date(this.now());
    // Lock one receipt at a time. A slow or interrupted delete leaves the retry durable.
    for (let n = 0; n < 25; n++) {
      const processed = await this.db.transaction(async (tx) => {
        const [file] = await tx
          .select()
          .from(netdriveFiles)
          .where(
            and(lte(netdriveFiles.cleanupAfter, now), sql`${netdriveFiles.deletedAt} is not null`),
          )
          .orderBy(asc(netdriveFiles.cleanupAfter))
          .limit(1)
          .for("update", { skipLocked: true });
        if (!file) return false;
        let next: Date | null = null;
        // Other namespaces have their own publication / retention rules. Never delete a key without a trusted version.
        if (
          file.storageKey.startsWith("netdrive/objects/") &&
          file.storageVersionId &&
          file.storageVersionId !== "null"
        ) {
          const [refs] = await tx
            .select({
              held: sql<boolean>`${fileHasReferences(file, now)}
                or exists(select 1 from ${netdriveFiles} where ${netdriveFiles.storageKey} = ${file.storageKey} and ${netdriveFiles.storageVersionId} = ${file.storageVersionId} and ${netdriveFiles.deletedAt} is null)`,
            })
            .from(netdriveFiles)
            .where(eq(netdriveFiles.id, file.id));
          if (refs?.held) next = new Date(now.getTime() + 86_400_000);
          else {
            try {
              await this.minio.delete(file.storageKey, file.storageVersionId);
            } catch (err) {
              next = new Date(now.getTime() + 60_000);
              this.logger.warn({ err, fileId: file.id }, "NetDrive version deletion will retry");
            }
          }
        }
        await tx
          .update(netdriveFiles)
          .set({ cleanupAfter: next })
          .where(eq(netdriveFiles.id, file.id));
        return true;
      });
      if (!processed) break;
    }
  }

  /**
   * Verify a multipart commit token against the supplied (ownerId, storageKey,
   * uploadId). Throws AppError on any mismatch. Returns the decoded payload.
   */
  private async verifyMultipartToken(
    ownerId: string,
    commitToken: string,
    storageKey: string,
    uploadId: string,
  ): Promise<CommitTokenPayload> {
    let payload: CommitTokenPayload;
    try {
      const verified = await jose.jwtVerify<CommitTokenPayload>(commitToken, this.commitSecret);
      payload = verified.payload;
    } catch {
      throw new AppError(ErrorCode.VALIDATION_ERROR, "Invalid or expired commit token", 400);
    }
    if (payload.kind !== "multipart") {
      throw new AppError(ErrorCode.VALIDATION_ERROR, "Not a multipart commit token", 400);
    }
    if (payload.ownerId !== ownerId) {
      throw new AppError(ErrorCode.FORBIDDEN, "Commit token owner mismatch", 403);
    }
    if (payload.storageKey !== storageKey) {
      throw new AppError(ErrorCode.VALIDATION_ERROR, "Commit token storage key mismatch", 400);
    }
    if (payload.uploadId !== uploadId) {
      throw new AppError(ErrorCode.VALIDATION_ERROR, "Commit token uploadId mismatch", 400);
    }
    return payload;
  }

  /** Presign PUT URLs for the requested part numbers. */
  async mintPartUrls(
    ownerId: string,
    req: NetDrivePartUrlsRequest,
  ): Promise<NetDrivePartUrlsResponse> {
    await this.verifyMultipartToken(ownerId, req.commitToken, req.storageKey, req.uploadId);
    const urls = await Promise.all(
      req.partNumbers.map(async (partNumber) => ({
        partNumber,
        url: await this.minio.presignUploadPart(
          req.storageKey,
          req.uploadId,
          partNumber,
          this.multipartTtlSec,
        ),
      })),
    );
    return { urls };
  }

  /** List the parts MinIO has accepted so far (sidecar-loss recovery). */
  async listUploadParts(
    ownerId: string,
    req: NetDriveListPartsRequest,
  ): Promise<NetDriveListPartsResponse> {
    await this.verifyMultipartToken(ownerId, req.commitToken, req.storageKey, req.uploadId);
    const parts = await this.minio.listUploadParts(req.storageKey, req.uploadId);
    return { parts };
  }

  /** Assemble a multipart upload, verify size, and persist the file row. */
  async completeMultipart(
    ownerId: string,
    req: NetDriveMultipartCompleteRequest,
    context?: NetDriveTransferContext,
  ): Promise<NetDriveFile> {
    return (await this.completeMultipartWithReplacements(ownerId, req, context)).file;
  }

  async completeMultipartWithReplacements(
    ownerId: string,
    req: NetDriveMultipartCompleteRequest,
    context?: NetDriveTransferContext,
    onCommit?: (result: NetDriveCommitResult, db: NetDriveCommitDb) => Promise<void>,
  ): Promise<NetDriveCommitResult> {
    const token = await this.verifyMultipartToken(
      ownerId,
      req.commitToken,
      req.storageKey,
      req.uploadId,
    );
    if (token.path !== req.path || (token.intendedSize !== 0 && token.intendedSize !== req.size)) {
      throw new AppError(ErrorCode.VALIDATION_ERROR, "Commit token path or size mismatch", 400);
    }
    if (!/^[a-f0-9]{64}$/i.test(req.sha256) || (token.sha256 && token.sha256 !== req.sha256)) {
      throw new AppError(ErrorCode.VALIDATION_ERROR, "Invalid multipart sha256", 400);
    }
    return this.finalizeUpload(ownerId, req, req.uploadId, context, onCommit);
  }

  private async finalizeUpload(
    ownerId: string,
    req: NetDriveCommitRequest | NetDriveMultipartCompleteRequest,
    uploadId: string | undefined,
    context?: NetDriveTransferContext,
    onCommit?: (result: NetDriveCommitResult, db: NetDriveCommitDb) => Promise<void>,
  ): Promise<NetDriveCommitResult> {
    const contentType = req.contentType ?? "application/octet-stream";
    return this.db.transaction(async (tx) => {
      // Serializes retries across Server processes; rolled-back commits leave no receipt or grants.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${req.storageKey}, 0))`);
      const [existing] = await tx
        .select()
        .from(netdriveFiles)
        .where(eq(netdriveFiles.storageKey, req.storageKey))
        .limit(1);
      if (existing) {
        if (
          existing.ownerId !== ownerId ||
          existing.path !== req.path ||
          existing.size !== req.size ||
          existing.sha256 !== req.sha256.toLowerCase() ||
          existing.contentType !== contentType ||
          existing.deletedAt
        ) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            "Committed upload binding changed",
            "parts" in req ? 400 : 409,
          );
        }
        return { file: rowToFile(existing), replacedFiles: [] };
      }
      if (uploadId) {
        const [hold] = await tx
          .select({ key: netdriveUploadReservations.storageKey })
          .from(netdriveUploadReservations)
          .where(
            and(
              eq(netdriveUploadReservations.storageKey, req.storageKey),
              eq(netdriveUploadReservations.ownerId, ownerId),
              gt(netdriveUploadReservations.expiresAt, new Date(this.now())),
            ),
          );
        if (!hold)
          throw new AppError(ErrorCode.VALIDATION_ERROR, "Upload reservation expired", 409);
      }
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`${ownerId}/${req.path}`}, 0))`,
      );
      if ("parts" in req) await this.quotaGuard?.(ownerId, req.path, req.size);
      // Complete may have succeeded before the response was lost or this transaction rolled back.
      let stat = await this.minio.head(req.storageKey);
      if (!stat && uploadId) {
        const parts =
          "parts" in req ? req.parts : await this.minio.listUploadParts(req.storageKey, uploadId);
        if (!parts.length) throw new AppError(ErrorCode.NOT_FOUND, "Upload bytes not found", 404);
        try {
          await this.minio.completeMultipartUpload(req.storageKey, uploadId, parts);
        } catch (err) {
          stat = await this.minio.head(req.storageKey);
          if (!stat) throw err;
        }
        stat ??= await this.minio.head(req.storageKey);
      }
      if (!stat)
        throw new AppError(ErrorCode.NOT_FOUND, "Assembled object not found after complete", 404);
      if (stat.size !== req.size) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Assembled size ${stat.size} does not match committed size ${req.size}`,
          400,
        );
      }
      if (
        (await this.minio.sha256(req.storageKey, stat.versionId))?.toLowerCase() !==
        req.sha256.toLowerCase()
      ) {
        throw new AppError(ErrorCode.VALIDATION_ERROR, "Assembled object sha256 mismatch", 400);
      }
      return this.persistCommittedFile(
        ownerId,
        {
          path: req.path,
          size: req.size,
          sha256: req.sha256,
          contentType,
          etag: stat.etag,
          storageKey: req.storageKey,
          storageVersionId: stat.versionId === "null" ? null : (stat.versionId ?? null),
        },
        context,
        tx,
        true,
        onCommit,
      );
    });
  }

  /** Cancel an in-flight multipart upload (client gave up / restart). */
  async abortMultipart(ownerId: string, req: NetDriveMultipartAbortRequest): Promise<void> {
    await this.verifyMultipartToken(ownerId, req.commitToken, req.storageKey, req.uploadId);
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${req.storageKey}, 0))`);
      try {
        await this.minio.abortMultipartUpload(req.storageKey, req.uploadId);
      } catch (err) {
        if ((err as { code?: string }).code !== "NoSuchUpload") throw err;
      }
      // A lost completion response can leave assembled bytes even after the multipart ID is gone.
      await tx
        .update(netdriveUploadReservations)
        .set({ expiresAt: new Date(this.now()) })
        .where(
          and(
            eq(netdriveUploadReservations.storageKey, req.storageKey),
            eq(netdriveUploadReservations.ownerId, ownerId),
          ),
        );
    });
  }

  private async requireOwnedFile(ownerId: string, fileId: string): Promise<NetDriveFile> {
    const file = await this.getFile(ownerId, fileId);
    if (!file) {
      throw new AppError(ErrorCode.NOT_FOUND, "NetDrive file not found", 404);
    }
    return file;
  }

  private async insertTransfer(db: Pick<PgDb, "select" | "insert">, input: RecordTransferInput) {
    let orgId: string | null = null;
    if (input.actorId) {
      const [actor] = await db
        .select({ orgId: userOrgMemberships.orgId })
        .from(userOrgMemberships)
        .where(eq(userOrgMemberships.userId, input.actorId))
        .orderBy(asc(userOrgMemberships.createdAt))
        .limit(1);
      orgId = actor?.orgId ?? null;
    }
    await db.insert(netdriveTransferLog).values({
      fileId: input.fileId,
      actorId: input.actorId,
      orgId,
      direction: input.direction,
      bytes: input.bytes,
      siteId: input.siteId ?? null,
      jobId: input.context?.jobId ?? null,
      workflowRunId: input.context?.workflowRunId ?? null,
      netdriveFileIds: input.context?.netdriveFileIds ?? (input.fileId ? [input.fileId] : []),
      occurredAt: new Date(this.now()),
    });
  }

  // Presigned downloads count bytes at authorization time.
  private async recordTransfer(input: RecordTransferInput): Promise<void> {
    try {
      await this.insertTransfer(this.db, input);
    } catch (err) {
      this.logger.warn(
        {
          err,
          direction: input.direction,
          fileId: input.fileId,
          actorId: input.actorId,
          bytes: input.bytes,
        },
        "netdrive_transfer_log insert failed; user-facing op already succeeded",
      );
    }
  }
}

function filenameFromPath(path: string): string | undefined {
  const name = path.split("/").filter(Boolean).pop()?.trim();
  if (!name) return undefined;
  return name;
}

interface NetDriveFileRow {
  id: string;
  ownerId: string;
  path: string;
  size: number;
  sha256: string;
  contentType: string;
  etag: string | null;
  storageKey: string;
  storageVersionId?: string | null;
  mtime: Date;
  createdAt: Date;
}

// Active staging and published artifacts keep a stable binding to their file.
function fileHasReferences(file: NetDriveFileRow, now: Date) {
  return sql<boolean>`
    exists(select 1 from ${federationWorkflowInputExports} where ${federationWorkflowInputExports.bindings} @> ${JSON.stringify([{ storageKey: file.storageKey, versionId: file.storageVersionId }])}::jsonb)
    or exists(select 1 from ${federationOutbound} where ${federationOutbound.localInputSnapshot}->'selection' @> ${JSON.stringify([{ files: [{ fileId: file.id }] }])}::jsonb and coalesce(${federationOutbound.request}->>'executionExpiresAt', ${federationOutbound.request}->>'expiresAt')::timestamptz > ${now.toISOString()}::timestamptz)
    or exists(select 1 from ${workflowArtifacts} where ${workflowArtifacts.netdriveFileId} = ${file.id})
    or exists(select 1 from ${workflowExecutionJournal} where ${workflowExecutionJournal.entry} @> ${JSON.stringify({ kind: "generated-files", files: [{ id: file.storageKey.slice("netdrive/objects/".length) }] })}::jsonb)
    or exists(select 1 from ${workflowArtifactFiles} where ${workflowArtifactFiles.netdriveFileId} = ${file.id})
    or exists(select 1 from ${dataAssetFiles} where ${dataAssetFiles.netdriveFileId} = ${file.id})
    or exists(select 1 from ${dataAssetImports} where ${dataAssetImports.sourceNetdriveFileId} = ${file.id})
    or exists(select 1 from ${fileTransfers} where ${fileTransfers.sourceFileId} = ${file.id} and ${fileTransfers.state} in ('queued','running','failed'))
    or exists(select 1 from ${jobs} where ${jobs.inputStaging} @> ${JSON.stringify([{ fileMetadataId: file.id }])}::jsonb and ${jobs.status} not in ('completed','failed','cancelled'))
  `;
}

function rowToFile(r: NetDriveFileRow): NetDriveFile {
  return {
    id: r.id,
    ownerId: r.ownerId,
    path: r.path,
    size: r.size,
    sha256: r.sha256,
    contentType: r.contentType,
    etag: r.etag,
    storageKey: r.storageKey,
    storageVersionId: r.storageVersionId ?? null,
    mtime: r.mtime.toISOString(),
    createdAt: r.createdAt.toISOString(),
  };
}
