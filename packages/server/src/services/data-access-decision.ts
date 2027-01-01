import {
  authzOutbox,
  dataAccessPolicies,
  dataGrants,
  type PgDb,
  type PgTransaction,
} from "@kuintessence/db";
import { and, eq, inArray, isNull, lte, or } from "drizzle-orm";
import { dataAssetGrantTuples } from "../authz/projection";
import type { AuthzTuple } from "../authz/service";
import { datasetSourceAuthority } from "../federation/dataset-authority";

export interface ActiveDataAccessInput {
  assetId: string;
  versionId?: string;
  actorUserId: string;
  orgIds: string[];
  capability: "view" | "use";
  now?: Date;
}

export async function hasActiveDataAccess(
  db: PgDb | PgTransaction,
  input: ActiveDataAccessInput,
): Promise<boolean> {
  return (await evaluateActiveDataAccess(db, input)).allowed;
}

export interface DataAccessAuthorization {
  allowed: boolean;
  expiresAtUnixMs: number;
}

export async function evaluateActiveDataAccess(
  db: PgDb | PgTransaction,
  input: ActiveDataAccessInput,
): Promise<DataAccessAuthorization> {
  const now = input.now ?? new Date(Date.now());
  const check = async (tx: PgTransaction) => {
    const source = input.capability === "use" ? await datasetSourceAuthority(tx, input, now) : null;
    if (source && !source.allowed) return { allowed: false, expiresAtUnixMs: 0 };
    const subject = or(
      and(eq(dataGrants.subjectKind, "user"), eq(dataGrants.subjectId, input.actorUserId)),
      ...input.orgIds.map((orgId) =>
        and(eq(dataGrants.subjectKind, "org"), eq(dataGrants.subjectId, orgId)),
      ),
    );
    const version = input.versionId
      ? or(
          isNull(dataGrants.dataAssetVersionId),
          eq(dataGrants.dataAssetVersionId, input.versionId),
        )
      : isNull(dataGrants.dataAssetVersionId);
    const grants = await tx
      .select()
      .from(dataGrants)
      .where(
        and(
          eq(dataGrants.dataAssetId, input.assetId),
          eq(dataGrants.status, "active"),
          version,
          subject,
        ),
      );
    const policySubject = or(
      and(
        eq(dataAccessPolicies.subjectKind, "user"),
        eq(dataAccessPolicies.subjectId, input.actorUserId),
      ),
      ...input.orgIds.map((orgId) =>
        and(eq(dataAccessPolicies.subjectKind, "org"), eq(dataAccessPolicies.subjectId, orgId)),
      ),
    );
    const policyVersion = input.versionId
      ? or(
          isNull(dataAccessPolicies.dataAssetVersionId),
          eq(dataAccessPolicies.dataAssetVersionId, input.versionId),
        )
      : isNull(dataAccessPolicies.dataAssetVersionId);
    const policies = await tx
      .select()
      .from(dataAccessPolicies)
      .where(
        and(
          eq(dataAccessPolicies.dataAssetId, input.assetId),
          eq(dataAccessPolicies.status, "active"),
          policyVersion,
          policySubject,
        ),
      );

    await expireAccessRows(tx, grants, policies, now);

    const activePolicies = policies.filter(
      (policy) => policy.expiresAt === null || policy.expiresAt > now,
    );
    if (
      activePolicies.some(
        (policy) => policy.effect === "deny" && allows(policy.capabilities, input.capability),
      )
    ) {
      return { allowed: false, expiresAtUnixMs: 0 };
    }
    const alternatives = [
      ...grants.filter(
        (grant) =>
          grant.startsAt <= now &&
          (grant.expiresAt === null || grant.expiresAt > now) &&
          allows(grant.capabilities, input.capability),
      ),
      ...activePolicies.filter(
        (policy) => policy.effect === "allow" && allows(policy.capabilities, input.capability),
      ),
    ];
    return {
      allowed: alternatives.length > 0,
      expiresAtUnixMs: Math.min(
        source?.expiresAtUnixMs ?? Number.POSITIVE_INFINITY,
        Math.max(
          0,
          ...alternatives.map((row) => row.expiresAt?.getTime() ?? Number.POSITIVE_INFINITY),
        ),
      ),
    };
  };
  return "rollback" in db ? check(db) : db.transaction(check);
}

function allows(capabilities: string[], requested: "view" | "use"): boolean {
  if (requested === "view") {
    return capabilities.some((capability) =>
      ["view", "use", "download", "derive", "manage"].includes(capability),
    );
  }
  return capabilities.some((capability) =>
    ["use", "download", "derive", "manage"].includes(capability),
  );
}

type ExpiringRow = { id: string; expiresAt: Date | null };

export async function expireAccessRows(
  tx: PgTransaction,
  grants: readonly ExpiringRow[],
  policies: readonly ExpiringRow[],
  now: Date,
): Promise<void> {
  const expired = (row: ExpiringRow) => row.expiresAt !== null && row.expiresAt <= now;
  const grantIds = grants.filter(expired).map((grant) => grant.id);
  const policyIds = policies.filter(expired).map((policy) => policy.id);
  if (!grantIds.length && !policyIds.length) return;

  // A renewal can reuse the row between the access check and this update.
  // Only remove relationships for rows actually expired by this transaction.
  const expiredGrants = grantIds.length
    ? await tx
        .update(dataGrants)
        .set({ status: "expired" })
        .where(
          and(
            inArray(dataGrants.id, grantIds),
            eq(dataGrants.status, "active"),
            lte(dataGrants.expiresAt, now),
          ),
        )
        .returning()
    : [];
  const expiredPolicies = policyIds.length
    ? await tx
        .update(dataAccessPolicies)
        .set({ status: "disabled", updatedAt: now })
        .where(
          and(
            inArray(dataAccessPolicies.id, policyIds),
            eq(dataAccessPolicies.status, "active"),
            lte(dataAccessPolicies.expiresAt, now),
          ),
        )
        .returning()
    : [];
  const expiredAllows = expiredPolicies.filter((policy) => policy.effect === "allow");
  const tuples = [...expiredGrants, ...expiredAllows]
    .filter((row) => row.dataAssetVersionId === null)
    .flatMap((row) =>
      dataAssetGrantTuples({
        assetId: row.dataAssetId,
        subjectKind: row.subjectKind,
        subjectId: row.subjectId,
        capabilities: row.capabilities,
        operation: "delete",
      }),
    );
  await insertOutbox(tx, tuples);
}

async function insertOutbox(tx: PgTransaction, tuples: AuthzTuple[]): Promise<void> {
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
