import { type PgDb, workflowDrafts } from "@kuintessence/db";
import type { WorkflowPlacementConfig } from "@kuintessence/shared";
import { and, desc, eq, gte, lt, sql } from "drizzle-orm";

export interface WorkflowDraftInput {
  name: string;
  placementConfig: WorkflowPlacementConfig;
  yaml: string;
}

// PostgreSQL stores microseconds. The API exposes millisecond precision, so keep
// every successful update in a new millisecond even for two writes in one tick.
function ownedVersion(id: string, ownerId: string, updatedAt: Date) {
  return and(
    eq(workflowDrafts.id, id),
    eq(workflowDrafts.ownerId, ownerId),
    gte(workflowDrafts.updatedAt, updatedAt),
    lt(workflowDrafts.updatedAt, new Date(updatedAt.getTime() + 1)),
  );
}

export class WorkflowDraftService {
  constructor(private readonly db: PgDb) {}

  async create(ownerId: string, input: WorkflowDraftInput) {
    const [row] = await this.db
      .insert(workflowDrafts)
      .values({
        ownerId,
        name: input.name,
        yaml: input.yaml,
        placementConfig: input.placementConfig,
      })
      .returning();
    if (!row) throw new Error("Failed to create workflow draft");
    return row;
  }

  async getOwned(id: string, ownerId: string) {
    const [row] = await this.db
      .select()
      .from(workflowDrafts)
      .where(and(eq(workflowDrafts.id, id), eq(workflowDrafts.ownerId, ownerId)))
      .limit(1);
    return row ?? null;
  }

  async listOwned(ownerId: string) {
    return this.db
      .select()
      .from(workflowDrafts)
      .where(eq(workflowDrafts.ownerId, ownerId))
      .orderBy(desc(workflowDrafts.updatedAt));
  }

  async updateOwned(id: string, ownerId: string, input: WorkflowDraftInput, updatedAt: Date) {
    const [row] = await this.db
      .update(workflowDrafts)
      .set({
        name: input.name,
        yaml: input.yaml,
        placementConfig: input.placementConfig,
        updatedAt: sql`greatest(clock_timestamp() at time zone 'UTC', ${workflowDrafts.updatedAt} + interval '1 millisecond')`,
      })
      .where(ownedVersion(id, ownerId, updatedAt))
      .returning();
    return row ?? null;
  }

  async deleteOwned(id: string, ownerId: string, updatedAt: Date): Promise<boolean> {
    const rows = await this.db
      .delete(workflowDrafts)
      .where(ownedVersion(id, ownerId, updatedAt))
      .returning({ id: workflowDrafts.id });
    return rows.length > 0;
  }
}
