import { agents, agentModuleInventories as inventories, type PgDb } from "@kuintessence/db";
import { AppError, ErrorCode, type ModuleInventory } from "@kuintessence/shared";
import { eq } from "drizzle-orm";
import type { CpScope } from "../middleware/cp-rbac";

export class ModuleInventoryService {
  constructor(private readonly db: PgDb) {}

  async snapshot(
    scope: CpScope,
    agentId: string,
    update?: ModuleInventory & { actor: string },
  ): Promise<ModuleInventory> {
    return this.db.transaction(async (tx) => {
      const [agent] = await tx
        .select({ orgId: agents.providerOrgId })
        .from(agents)
        .where(eq(agents.agentId, agentId))
        .for(update ? "update" : "share");
      const orgId = agent?.orgId;
      if (
        !orgId ||
        (scope.activeOrganizationId && orgId !== scope.activeOrganizationId) ||
        (!scope.isPlatformWide && scope.localAllowed !== false && !scope.orgIds.includes(orgId))
      ) {
        throw new AppError(ErrorCode.FORBIDDEN, "Agent outside provider scope", 403);
      }
      const [stored] = await tx.select().from(inventories).where(eq(inventories.agentId, agentId));
      const current = stored?.providerOrgId === orgId ? stored : { modules: [], revision: 0 };
      if (!update) return { modules: current.modules, revision: current.revision };
      if (update.revision !== current.revision)
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          "Module inventory changed. Reload the current inventory before saving.",
          409,
        );
      const values = {
        providerOrgId: orgId,
        modules: update.modules,
        revision: current.revision + 1,
        updatedBy: update.actor,
        updatedAt: new Date(),
      };
      await tx
        .insert(inventories)
        .values({ agentId, ...values })
        .onConflictDoUpdate({ target: inventories.agentId, set: values });
      return { modules: values.modules, revision: values.revision };
    });
  }
}
