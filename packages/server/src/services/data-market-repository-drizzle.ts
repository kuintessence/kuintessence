import {
  agents,
  authzOutbox,
  clusterFileRoots,
  dataAccessPolicies,
  dataAccessRequests,
  dataAssetFiles,
  dataAssetImports,
  dataAssets,
  dataAssetVersions,
  dataGrants,
  dataLocations,
  dataReplicas,
  dataScanRequests,
  dataUploadSessions,
  netdriveFiles,
  type PgDb,
  users,
} from "@kuintessence/db";
import { AppError, ErrorCode, ManagedDatasetRootIdsSchema } from "@kuintessence/shared";
import { and, count, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import {
  dataAssetGrantDeltaTuples,
  dataAssetOwnerOrgTuple,
  dataAssetOwnerTuple,
  dataAssetPlatformTuple,
  dataAssetProviderTuple,
  dataAssetPublicTuples,
  normalizeDataGrantCapabilities,
} from "../authz/projection";
import type { AuthzTuple } from "../authz/service";
import { isFederationDataset } from "../federation/dataset-authority";
import type { MinioBackend } from "../storage/minio-client";
import { hasActiveDataAccess } from "./data-access-decision";
import { assetReferenceFilter } from "./data-asset-search";
import type {
  DataAccessGrant,
  DataAccessRequest,
  DataAccessReviewInput,
  DataAsset,
  DataAssetFile,
  DataAssetImport,
  DataAssetInput,
  DataAssetListQuery,
  DataAssetReplica,
  DataAssetVersion,
  DataMarketRepository,
  DataVersionInput,
  PublicAssetReviewInput,
} from "./data-market";
import {
  DataMarketObjectUploadService,
  duplicateVersionError,
  PgDataMarketObjectUploadRepository,
} from "./data-market-upload";
import { enqueueNotification } from "./notifications";

export class PgDataMarketRepository implements DataMarketRepository {
  private readonly idempotent = new Map<string, Promise<unknown>>();

  constructor(
    private readonly db: PgDb,
    private readonly objectStore?: { backend: MinioBackend; retentionDays: number },
  ) {}

  async listCatalogCandidates(
    query: Pick<DataAssetListQuery, "query" | "tag"> & { privateOwnerId?: string },
  ): Promise<DataAsset[]> {
    const pattern = query.query ? `%${query.query.replace(/[\\%_]/g, "\\$&")}%` : undefined;
    const versionMatch =
      query.privateOwnerId && pattern
        ? sql<boolean>`(${dataAssetVersions.version} ilike ${pattern} or ${dataAssetVersions.id} in (
          select ${dataAssetFiles.dataAssetVersionId} from ${dataAssetFiles}
          where ${dataAssetFiles.path} ilike ${pattern}
        ))`
        : undefined;
    const searchFilter = pattern
      ? or(
          ilike(dataAssets.name, pattern),
          assetReferenceFilter(query.query ?? ""),
          versionMatch
            ? sql`exists (select 1 from ${dataAssetVersions}
                where ${dataAssetVersions.dataAssetId} = ${dataAssets.id}
                and ${versionMatch})`
            : undefined,
          sql`exists (
            select 1 from jsonb_array_elements(
              case when jsonb_typeof(${dataAssets.metadata}->'tags') = 'array'
                then ${dataAssets.metadata}->'tags' else '[]'::jsonb end
            ) as tags(tag)
            where jsonb_typeof(tag) = 'string' and tag #>> '{}' ilike ${pattern}
          )`,
        )
      : undefined;
    const tagFilter = query.tag
      ? sql`${dataAssets.metadata} @> ${JSON.stringify({ tags: [query.tag] })}::jsonb`
      : undefined;
    const filter = and(
      query.privateOwnerId ? eq(dataAssets.visibility, "private") : undefined,
      query.privateOwnerId ? eq(dataAssets.ownerUserId, query.privateOwnerId) : undefined,
      searchFilter,
      tagFilter,
    );
    const rows = await this.db
      .select()
      .from(dataAssets)
      .where(filter)
      .orderBy(desc(dataAssets.updatedAt), desc(dataAssets.id));
    if (!query.privateOwnerId || !rows.length) return rows.map(toAsset);
    // Only the owner's private directory gets version labels and their readiness.
    const versions = await this.db
      .select({
        assetId: dataAssetVersions.dataAssetId,
        version: dataAssetVersions.version,
        status: dataAssetVersions.status,
        matched: versionMatch ?? sql<boolean>`false`,
      })
      .from(dataAssetVersions)
      .where(
        inArray(
          dataAssetVersions.dataAssetId,
          rows.map((asset) => asset.id),
        ),
      )
      .orderBy(desc(dataAssetVersions.createdAt), desc(dataAssetVersions.id));
    const byAsset = Map.groupBy(versions, (record) => record.assetId);
    return rows.map((row) => ({
      ...toAsset(row),
      privateVersions: byAsset.get(row.id)?.map((record) => record.version) ?? [],
      privateReadyVersions:
        byAsset
          .get(row.id)
          ?.filter((record) => record.status === "ready")
          .map((record) => record.version) ?? [],
      ...(versionMatch
        ? {
            matchingPrivateVersions:
              byAsset
                .get(row.id)
                ?.filter((record) => record.matched)
                .map((record) => record.version) ?? [],
          }
        : {}),
    }));
  }

  async listProviderAssets(
    providerOrgIds: string[],
    query: DataAssetListQuery,
  ): Promise<{ assets: DataAsset[]; total: number }> {
    if (providerOrgIds.length === 0) return { assets: [], total: 0 };
    const providerFilter = inArray(dataAssets.providerOrgId, providerOrgIds);
    const searchFilter = query.query
      ? or(
          ilike(dataAssets.name, `%${query.query.replace(/[\\%_]/g, "\\$&")}%`),
          assetReferenceFilter(query.query),
        )
      : undefined;
    const tagFilter = query.tag
      ? sql`${dataAssets.metadata} @> ${JSON.stringify({ tags: [query.tag] })}::jsonb`
      : undefined;
    const filter = and(providerFilter, searchFilter, tagFilter);
    const [rows, totalRows] = await Promise.all([
      this.db
        .select()
        .from(dataAssets)
        .where(filter)
        .orderBy(desc(dataAssets.updatedAt), desc(dataAssets.id))
        .limit(query.limit)
        .offset(query.offset),
      this.db.select({ total: count() }).from(dataAssets).where(filter),
    ]);
    const assets = rows.map((row) => {
      const asset = toAsset(row);
      const review = row.metadata.publicationReview;
      // Keep internal reasons and reviewer identities out of both the catalog and provider UI.
      if (
        row.visibility === "public" &&
        row.lifecycle === "draft" &&
        review &&
        typeof review === "object" &&
        "decision" in review &&
        review.decision === "reject"
      ) {
        asset.publicationReturn = {
          feedback:
            "applicantFeedback" in review && typeof review.applicantFeedback === "string"
              ? review.applicantFeedback
              : null,
        };
      }
      return asset;
    });
    return { assets, total: totalRows[0]?.total ?? 0 };
  }

  async readyVersionSummaries(assetIds: string[]) {
    if (!assetIds.length) return {};
    // A catalog entry may be visible before a provider has completed its first
    // import. Only return labels for ready versions, never the storage manifest.
    const v = dataAssetVersions;
    const rows = await this.db
      .select({
        assetId: v.dataAssetId,
        total: count(),
        latest: sql<
          string[]
        >`to_jsonb((array_agg(${v.version} order by ${v.createdAt} desc, ${v.id} desc))[1:10])`,
      })
      .from(v)
      .where(and(inArray(v.dataAssetId, assetIds), eq(v.status, "ready")))
      .groupBy(v.dataAssetId);
    const byId = new Map(rows.map(({ assetId, total, latest }) => [assetId, { total, latest }]));
    return Object.fromEntries(assetIds.map((id) => [id, byId.get(id) ?? { total: 0, latest: [] }]));
  }

  async listVersions(assetId: string, query: { limit: number; offset: number }) {
    const filter = eq(dataAssetVersions.dataAssetId, assetId);
    // Earlier failed scans left draft versions behind. Resolve them independently
    // of the page of imports loaded by the client, without modifying historical rows.
    const failedImport = sql<boolean>`exists (
      select 1 from ${dataAssetImports}
      where ${dataAssetImports.targetAssetId} = ${dataAssetVersions.dataAssetId}
        and ${dataAssetImports.targetVersion} = ${dataAssetVersions.version}
        and ${dataAssetImports.sourceKind} = 'cp-local'
        and ${dataAssetImports.status} in ('failed', 'canceled')
    )`;
    const [rows, totalRows] = await Promise.all([
      this.db
        .select({ version: dataAssetVersions, failedImport })
        .from(dataAssetVersions)
        .where(filter)
        .orderBy(desc(dataAssetVersions.createdAt), desc(dataAssetVersions.id))
        .limit(query.limit)
        .offset(query.offset),
      this.db.select({ total: count() }).from(dataAssetVersions).where(filter),
    ]);
    return {
      versions: rows.map(({ version, failedImport }) => toVersion(version, failedImport)),
      total: totalRows[0]?.total ?? 0,
    };
  }

  async listReplicas(versionId: string, query: { limit: number; offset: number }) {
    const filter = eq(dataReplicas.dataAssetVersionId, versionId);
    const [rows, totalRows] = await Promise.all([
      this.db
        .select({ replica: dataReplicas, location: dataLocations })
        .from(dataReplicas)
        .leftJoin(dataLocations, eq(dataReplicas.targetLocationId, dataLocations.id))
        .where(filter)
        .orderBy(desc(dataReplicas.requestedAt))
        .limit(query.limit)
        .offset(query.offset),
      this.db.select({ total: count() }).from(dataReplicas).where(filter),
    ]);
    return {
      replicas: rows.map(({ replica, location }) => ({
        id: replica.id,
        versionId: replica.dataAssetVersionId,
        providerOrgId: location?.providerOrgId ?? "",
        agentId: location?.agentId ?? "",
        siteId: location?.siteId ?? replica.targetSiteId,
        clusterId: replica.targetClusterId ?? "",
        status: replica.status as DataAssetReplica["status"],
        // Older rows predate agent cleanup receipts. A default false is not proof of release.
        cleanupPending: replica.idempotencyKey ? replica.cleanupPending : undefined,
        disclosureRequired: replica.errorMessage === "DATA_REPLICA_DISCLOSURE_REQUIRED",
        locationKind: (location?.kind ?? "cp-local") as DataAssetReplica["locationKind"],
        verifiedAt: replica.verifiedAt,
      })),
      total: totalRows[0]?.total ?? 0,
    };
  }

  async cancelCpLocalImport(assetId: string, importId: string) {
    await this.db.transaction(async (tx) => {
      const binding = and(
        eq(dataScanRequests.importId, importId),
        eq(dataScanRequests.assetId, assetId),
      );
      const [record] = await tx
        .select()
        .from(dataAssetImports)
        .where(and(eq(dataAssetImports.id, importId), eq(dataAssetImports.targetAssetId, assetId)))
        .for("update");
      if (!record) throw new AppError(ErrorCode.NOT_FOUND, "Data import not found", 404);
      if (record.status === "canceled") return;
      if (record.sourceKind !== "cp-local" || !["pending", "running"].includes(record.status))
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          "Only an active managed-directory import can be canceled",
          409,
        );
      const now = new Date();
      await tx
        .update(dataScanRequests)
        .set({
          status: "failed",
          errorMessage: "Import canceled",
          completedAt: now,
          updatedAt: now,
        })
        .where(and(binding, eq(dataScanRequests.status, "pending")));
      await tx
        .update(dataAssetImports)
        .set({ status: "canceled", completedAt: now })
        .where(eq(dataAssetImports.id, importId));
      await tx
        .update(dataAssetVersions)
        .set({ status: "failed" })
        .where(
          and(
            eq(dataAssetVersions.dataAssetId, assetId),
            eq(dataAssetVersions.version, record.targetVersion),
            inArray(dataAssetVersions.status, ["draft", "validating"]),
          ),
        );
    });
  }

  async listImports(providerOrgIds: string[], query: { limit: number; offset: number }) {
    if (providerOrgIds.length === 0) return { imports: [], total: 0 };
    const filter = inArray(dataAssets.providerOrgId, providerOrgIds);
    const [rows, totalRows] = await Promise.all([
      this.db
        .select({ row: dataAssetImports, root: clusterFileRoots })
        .from(dataAssetImports)
        .innerJoin(dataAssets, eq(dataAssetImports.targetAssetId, dataAssets.id))
        .leftJoin(
          clusterFileRoots,
          and(
            eq(dataAssetImports.sourceManagedRootId, clusterFileRoots.id),
            eq(clusterFileRoots.providerOrgId, dataAssets.providerOrgId),
          ),
        )
        .where(filter)
        .orderBy(desc(dataAssetImports.createdAt), desc(dataAssetImports.id))
        .limit(query.limit)
        .offset(query.offset),
      this.db
        .select({ total: count() })
        .from(dataAssetImports)
        .innerJoin(dataAssets, eq(dataAssetImports.targetAssetId, dataAssets.id))
        .where(filter),
    ]);
    return {
      imports: rows.map(({ row, root }) => toImport(row, root?.agentId ?? null)),
      total: totalRows[0]?.total ?? 0,
    };
  }

  async listOwnerEntitlementRequests(query: { limit: number; offset: number }) {
    const filter = and(
      eq(dataAccessRequests.status, "pending"),
      eq(dataAssets.kind, "licensed-material"),
      eq(dataAssets.accessMode, "entitlement"),
      eq(dataAssets.visibility, "private"),
      eq(dataAccessRequests.requesterUserId, dataAssets.ownerUserId),
      eq(dataAccessRequests.subjectKind, "user"),
      eq(dataAccessRequests.capability, "use"),
      sql`${dataAccessRequests.subjectId} = ${dataAssets.ownerUserId}::text`,
    );
    const [rows, [countRow]] = await Promise.all([
      this.db
        .select({
          request: dataAccessRequests,
          assetName: dataAssets.name,
          requesterEmail: users.email,
        })
        .from(dataAccessRequests)
        .innerJoin(dataAssets, eq(dataAccessRequests.dataAssetId, dataAssets.id))
        .innerJoin(users, eq(dataAccessRequests.requesterUserId, users.id))
        .where(filter)
        .orderBy(dataAccessRequests.createdAt, dataAccessRequests.id)
        .limit(query.limit)
        .offset(query.offset),
      this.db
        .select({ total: count() })
        .from(dataAccessRequests)
        .innerJoin(dataAssets, eq(dataAccessRequests.dataAssetId, dataAssets.id))
        .where(filter),
    ]);
    return {
      requests: rows.map(({ request, ...details }) => ({
        ...toAccessRequest(request),
        ...details,
      })),
      total: countRow?.total ?? 0,
    };
  }

  async cancelPendingAccessRequest(requestId: string, userId: string) {
    const updated = await this.db
      .update(dataAccessRequests)
      .set({ status: "canceled", decidedAt: new Date() })
      .where(
        and(
          eq(dataAccessRequests.id, requestId),
          eq(dataAccessRequests.requesterUserId, userId),
          eq(dataAccessRequests.status, "pending"),
        ),
      )
      .returning({ id: dataAccessRequests.id });
    return updated.length === 1;
  }

  async listAccessRequests(input: {
    providerOrgIds: string[];
    status?: DataAccessRequest["status"];
    limit: number;
    offset: number;
  }) {
    if (input.providerOrgIds.length === 0) return { requests: [], total: 0 };
    const providerFilter = inArray(dataAssets.providerOrgId, input.providerOrgIds);
    const filter = input.status
      ? and(providerFilter, eq(dataAccessRequests.status, input.status))
      : providerFilter;
    const [rows, totalRows] = await Promise.all([
      this.db
        .select({ row: dataAccessRequests, assetName: dataAssets.name })
        .from(dataAccessRequests)
        .innerJoin(dataAssets, eq(dataAccessRequests.dataAssetId, dataAssets.id))
        .where(filter)
        .orderBy(desc(dataAccessRequests.createdAt), desc(dataAccessRequests.id))
        .limit(input.limit)
        .offset(input.offset),
      this.db
        .select({ total: count() })
        .from(dataAccessRequests)
        .innerJoin(dataAssets, eq(dataAccessRequests.dataAssetId, dataAssets.id))
        .where(filter),
    ]);
    return {
      requests: rows.map(({ row, assetName }) => ({ ...toAccessRequest(row), assetName })),
      total: totalRows[0]?.total ?? 0,
    };
  }

  async getAccessState(input: { requesterUserId: string; orgIds: string[]; assetIds: string[] }) {
    if (input.assetIds.length === 0) return { requests: [], activeUseAssetIds: [] };
    const subject = or(
      and(eq(dataGrants.subjectKind, "user"), eq(dataGrants.subjectId, input.requesterUserId)),
      ...input.orgIds.map((orgId) =>
        and(eq(dataGrants.subjectKind, "org"), eq(dataGrants.subjectId, orgId)),
      ),
    );
    const policySubject = or(
      and(
        eq(dataAccessPolicies.subjectKind, "user"),
        eq(dataAccessPolicies.subjectId, input.requesterUserId),
      ),
      ...input.orgIds.map((orgId) =>
        and(eq(dataAccessPolicies.subjectKind, "org"), eq(dataAccessPolicies.subjectId, orgId)),
      ),
    );
    const [requestRows, grants, policies] = await Promise.all([
      this.db
        .selectDistinctOn([dataAccessRequests.dataAssetId], {
          row: dataAccessRequests,
          visibility: dataAssets.visibility,
        })
        .from(dataAccessRequests)
        .innerJoin(dataAssets, eq(dataAccessRequests.dataAssetId, dataAssets.id))
        .where(
          and(
            eq(dataAccessRequests.requesterUserId, input.requesterUserId),
            eq(dataAccessRequests.subjectKind, "user"),
            eq(dataAccessRequests.subjectId, input.requesterUserId),
            eq(dataAccessRequests.capability, "use"),
            isNull(dataAccessRequests.dataAssetVersionId),
            inArray(dataAccessRequests.dataAssetId, input.assetIds),
          ),
        )
        .orderBy(
          dataAccessRequests.dataAssetId,
          desc(dataAccessRequests.createdAt),
          desc(dataAccessRequests.id),
        ),
      this.db
        .select()
        .from(dataGrants)
        .where(
          and(
            inArray(dataGrants.dataAssetId, input.assetIds),
            isNull(dataGrants.dataAssetVersionId),
            eq(dataGrants.status, "active"),
            subject,
          ),
        ),
      this.db
        .select()
        .from(dataAccessPolicies)
        .where(
          and(
            inArray(dataAccessPolicies.dataAssetId, input.assetIds),
            isNull(dataAccessPolicies.dataAssetVersionId),
            eq(dataAccessPolicies.status, "active"),
            policySubject,
          ),
        ),
    ]);
    const now = new Date();
    const activeUseExpiresAt: Record<string, Date | null> = {};
    const activeUseAssetIds = input.assetIds.filter((assetId) => {
      const currentPolicies = policies.filter(
        (policy) =>
          policy.dataAssetId === assetId &&
          (policy.expiresAt === null || policy.expiresAt > now) &&
          allowsUse(policy.capabilities),
      );
      if (currentPolicies.some((policy) => policy.effect === "deny")) return false;
      const currentGrants = grants.filter(
        (grant) =>
          grant.dataAssetId === assetId &&
          grant.startsAt <= now &&
          (grant.expiresAt === null || grant.expiresAt > now) &&
          allowsUse(grant.capabilities),
      );
      const sources = [
        ...currentPolicies.filter((policy) => policy.effect === "allow"),
        ...currentGrants,
      ];
      if (!sources.length) return false;
      // An organization and a personal grant can overlap. The latest request
      // alone does not determine the end of the user's effective access.
      let latest = 0;
      for (const source of sources) {
        if (!source.expiresAt) {
          activeUseExpiresAt[assetId] = null;
          return true;
        }
        latest = Math.max(latest, source.expiresAt.getTime());
      }
      activeUseExpiresAt[assetId] = new Date(latest);
      return true;
    });
    return {
      requests: requestRows.map(({ row, visibility }) => {
        const request = toAccessRequest(row);
        // Private licensing decisions carry internal platform review notes.
        if (visibility === "private") request.decisionReason = row.applicantFeedback ?? null;
        return request;
      }),
      activeUseAssetIds,
      activeUseExpiresAt,
    };
  }

  async getAccessRequest(requestId: string): Promise<DataAccessRequest | null> {
    const [row] = await this.db
      .select({ request: dataAccessRequests, grant: dataGrants })
      .from(dataAccessRequests)
      // Grant IDs are reused on reapproval. Never attach a later grant to an old receipt.
      .leftJoin(
        dataGrants,
        and(
          eq(dataAccessRequests.status, "approved"),
          eq(dataGrants.dataAssetId, dataAccessRequests.dataAssetId),
          isNull(dataAccessRequests.dataAssetVersionId),
          isNull(dataGrants.dataAssetVersionId),
          eq(dataGrants.subjectKind, dataAccessRequests.subjectKind),
          eq(dataGrants.subjectId, dataAccessRequests.subjectId),
          // Legacy renewals kept the initial start date.
          sql`${dataGrants.startsAt} <= ${dataAccessRequests.decidedAt}`,
          sql`${dataGrants.grantedBy} is not distinct from ${dataAccessRequests.decidedBy}`,
          sql`${dataGrants.expiresAt} is not distinct from ${dataAccessRequests.expiresAt}`,
          sql`not exists (
            select 1 from ${dataAccessRequests} as later
            where later.data_asset_id = ${dataAccessRequests.dataAssetId}
              and later.data_asset_version_id is null
              and later.subject_kind = ${dataAccessRequests.subjectKind}
              and later.subject_id = ${dataAccessRequests.subjectId}
              and later.status = 'approved'
              and later.decided_at > ${dataAccessRequests.decidedAt}
          )`,
          sql`${dataGrants.capabilities} = jsonb_build_array(${dataAccessRequests.capability})`,
        ),
      )
      .where(eq(dataAccessRequests.id, requestId))
      .limit(1);
    if (!row) return null;
    const request = toAccessRequest(row.request);
    if (row.grant) {
      const { id, status, expiresAt } = toGrant(row.grant);
      request.grant = {
        id,
        startsAt: row.grant.startsAt,
        status: status === "active" && expiresAt && expiresAt <= new Date() ? "expired" : status,
      };
    }
    return request;
  }

  async getAccessGrant(grantId: string): Promise<DataAccessGrant | null> {
    const [row] = await this.db
      .select()
      .from(dataGrants)
      .where(eq(dataGrants.id, grantId))
      .limit(1);
    return row ? toGrant(row) : null;
  }

  async reviewAccessRequest(input: {
    requestId: string;
    reviewedBy: string;
    review: DataAccessReviewInput;
  }): Promise<{
    request: DataAccessRequest;
    grant: DataAccessGrant | null;
    capabilityChange: {
      previousCapabilities: string[];
      nextCapabilities: string[];
      outboxEnqueued: boolean;
    } | null;
    idempotent: boolean;
  }> {
    return this.db.transaction(async (tx) => {
      const [request] = await tx
        .select()
        .from(dataAccessRequests)
        .where(eq(dataAccessRequests.id, input.requestId))
        .for("update")
        .limit(1);
      if (!request) throw new AppError(ErrorCode.NOT_FOUND, "Data access request not found", 404);
      const targetStatus = input.review.decision === "approve" ? "approved" : "rejected";
      if (request.status !== "pending") {
        if (request.status === targetStatus) {
          const grant =
            request.status === "approved"
              ? await findDataGrant(
                  tx,
                  request.dataAssetId,
                  request.dataAssetVersionId,
                  request.subjectKind,
                  request.subjectId,
                )
              : null;
          return {
            request: toAccessRequest(request),
            grant,
            capabilityChange: null,
            idempotent: true,
          };
        }
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          "Data access request was already reviewed",
          409,
        );
      }
      await enqueueNotification(tx, {
        userId: request.requesterUserId,
        orgId: request.requesterOrgId,
        eventKey: `data-access:${request.id}:${targetStatus}`,
        kind: `data-access.${targetStatus}`,
        message: `${request.id}: ${targetStatus}`,
      });
      const decidedAt = new Date();
      if (input.review.decision === "reject") {
        const [updated] = await tx
          .update(dataAccessRequests)
          .set({
            status: "rejected",
            decisionReason: input.review.reason ?? null,
            applicantFeedback: input.review.applicantFeedback ?? null,
            decidedBy: input.reviewedBy,
            decidedAt,
            updatedAt: decidedAt,
          })
          .where(eq(dataAccessRequests.id, request.id))
          .returning();
        if (!updated)
          throw new AppError(ErrorCode.INTERNAL_ERROR, "Data access rejection failed", 500);
        return {
          request: toAccessRequest(updated),
          grant: null,
          capabilityChange: null,
          idempotent: false,
        };
      }
      await tx
        .select({ id: dataAssets.id })
        .from(dataAssets)
        .where(eq(dataAssets.id, request.dataAssetId))
        .for("update");
      const existingGrant = await findDataGrant(
        tx,
        request.dataAssetId,
        request.dataAssetVersionId,
        request.subjectKind,
        request.subjectId,
      );
      if (input.review.expiresAt && input.review.expiresAt <= decidedAt) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          "Grant expiration must be in the future",
          400,
        );
      }
      // Expired and revoked rows have already lost their SpiceDB relationships.
      const previousCapabilities =
        existingGrant?.status === "active" ? existingGrant.capabilities : [];
      const grant = existingGrant
        ? await updateDataGrant(
            tx,
            existingGrant.id,
            request.capability,
            input.review,
            input.reviewedBy,
            decidedAt,
          )
        : await createDataGrant(tx, request, input.review, input.reviewedBy, decidedAt);
      const capabilityChange = {
        previousCapabilities: normalizeDataGrantCapabilities(previousCapabilities),
        nextCapabilities: normalizeDataGrantCapabilities(grant.capabilities),
        outboxEnqueued: true,
      };
      if (grant.versionId === null) {
        await insertAuthzOutbox(
          tx,
          dataAssetGrantDeltaTuples({
            assetId: grant.assetId,
            subjectKind: grant.subjectKind,
            subjectId: grant.subjectId,
            ...capabilityChange,
          }),
        );
      }
      const [updated] = await tx
        .update(dataAccessRequests)
        .set({
          status: "approved",
          decisionReason: input.review.reason ?? null,
          decidedBy: input.reviewedBy,
          decidedAt,
          expiresAt: input.review.expiresAt ?? null,
          updatedAt: decidedAt,
        })
        .where(eq(dataAccessRequests.id, request.id))
        .returning();
      if (!updated)
        throw new AppError(ErrorCode.INTERNAL_ERROR, "Data access approval failed", 500);
      return { request: toAccessRequest(updated), grant, capabilityChange, idempotent: false };
    });
  }

  async revokeAccessGrant(input: { grantId: string; revokedBy: string; reason: string }): Promise<{
    grant: DataAccessGrant;
    capabilityChange: {
      previousCapabilities: string[];
      nextCapabilities: string[];
      outboxEnqueued: boolean;
    };
    idempotent: boolean;
  }> {
    return this.db.transaction(async (tx) => {
      const [grant] = await tx
        .select()
        .from(dataGrants)
        .where(eq(dataGrants.id, input.grantId))
        .for("update")
        .limit(1);
      if (!grant) throw new AppError(ErrorCode.NOT_FOUND, "Data access grant not found", 404);
      if (grant.status === "revoked") {
        return {
          grant: toGrant(grant),
          capabilityChange: {
            previousCapabilities: normalizeDataGrantCapabilities(grant.capabilities),
            nextCapabilities: [],
            outboxEnqueued: true,
          },
          idempotent: true,
        };
      }
      if (grant.status !== "active") {
        throw new AppError(ErrorCode.VALIDATION_ERROR, "Data access grant is not active", 409);
      }
      const revokedAt = new Date();
      const [updated] = await tx
        .update(dataGrants)
        .set({ status: "revoked", revokedAt, reason: input.reason })
        .where(eq(dataGrants.id, grant.id))
        .returning();
      if (!updated)
        throw new AppError(ErrorCode.INTERNAL_ERROR, "Data access grant revocation failed", 500);
      const capabilityChange = {
        previousCapabilities: normalizeDataGrantCapabilities(grant.capabilities),
        nextCapabilities: [],
        outboxEnqueued: true,
      };
      if (updated.dataAssetVersionId === null) {
        await insertAuthzOutbox(
          tx,
          dataAssetGrantDeltaTuples({
            assetId: updated.dataAssetId,
            subjectKind: updated.subjectKind,
            subjectId: updated.subjectId,
            ...capabilityChange,
          }),
        );
      }
      return { grant: toGrant(updated), capabilityChange, idempotent: false };
    });
  }

  async listReviewingPublicAssets(query: { limit: number; offset: number }) {
    const filter = and(eq(dataAssets.visibility, "public"), eq(dataAssets.lifecycle, "reviewing"));
    const [rows, totalRows] = await Promise.all([
      this.db
        .select()
        .from(dataAssets)
        .where(filter)
        .orderBy(desc(dataAssets.updatedAt), desc(dataAssets.id))
        .limit(query.limit)
        .offset(query.offset),
      this.db.select({ total: count() }).from(dataAssets).where(filter),
    ]);
    return { assets: rows.map(toAsset), total: totalRows[0]?.total ?? 0 };
  }

  async reviewPublicAsset(input: {
    assetId: string;
    reviewedBy: string;
    review: PublicAssetReviewInput;
  }): Promise<{ asset: DataAsset; idempotent: boolean }> {
    return this.db.transaction(async (tx) => {
      const [asset] = await tx
        .select()
        .from(dataAssets)
        .where(eq(dataAssets.id, input.assetId))
        .for("update")
        .limit(1);
      if (!asset) throw new AppError(ErrorCode.NOT_FOUND, "Data asset not found", 404);
      const targetLifecycle = input.review.decision === "approve" ? "published" : "draft";
      const reviewed = asset.metadata.publicationReview;
      const priorDecision =
        typeof reviewed === "object" && reviewed !== null && "decision" in reviewed
          ? reviewed.decision
          : null;
      if (asset.visibility !== "public") {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          "Only public data assets can be reviewed",
          409,
        );
      }
      if (asset.lifecycle !== "reviewing") {
        if (asset.lifecycle === targetLifecycle && priorDecision === input.review.decision) {
          return { asset: toAsset(asset), idempotent: true };
        }
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          "Data asset review conflicts with current lifecycle",
          409,
        );
      }
      const reviewedAt = new Date();
      const [updated] = await tx
        .update(dataAssets)
        .set({
          lifecycle: targetLifecycle,
          metadata: {
            ...asset.metadata,
            publicationReview: {
              decision: input.review.decision,
              applicantFeedback:
                input.review.decision === "reject"
                  ? (input.review.applicantFeedback ?? null)
                  : null,
              reason: input.review.reason,
              reviewedBy: input.reviewedBy,
              reviewedAt: reviewedAt.toISOString(),
            },
          },
          updatedAt: reviewedAt,
        })
        .where(eq(dataAssets.id, asset.id))
        .returning();
      if (!updated) throw new AppError(ErrorCode.INTERNAL_ERROR, "Data asset review failed", 500);
      return { asset: toAsset(updated), idempotent: false };
    });
  }

  isFederationDataset(assetId: string) {
    return isFederationDataset(this.db, assetId);
  }

  async getAsset(assetId: string): Promise<DataAsset | null> {
    const [row] = await this.db
      .select()
      .from(dataAssets)
      .where(eq(dataAssets.id, assetId))
      .limit(1);
    return row ? toAsset(row) : null;
  }

  hasActiveAccess(input: {
    assetId: string;
    actorUserId: string;
    orgIds: string[];
    capability: "view" | "use";
  }): Promise<boolean> {
    return hasActiveDataAccess(this.db, input);
  }

  async getVersion(assetId: string, version: string): Promise<DataAssetVersion | null> {
    const [row] = await this.db
      .select()
      .from(dataAssetVersions)
      .where(
        and(eq(dataAssetVersions.dataAssetId, assetId), eq(dataAssetVersions.version, version)),
      )
      .limit(1);
    return row ? toVersion(row) : null;
  }

  async getVersionById(versionId: string): Promise<DataAssetVersion | null> {
    const [row] = await this.db
      .select()
      .from(dataAssetVersions)
      .where(eq(dataAssetVersions.id, versionId))
      .limit(1);
    return row ? toVersion(row) : null;
  }

  async listFiles(versionId: string): Promise<DataAssetFile[]> {
    const rows = await this.db
      .select()
      .from(dataAssetFiles)
      .where(eq(dataAssetFiles.dataAssetVersionId, versionId))
      .orderBy(dataAssetFiles.path);
    return rows.map((row) => ({
      id: row.id,
      versionId: row.dataAssetVersionId,
      path: row.path,
      checksum: row.digest,
      sizeBytes: row.sizeBytes,
      mediaType: row.mediaType,
      objectKey: typeof row.metadata.objectKey === "string" ? row.metadata.objectKey : null,
    }));
  }

  async createAsset(input: DataAssetInput & { ownerUserId: string }): Promise<DataAsset> {
    const providerOwned = input.providerOrgId !== null && input.providerOrgId !== undefined;
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(dataAssets)
        .values({
          ownerKind: providerOwned ? "provider" : "user",
          ownerUserId: providerOwned ? null : input.ownerUserId,
          ownerOrgId: null,
          providerOrgId: providerOwned ? input.providerOrgId : null,
          kind: input.kind,
          name: input.name,
          description: input.description ?? null,
          lifecycle: input.lifecycle ?? "draft",
          visibility: input.visibility,
          accessMode: input.accessMode,
          sensitivity: input.sensitivity,
          metadata: {
            tags: input.tags,
            ...(input.elements && input.elements.length > 0 ? { elements: input.elements } : {}),
          },
          createdBy: input.ownerUserId,
        })
        .returning();
      if (!row) {
        throw new AppError(ErrorCode.INTERNAL_ERROR, "Data asset insert returned no row", 500);
      }
      await enqueueDataAssetCreation(tx, row);
      return toAsset(row);
    });
  }

  async createVersion(input: DataVersionInput & { createdBy: string }): Promise<DataAssetVersion> {
    const [row] = await this.db
      .insert(dataAssetVersions)
      .values({
        dataAssetId: input.assetId,
        version: input.version,
        status: "draft",
        manifest: {},
        immutableAt: null,
        createdBy: input.createdBy,
      })
      .onConflictDoNothing({ target: [dataAssetVersions.dataAssetId, dataAssetVersions.version] })
      .returning();
    if (!row) throw duplicateVersionError();
    return toVersion(row);
  }

  async importNetDriveFile(input: Parameters<DataMarketRepository["importNetDriveFile"]>[0]) {
    const store = this.objectStore;
    if (!store)
      throw new AppError(
        ErrorCode.INTERNAL_ERROR,
        "DATA_IMPORT_UNAVAILABLE: object storage is not configured",
        503,
      );
    return this.db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`${input.requesterId}:${input.idempotencyKey}`}, 0))`,
      );
      const [receipt] = await tx
        .select()
        .from(dataAssetImports)
        .where(
          and(
            eq(dataAssetImports.requesterUserId, input.requesterId),
            eq(dataAssetImports.idempotencyKey, input.idempotencyKey),
          ),
        );
      const [existing] = await tx
        .select()
        .from(dataAssetVersions)
        .where(
          and(
            eq(dataAssetVersions.dataAssetId, input.assetId),
            eq(dataAssetVersions.version, input.version),
          ),
        );
      if (receipt) {
        if (
          !existing ||
          receipt.status !== "completed" ||
          receipt.sourceKind !== "netdrive" ||
          receipt.sourceNetdriveFileId !== input.netdriveFileId ||
          receipt.targetAssetId !== input.assetId ||
          receipt.targetVersion !== input.version
        )
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            "Idempotency-Key was already used for a different data import",
            409,
          );
        return { version: toVersion(existing), dataImport: toImport(receipt), replayed: true };
      }
      if (existing) throw duplicateVersionError();
      const [file] = await tx
        .select()
        .from(netdriveFiles)
        .where(
          and(
            eq(netdriveFiles.id, input.netdriveFileId),
            eq(netdriveFiles.ownerId, input.requesterId),
            isNull(netdriveFiles.deletedAt),
          ),
        )
        .for("share");
      if (!file) throw new AppError(ErrorCode.NOT_FOUND, "NetDrive file not found", 404);
      if (
        !file.storageVersionId ||
        file.storageVersionId === "null" ||
        !file.storageKey.startsWith("netdrive/objects/")
      )
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          "A versioned NetDrive upload is required",
          409,
        );
      const uploads = new DataMarketObjectUploadService(
        new PgDataMarketObjectUploadRepository(tx, store.backend.dataMarketImmutableBucket),
        store.backend,
        { immutableRetentionDays: store.retentionDays },
      );
      const session = await uploads.createUploadSession({
        assetId: input.assetId,
        version: input.version,
        ownerUserId: input.requesterId,
        locationKind: "platform-object",
        objectPath: file.path,
        sizeBytes: file.size,
        mediaType: file.contentType,
      });
      await store.backend.copyVersionToStaging(
        file.storageKey,
        file.storageVersionId,
        session.objectKey,
      );
      const version = await uploads.commitUploadSession({
        sessionId: session.id,
        ownerUserId: input.requesterId,
        sha256: file.sha256,
      });
      const [created] = await tx
        .insert(dataAssetImports)
        .values({
          targetAssetId: input.assetId,
          targetVersion: input.version,
          sourceKind: "netdrive",
          sourceNetdriveFileId: file.id,
          requesterUserId: input.requesterId,
          idempotencyKey: input.idempotencyKey,
          status: "completed",
          completedAt: new Date(),
        })
        .returning();
      if (!created)
        throw new AppError(ErrorCode.INTERNAL_ERROR, "Data import insert returned no row", 500);
      return { version, dataImport: toImport(created), replayed: false };
    });
  }

  async importCommittedUpload(input: Parameters<DataMarketRepository["importCommittedUpload"]>[0]) {
    return this.db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`${input.requesterId}:${input.idempotencyKey}`}, 0))`,
      );
      const [source] = await tx
        .select({ version: dataAssetVersions })
        .from(dataUploadSessions)
        .innerJoin(
          dataAssetVersions,
          eq(dataAssetVersions.id, dataUploadSessions.committedVersionId),
        )
        .where(
          and(
            eq(dataUploadSessions.id, input.sessionId),
            eq(dataUploadSessions.ownerUserId, input.requesterId),
            eq(dataUploadSessions.locationKind, "platform-object"),
            eq(dataUploadSessions.status, "completed"),
            eq(dataAssetVersions.status, "ready"),
            eq(dataAssetVersions.dataAssetId, input.assetId),
            eq(dataAssetVersions.version, input.version),
            eq(dataUploadSessions.dataAssetId, input.assetId),
            eq(dataUploadSessions.targetVersion, input.version),
          ),
        );
      if (!source?.version.manifestDigest) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          "A committed upload for this asset and version is required",
          409,
        );
      }
      // Different clicks can carry new request keys for the same immutable upload.
      // Lock the version before looking for its receipt, preserving key conflicts.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`committed-upload:${source.version.id}`}, 0))`,
      );
      const [prior] = await tx
        .select()
        .from(dataAssetImports)
        .where(
          and(
            eq(dataAssetImports.requesterUserId, input.requesterId),
            or(
              eq(dataAssetImports.idempotencyKey, input.idempotencyKey),
              and(
                eq(dataAssetImports.sourceKind, "data-market"),
                eq(dataAssetImports.sourceDataAssetVersionId, source.version.id),
                eq(dataAssetImports.targetAssetId, input.assetId),
                eq(dataAssetImports.targetVersion, input.version),
                eq(dataAssetImports.status, "completed"),
              ),
            ),
          ),
        )
        .orderBy(
          desc(sql`${dataAssetImports.idempotencyKey} = ${input.idempotencyKey}`),
          dataAssetImports.id,
        )
        .limit(1);
      if (prior && prior.idempotencyKey !== input.idempotencyKey) {
        return { version: toVersion(source.version), dataImport: toImport(prior), replayed: true };
      }
      // The upload commit already verified bytes and published this immutable version.
      const [created] = await tx
        .insert(dataAssetImports)
        .values({
          targetAssetId: input.assetId,
          targetVersion: input.version,
          sourceKind: "data-market",
          sourceDataAssetVersionId: source.version.id,
          requesterUserId: input.requesterId,
          idempotencyKey: input.idempotencyKey,
          status: "completed",
          completedAt: new Date(),
        })
        .onConflictDoNothing({
          target: [dataAssetImports.requesterUserId, dataAssetImports.idempotencyKey],
        })
        .returning();
      const row =
        created ??
        (
          await tx
            .select()
            .from(dataAssetImports)
            .where(
              and(
                eq(dataAssetImports.requesterUserId, input.requesterId),
                eq(dataAssetImports.idempotencyKey, input.idempotencyKey),
              ),
            )
        )[0];
      if (
        row?.sourceKind !== "data-market" ||
        row.sourceDataAssetVersionId !== source.version.id ||
        row.targetAssetId !== input.assetId ||
        row.targetVersion !== input.version
      ) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          "Idempotency-Key was already used for a different data import",
          409,
        );
      }
      return { version: toVersion(source.version), dataImport: toImport(row), replayed: !created };
    });
  }

  async createCpLocalImport(input: {
    assetId: string;
    version: string;
    createdBy: string;
    idempotencyKey: string;
    providerOrgId: string;
    agentId: string;
    managedRootId: string;
    relativePath: string;
  }): Promise<{ version: DataAssetVersion; dataImport: DataAssetImport; created: boolean }> {
    return this.db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${input.createdBy}:${input.idempotencyKey}`}, 0))`,
      );
      const [existing] = await tx
        .select({ dataImport: dataAssetImports, root: clusterFileRoots })
        .from(dataAssetImports)
        .leftJoin(clusterFileRoots, eq(dataAssetImports.sourceManagedRootId, clusterFileRoots.id))
        .where(
          and(
            eq(dataAssetImports.requesterUserId, input.createdBy),
            eq(dataAssetImports.idempotencyKey, input.idempotencyKey),
          ),
        )
        .limit(1);
      if (existing) {
        if (
          existing.dataImport.targetAssetId !== input.assetId ||
          existing.dataImport.targetVersion !== input.version ||
          existing.dataImport.sourceKind !== "cp-local" ||
          existing.dataImport.sourceManagedRootId !== input.managedRootId ||
          existing.dataImport.sourceRelativePath !== input.relativePath ||
          existing.root?.agentId !== input.agentId ||
          existing.root.providerOrgId !== input.providerOrgId
        ) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            "Idempotency-Key was already used for a different data import",
            409,
          );
        }
        const [version] = await tx
          .select()
          .from(dataAssetVersions)
          .where(
            and(
              eq(dataAssetVersions.dataAssetId, existing.dataImport.targetAssetId),
              eq(dataAssetVersions.version, existing.dataImport.targetVersion),
            ),
          )
          .limit(1);
        if (!version) {
          throw new AppError(ErrorCode.INTERNAL_ERROR, "Idempotent data version is missing", 500);
        }
        return {
          created: false,
          version: toVersion(version, ["failed", "canceled"].includes(existing.dataImport.status)),
          dataImport: toImport(existing.dataImport, existing.root.agentId),
        };
      }
      const [root] = await tx
        .select({ id: clusterFileRoots.id })
        .from(clusterFileRoots)
        .where(
          and(
            eq(clusterFileRoots.id, input.managedRootId),
            eq(clusterFileRoots.agentId, input.agentId),
            eq(clusterFileRoots.providerOrgId, input.providerOrgId),
            eq(clusterFileRoots.enabled, true),
          ),
        )
        .limit(1);
      if (!root) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          "Managed root is not available for Agent",
          400,
        );
      }
      const [agent] = await tx
        .select({ agentId: agents.agentId, topology: agents.topology })
        .from(agents)
        .where(
          and(eq(agents.agentId, input.agentId), eq(agents.providerOrgId, input.providerOrgId)),
        )
        .limit(1);
      if (!agent) throw new AppError(ErrorCode.VALIDATION_ERROR, "Agent is not registered", 400);
      if (
        !ManagedDatasetRootIdsSchema.parse(agent.topology.managedDatasetRootIds).includes(
          input.managedRootId,
        )
      ) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          "Agent has not registered this dataset root. Configure AGENT_DATASET_ROOTS_JSON and reconnect the Agent before importing.",
          400,
        );
      }
      const [version] = await tx
        .insert(dataAssetVersions)
        .values({
          dataAssetId: input.assetId,
          version: input.version,
          status: "draft",
          manifest: {},
          immutableAt: null,
          createdBy: input.createdBy,
        })
        .onConflictDoNothing({ target: [dataAssetVersions.dataAssetId, dataAssetVersions.version] })
        .returning();
      if (!version) {
        throw duplicateVersionError();
      }
      const [dataImport] = await tx
        .insert(dataAssetImports)
        .values({
          targetAssetId: input.assetId,
          targetVersion: input.version,
          sourceKind: "cp-local",
          sourceManagedRootId: input.managedRootId,
          sourceRelativePath: input.relativePath,
          requesterUserId: input.createdBy,
          idempotencyKey: input.idempotencyKey,
          status: "pending",
        })
        .returning();
      if (!dataImport) {
        throw new AppError(ErrorCode.INTERNAL_ERROR, "Data import insert returned no row", 500);
      }
      return {
        created: true,
        version: toVersion(version),
        dataImport: toImport(dataImport, input.agentId),
      };
    });
  }

  async createAccessRequest(input: {
    assetId: string;
    requesterUserId: string;
    requesterOrgId: string | null;
    reason: string | null;
  }): Promise<DataAccessRequest> {
    return this.db.transaction(async (tx) => {
      // Serialize concurrent submissions for this asset, including different tabs
      // using distinct idempotency keys. Reuse a pending request without editing it.
      await tx
        .select({ id: dataAssets.id })
        .from(dataAssets)
        .where(eq(dataAssets.id, input.assetId))
        .for("update");
      const [pending] = await tx
        .select()
        .from(dataAccessRequests)
        .where(
          and(
            eq(dataAccessRequests.dataAssetId, input.assetId),
            isNull(dataAccessRequests.dataAssetVersionId),
            eq(dataAccessRequests.requesterUserId, input.requesterUserId),
            eq(dataAccessRequests.subjectKind, "user"),
            eq(dataAccessRequests.subjectId, input.requesterUserId),
            eq(dataAccessRequests.capability, "use"),
            eq(dataAccessRequests.status, "pending"),
          ),
        )
        .orderBy(desc(dataAccessRequests.createdAt), desc(dataAccessRequests.id))
        .limit(1);
      if (pending) return toAccessRequest(pending);
      const [row] = await tx
        .insert(dataAccessRequests)
        .values({
          dataAssetId: input.assetId,
          dataAssetVersionId: null,
          capability: "use",
          requesterUserId: input.requesterUserId,
          requesterOrgId: input.requesterOrgId,
          subjectKind: "user",
          subjectId: input.requesterUserId,
          reason: input.reason,
        })
        .returning();
      if (!row)
        throw new AppError(
          ErrorCode.INTERNAL_ERROR,
          "Data access request insert returned no row",
          500,
        );
      return toAccessRequest(row);
    });
  }

  runIdempotent<T>(input: { scope: string; key: string; create: () => Promise<T> }): Promise<T> {
    const id = `${input.scope}:${input.key}`;
    const existing = this.idempotent.get(id) as Promise<T> | undefined;
    if (existing) return existing;
    const created = input.create();
    this.idempotent.set(id, created);
    return created.catch((error) => {
      this.idempotent.delete(id);
      throw error;
    });
  }
}

