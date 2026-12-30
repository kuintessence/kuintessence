// Drizzle PG implementation of {@link MeteringRepository}.
//
// The companion file `metering.ts` ships an `InMemoryMeteringRepository`
// that the unit tests use. This module is the production adapter: it
// shares the same surface so `MeteringService`, `MeteringAggregator`,
// `metering-export`, and `metering-webhook` see the exact same contract
// regardless of whether the Server is running with PG or with the in-memory
// fake.
//
// Important Drizzle / postgres-js notes captured here so the next reader
// does not need to re-derive them:
//
//   - `bigint({ mode: "number" })` round-trips as JS `number`. That is
//     fine for our totals because the values are clamped at the schema
//     boundary (cpu_core_seconds etc. are bounded by wall-clock seconds
//     × CPUs, which never overflows Number.MAX_SAFE_INTEGER for any
//     plausible job).
//   - `numeric(20, 4)` round-trips as a `string` in postgres-js. The
//     repository converts to `number` on read and back to a string on
//     write so the in-memory and PG repos stay perfectly interchangeable
//     from the service's point of view.
//   - The hourly / daily / monthly tables share the composite PK
//     `(bucket_start, org_id, user_id, cluster_name)`. That tuple is the
//     `target` of `onConflictDoUpdate` for the upsert path.
//   - The unique job_id index arbitrates concurrent inserts. RETURNING is
//     empty for a duplicate, which the service reports as already recorded.