function allowsUse(capabilities: string[]): boolean {
  return capabilities.some((capability) =>
    ["use", "download", "derive", "manage"].includes(capability),
  );
}

function toAsset(row: typeof dataAssets.$inferSelect): DataAsset {
  const tags = Array.isArray(row.metadata.tags)
    ? row.metadata.tags.filter((tag): tag is string => typeof tag === "string")
    : [];
  const elements = Array.isArray(row.metadata.elements)
    ? row.metadata.elements.filter((element): element is string => typeof element === "string")
    : [];
  return {
    id: row.id,
    providerOrgId: row.providerOrgId,
    ownerUserId: row.ownerUserId,
    ownerOrgId: row.ownerOrgId,
    ownerKind: row.ownerKind as DataAsset["ownerKind"],
    kind: row.kind as DataAsset["kind"],
    name: row.name,
    description: row.description,
    visibility: row.visibility as DataAsset["visibility"],
    lifecycle: row.lifecycle as DataAsset["lifecycle"],
    accessMode: row.accessMode as DataAsset["accessMode"],
    sensitivity: row.sensitivity as DataAsset["sensitivity"],
    tags,
    elements,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toVersion(
  row: typeof dataAssetVersions.$inferSelect,
  failedImport = false,
): DataAssetVersion {
  const failedDraft = failedImport && (row.status === "draft" || row.status === "validating");
  return {
    id: row.id,
    assetId: row.dataAssetId,
    version: row.version,
    status: failedDraft ? "failed" : (row.status as DataAssetVersion["status"]),
    manifestDigest: row.manifestDigest,
    manifest: row.manifest,
    immutableAt: row.immutableAt,
    createdBy: row.createdBy ?? "",
    createdAt: row.createdAt,
  };
}

// Keep Agent diagnostics (including absolute paths) in the database only.
function publicImportError(message: string | null) {
  if (!message) return null;
  const fileError = /\b(ENOENT|ENOTDIR|EACCES|EPERM)\b/.exec(message);
  if (fileError) return fileError[0];
  const knownErrors = [
    "Dataset path must be a managed directory without symbolic links",
    "Dataset contains a symbolic link",
    "Dataset contains a non-regular file",
    "Requested managedRootId is not configured on this Agent",
    "Managed data source authorization was withdrawn",
    "CP-local data scan timed out",
    "Managed replicas cannot be imported as ordinary datasets",
    "Federation media requires source-authorized publication",
  ];
  return knownErrors.find((cause) => message.includes(cause)) ?? "Agent scan failed";
}

function toImport(
  row: typeof dataAssetImports.$inferSelect,
  agentId: string | null = null,
): DataAssetImport {
  return {
    id: row.id,
    assetId: row.targetAssetId,
    version: row.targetVersion,
    sourceKind:
      row.sourceKind === "data-market"
        ? "platform-object"
        : (row.sourceKind as DataAssetImport["sourceKind"]),
    status: row.status as DataAssetImport["status"],
    agentId,
    managedRootId: row.sourceManagedRootId,
    relativePath: row.sourceRelativePath,
    errorMessage: row.status === "failed" ? publicImportError(row.errorMessage) : null,
    createdAt: row.createdAt,
    completedAt: row.completedAt,
  };
}

type DbTransaction = Parameters<Parameters<PgDb["transaction"]>[0]>[0];

function toAccessRequest(row: typeof dataAccessRequests.$inferSelect): DataAccessRequest {
  return {
    id: row.id,
    assetId: row.dataAssetId,
    requesterUserId: row.requesterUserId,
    requesterOrgId: row.requesterOrgId,
    status: row.status as DataAccessRequest["status"],
    reason: row.reason,
    reviewedBy: row.decidedBy,
    reviewedAt: row.decidedAt,
    createdAt: row.createdAt,
    capability: row.capability as DataAccessRequest["capability"],
    subjectKind: row.subjectKind as DataAccessRequest["subjectKind"],
    subjectId: row.subjectId,
    decisionReason: row.decisionReason,
    expiresAt: row.expiresAt,
  };
}

async function findDataGrant(
  tx: DbTransaction,
  assetId: string,
  versionId: string | null,
  subjectKind: string,
  subjectId: string,
): Promise<DataAccessGrant | null> {
  const [row] = await tx
    .select()
    .from(dataGrants)
    .where(
      and(
        eq(dataGrants.dataAssetId, assetId),
        versionId === null
          ? isNull(dataGrants.dataAssetVersionId)
          : eq(dataGrants.dataAssetVersionId, versionId),
        eq(dataGrants.subjectKind, subjectKind),
        eq(dataGrants.subjectId, subjectId),
      ),
    )
    .for("update")
    .limit(1);
  return row ? toGrant(row) : null;
}

async function createDataGrant(
  tx: DbTransaction,
  request: typeof dataAccessRequests.$inferSelect,
  review: DataAccessReviewInput,
  reviewedBy: string,
  startsAt: Date,
): Promise<DataAccessGrant> {
  const [row] = await tx
    .insert(dataGrants)
    .values({
      dataAssetId: request.dataAssetId,
      dataAssetVersionId: request.dataAssetVersionId,
      subjectKind: request.subjectKind,
      subjectId: request.subjectId,
      capabilities: [request.capability],
      status: "active",
      reason: review.reason ?? null,
      grantedBy: reviewedBy,
      startsAt,
      expiresAt: review.expiresAt ?? null,
    })
    .returning();
  if (!row) throw new AppError(ErrorCode.INTERNAL_ERROR, "Data grant insert failed", 500);
  return toGrant(row);
}

async function updateDataGrant(
  tx: DbTransaction,
  grantId: string,
  capability: string,
  review: DataAccessReviewInput,
  reviewedBy: string,
  startsAt: Date,
): Promise<DataAccessGrant> {
  const [row] = await tx
    .update(dataGrants)
    .set({
      startsAt,
      capabilities: [capability],
      status: "active",
      reason: review.reason ?? null,
      grantedBy: reviewedBy,
      expiresAt: review.expiresAt ?? null,
      revokedAt: null,
    })
    .where(eq(dataGrants.id, grantId))
    .returning();
  if (!row) throw new AppError(ErrorCode.INTERNAL_ERROR, "Data grant update failed", 500);
  return toGrant(row);
}

function toGrant(row: typeof dataGrants.$inferSelect): DataAccessGrant {
  return {
    id: row.id,
    assetId: row.dataAssetId,
    versionId: row.dataAssetVersionId,
    subjectKind: row.subjectKind as DataAccessGrant["subjectKind"],
    subjectId: row.subjectId,
    capabilities: row.capabilities,
    status: row.status as DataAccessGrant["status"],
    reason: row.reason,
    grantedBy: row.grantedBy,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
  };
}

export async function enqueueDataAssetCreation(
  tx: DbTransaction,
  row: typeof dataAssets.$inferSelect,
) {
  await insertAuthzOutbox(tx, dataAssetCreationTuples(row));
}

function dataAssetCreationTuples(row: typeof dataAssets.$inferSelect): AuthzTuple[] {
  const tuples: AuthzTuple[] = [dataAssetPlatformTuple(row.id)];
  if (row.ownerKind === "user" && row.ownerUserId) {
    tuples.push(dataAssetOwnerTuple({ assetId: row.id, userId: row.ownerUserId }));
  }
  if (row.ownerKind === "org" && row.ownerOrgId) {
    tuples.push(dataAssetOwnerOrgTuple({ assetId: row.id, orgId: row.ownerOrgId }));
  }
  if (row.ownerKind === "provider" && row.providerOrgId) {
    tuples.push(dataAssetProviderTuple({ assetId: row.id, providerOrgId: row.providerOrgId }));
  }
  if (row.visibility === "public" && row.lifecycle === "published") {
    tuples.push(...dataAssetPublicTuples({ assetId: row.id, accessMode: row.accessMode }));
  }
  return tuples;
}

async function insertAuthzOutbox(tx: DbTransaction, tuples: AuthzTuple[]): Promise<void> {
  if (tuples.length === 0) return;
  await tx.insert(authzOutbox).values(
    tuples.map((tuple) => ({
      operation: tuple.operation,
      resourceType: tuple.resource.type,
      resourceId: tuple.resource.id,
      relation: tuple.relation,
      subjectType: tuple.subject.type,
      subjectId: tuple.subject.id,
      subjectRelation: tuple.subject.relation ?? null,
      payload: tuple.payload ?? {},
    })),
  );
}