import {
  type MeteringUsageBucketRow as DbBucketRow,
  type MeteringUsageRawRow as DbRawRow,
  type MeteringUsageBucketInsert,
  meteringUsageDaily,
  meteringUsageHourly,
  meteringUsageMonthly,
  meteringUsageRaw,
  type PgDb,
  type PgTransaction,
} from "@kuintessence/db";
import { and, getTableName, gte, inArray, lt, lte, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type {
  ExportRequest,
  JobUsageRecord,
  MeteringRepository,
  Period,
  QueryResult,
  QueryResultRow,
  RawQueryFilter,
  TenantScope,
  UsageBucketRow,
  UsageRawRow,
} from "./metering";

type BucketTable =
  | typeof meteringUsageHourly
  | typeof meteringUsageDaily
  | typeof meteringUsageMonthly;

// Ten bound columns per bucket. Keep each insert below the driver parameter limit.
const bucketsPerInsert = 5_000;

export class DrizzleMeteringRepository implements MeteringRepository {
  constructor(
    private readonly connection: PgDb,
    private readonly db: PgDb | PgTransaction = connection,
  ) {}

  withRollupTransaction<T>(work: (repo: MeteringRepository) => Promise<T>): Promise<T> {
    if (this.db !== this.connection) return work(this);
    return this.connection.transaction(
      (tx) => work(new DrizzleMeteringRepository(this.connection, tx)),
      { isolationLevel: "repeatable read" },
    );
  }

  async rollupExpired(period: Exclude<Period, "raw">, cutoff: Date) {
    const source = {
      hourly: meteringUsageRaw,
      daily: meteringUsageHourly,
      monthly: meteringUsageDaily,
    }[period];
    const target = bucketTableFor(period);
    const timeColumn = sql.identifier(period === "hourly" ? "finished_at" : "bucket_start");
    const sourceCount = period === "hourly" ? sql`1` : sql`job_count`;
    const unit = { hourly: "hour", daily: "day", monthly: "month" }[period];

    // DELETE RETURNING is the exact input to the upsert. Both operations roll back together.
    const [result] = await this.db.execute<{
      bucketsWritten: number;
      sourceRowsDeleted: number;
    }>(sql`
      WITH expired AS (
        DELETE FROM ${source} WHERE ${timeColumn} < ${cutoff.toISOString()}::timestamptz
        RETURNING ${timeColumn} AS source_time, org_id, user_id, cluster_name,
          cpu_core_seconds, gpu_seconds, memory_mb_seconds, storage_mb_seconds, network_egress_mb,
          ${sourceCount} AS jobs
      ), written AS (
        INSERT INTO ${target} AS existing (
          bucket_start, org_id, user_id, cluster_name, cpu_core_seconds, gpu_seconds,
          memory_mb_seconds, storage_mb_seconds, network_egress_mb, job_count
        )
        SELECT date_trunc(${unit}::text, source_time, 'UTC'), org_id, user_id, cluster_name,
          sum(cpu_core_seconds), sum(gpu_seconds), sum(memory_mb_seconds), sum(storage_mb_seconds),
          sum(network_egress_mb), sum(jobs)
        FROM expired GROUP BY 1, 2, 3, 4
        ON CONFLICT (bucket_start, org_id, user_id, cluster_name) DO UPDATE SET
          cpu_core_seconds = existing.cpu_core_seconds + excluded.cpu_core_seconds,
          gpu_seconds = existing.gpu_seconds + excluded.gpu_seconds,
          memory_mb_seconds = existing.memory_mb_seconds + excluded.memory_mb_seconds,
          storage_mb_seconds = existing.storage_mb_seconds + excluded.storage_mb_seconds,
          network_egress_mb = existing.network_egress_mb + excluded.network_egress_mb,
          job_count = existing.job_count + excluded.job_count
        RETURNING 1
      )
      SELECT (SELECT count(*)::float8 FROM written) AS "bucketsWritten",
        (SELECT count(*)::float8 FROM expired) AS "sourceRowsDeleted"
    `);
    if (!result) throw new Error("Missing metering rollup counts");
    return result;
  }

  async insertRaw(record: JobUsageRecord, recordedAt: Date): Promise<UsageRawRow | null> {
    const inserted = await this.db
      .insert(meteringUsageRaw)
      .values({
        jobId: record.jobId,
        userId: record.userId,
        orgId: record.orgId,
        agentId: record.agentId,
        clusterName: record.clusterName,
        appTemplateKey: record.appTemplateKey,
        cpuCoreSeconds: record.cpuCoreSeconds,
        gpuSeconds: record.gpuSeconds,
        memoryMbSeconds: record.memoryMbSeconds,
        storageMbSeconds: record.storageMbSeconds,
        networkEgressMb: record.networkEgressMb.toString(),
        startedAt: record.startedAt,
        finishedAt: record.finishedAt,
        recordedAt,
        metadata: record.metadata,
      })
      .onConflictDoNothing({ target: meteringUsageRaw.jobId })
      .returning();
    const row = inserted[0];
    if (!row) {
      return null;
    }
    return rawDbRowToDomain(row);
  }

  async *streamGroups(scope: TenantScope, req: ExportRequest): AsyncGenerator<QueryResult> {
    const client = this.connection.$client;
    const raw = req.period === "raw";
    const table = client(
      getTableName(req.period === "raw" ? meteringUsageRaw : bucketTableFor(req.period)),
    );
    const time = client(raw ? "started_at" : "bucket_start");
    const group =
      req.grouping === "app"
        ? raw
          ? client`coalesce(app_template_key,'<no-app>')`
          : client`'app:unavailable-on-app'::text`
        : client(
            { user: "user_id", org: "org_id", cluster: "cluster_name", job: "job_id" }[
              req.grouping
            ],
          );
    const filter =
      scope.kind === "all" ? client`true` : client`org_id = any(${scope.orgIds}::uuid[])`;
    // One statement gives the count and all pages the same MVCC snapshot.
    const cursor = client<(QueryResultRow & { total: number })[]>`
      with grouped as (
        select ${group}::text as "groupKey",
          sum(cpu_core_seconds)::float8 as "cpuCoreSeconds",sum(gpu_seconds)::float8 as "gpuSeconds",
          sum(memory_mb_seconds)::float8 as "memoryMbSeconds",sum(storage_mb_seconds)::float8 as "storageMbSeconds",
          sum(network_egress_mb)::float8 as "networkEgressMb",
          ${raw ? client`count(*)` : client`sum(job_count)`}::float8 as "jobCount"
        from ${table} where ${time} between ${req.from}::timestamptz and ${req.to}::timestamptz and ${filter}
        group by 1
      )
      select totals.total,page.* from (select count(*)::int as total from grouped) totals
      left join (select * from grouped order by "groupKey" collate "C" limit ${req.limit ?? null} offset ${req.offset}) page on true
      order by page."groupKey" collate "C"
    `.cursor(512);
    for await (const batch of cursor) {
      yield {
        total: batch[0]?.total ?? 0,
        rows: batch.flatMap(({ total: _, ...row }) => (row.groupKey === null ? [] : [row])),
      };
    }
  }

  async selectRaw(filter: RawQueryFilter): Promise<UsageRawRow[]> {
    const conditions = [];
    const time = meteringUsageRaw[filter.timeColumn ?? "startedAt"];
    if (filter.from) conditions.push(gte(time, filter.from));
    if (filter.to) conditions.push(lte(time, filter.to));
    const scopeCond = scopeToCondition(meteringUsageRaw.orgId, filter.scope);
    if (scopeCond) conditions.push(scopeCond);
    if (filter.finishedBefore) {
      conditions.push(lt(meteringUsageRaw.finishedAt, filter.finishedBefore));
    }

    const rows = await this.db
      .select()
      .from(meteringUsageRaw)
      .where(and(...conditions));
    return rows.map(rawDbRowToDomain);
  }

  async selectBuckets(
    period: Exclude<Period, "raw">,
    filter: { scope: TenantScope; from: Date; to: Date },
  ): Promise<UsageBucketRow[]> {
    const table = bucketTableFor(period);
    const conditions = [gte(table.bucketStart, filter.from), lte(table.bucketStart, filter.to)];
    const scopeCond = scopeToCondition(table.orgId, filter.scope);
    if (scopeCond) conditions.push(scopeCond);

    const rows = await this.db
      .select()
      .from(table)
      .where(and(...conditions));
    return rows.map(bucketDbRowToDomain);
  }

  async upsertBuckets(
    period: Exclude<Period, "raw">,
    rows: UsageBucketRow[],
    add = false,
  ): Promise<void> {
    if (rows.length === 0) return;
    if (rows.length > bucketsPerInsert) {
      await this.withRollupTransaction(async (repo) => {
        for (let start = 0; start < rows.length; start += bucketsPerInsert) {
          await repo.upsertBuckets(period, rows.slice(start, start + bucketsPerInsert), add);
        }
      });
      return;
    }
    const table = bucketTableFor(period);
    const values: MeteringUsageBucketInsert[] = rows.map((r) => ({
      bucketStart: r.bucketStart,
      userId: r.userId,
      orgId: r.orgId,
      clusterName: r.clusterName,
      cpuCoreSeconds: r.cpuCoreSeconds,
      gpuSeconds: r.gpuSeconds,
      memoryMbSeconds: r.memoryMbSeconds,
      storageMbSeconds: r.storageMbSeconds,
      networkEgressMb: r.networkEgressMb.toString(),
      jobCount: r.jobCount,
    }));

    const value = (column: AnyPgColumn) => {
      const incoming = sql`excluded.${sql.identifier(column.name)}`;
      return add ? sql`${column} + ${incoming}` : incoming;
    };
    // Composite PK: (bucket_start, org_id, user_id, cluster_name) — same
    // for hourly/daily/monthly. The aggregator already collapsed any
    // intra-batch duplicates, so we can ship the values straight in.
    await this.db
      .insert(table)
      .values(values)
      .onConflictDoUpdate({
        target: [table.bucketStart, table.orgId, table.userId, table.clusterName],
        set: {
          cpuCoreSeconds: value(table.cpuCoreSeconds),
          gpuSeconds: value(table.gpuSeconds),
          memoryMbSeconds: value(table.memoryMbSeconds),
          storageMbSeconds: value(table.storageMbSeconds),
          networkEgressMb: value(table.networkEgressMb),
          jobCount: value(table.jobCount),
        },
      });
  }

  async deleteRawOlderThan(cutoff: Date): Promise<number> {
    const deleted = await this.db
      .delete(meteringUsageRaw)
      .where(lt(meteringUsageRaw.finishedAt, cutoff));
    return deleted.count;
  }

  async deleteHourlyOlderThan(cutoff: Date): Promise<number> {
    const deleted = await this.db
      .delete(meteringUsageHourly)
      .where(lt(meteringUsageHourly.bucketStart, cutoff));
    return deleted.count;
  }

  async deleteDailyOlderThan(cutoff: Date): Promise<number> {
    const deleted = await this.db
      .delete(meteringUsageDaily)
      .where(lt(meteringUsageDaily.bucketStart, cutoff));
    return deleted.count;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

function bucketTableFor(period: Exclude<Period, "raw">): BucketTable {
  if (period === "hourly") return meteringUsageHourly;
  if (period === "daily") return meteringUsageDaily;
  return meteringUsageMonthly;
}

function scopeToCondition(
  // The Drizzle column type is parameterised over the column's data
  // type; we only need to compare it against a string array, so the
  // narrowest helper signature is "any UUID-bearing column on a PG
  // table" — captured by `inArray`'s own typing.
  orgIdColumn: Parameters<typeof inArray>[0],
  scope: TenantScope,
) {
  if (scope.kind === "all") return undefined;
  if (scope.orgIds.length === 0) {
    // Empty scope = the principal can see no data. Force an always-false
    // predicate so the driver returns zero rows without us having to
    // short-circuit at every call site.
    return sql`false`;
  }
  return inArray(orgIdColumn, scope.orgIds);
}

function rawDbRowToDomain(row: DbRawRow): UsageRawRow {
  return {
    id: row.id,
    jobId: row.jobId,
    userId: row.userId,
    orgId: row.orgId,
    agentId: row.agentId,
    clusterName: row.clusterName,
    appTemplateKey: row.appTemplateKey,
    cpuCoreSeconds: row.cpuCoreSeconds,
    gpuSeconds: row.gpuSeconds,
    memoryMbSeconds: row.memoryMbSeconds,
    storageMbSeconds: row.storageMbSeconds,
    // Drizzle returns `numeric` columns as `string` to preserve precision.
    // We coerce to number at the boundary so the domain layer sees the
    // same type the in-memory repo emits.
    networkEgressMb: numericStringToNumber(row.networkEgressMb),
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    recordedAt: row.recordedAt,
    ...(row.metadata ? { metadata: row.metadata as Record<string, unknown> } : {}),
  };
}

function bucketDbRowToDomain(row: DbBucketRow): UsageBucketRow {
  return {
    bucketStart: row.bucketStart,
    userId: row.userId,
    orgId: row.orgId,
    clusterName: row.clusterName,
    cpuCoreSeconds: row.cpuCoreSeconds,
    gpuSeconds: row.gpuSeconds,
    memoryMbSeconds: row.memoryMbSeconds,
    storageMbSeconds: row.storageMbSeconds,
    networkEgressMb: numericStringToNumber(row.networkEgressMb),
    jobCount: row.jobCount,
  };
}

function numericStringToNumber(value: string): number {
  const n = Number(value);
  if (!Number.isFinite(n)) {
    throw new Error(`metering: numeric column produced non-finite value: ${value}`);
  }
  return n;
}
