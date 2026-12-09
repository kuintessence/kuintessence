import {
  agentModuleScans,
  agents,
  agentModuleInventories as inventories,
  type PgDb,
} from "@kuintessence/db";
import {
  AppError,
  type EnvironmentModule,
  ErrorCode,
  type ModuleInventory,
  type ModuleScanObservation,
  moduleKey,
  moduleScanSucceeded,
} from "@kuintessence/shared";
import { and, eq } from "drizzle-orm";
import type { CpScope } from "../middleware/cp-rbac";

export const moduleInit = `if test -n "\${KQ_MODULE_INIT:-}"; then
  . "$KQ_MODULE_INIT" >&2 || { echo KQ_MODULE_INIT_FAILED >&2; exit 1; }
fi`;

export function indexModuleBindings(modules: EnvironmentModule[]) {
  return new Map(modules.map((m) => [moduleKey(m), m]));
}

export function changedModuleBinding(
  bindings: EnvironmentModule[],
  current: Map<string, EnvironmentModule>,
) {
  return bindings.find((m) => {
    const row = current.get(moduleKey(m));
    return (
      !row || row.external?.spec !== m.external?.spec || row.external?.prefix !== m.external?.prefix
    );
  });
}

export function assertModuleBindings(bindings: EnvironmentModule[], modules: EnvironmentModule[]) {
  const changed = changedModuleBinding(bindings, indexModuleBindings(modules));
  if (changed)
    throw new AppError(
      ErrorCode.VALIDATION_ERROR,
      `Module mapping changed: ${moduleKey(changed)}. Reverify this environment`,
      409,
    );
}

export async function providerModules(db: Pick<PgDb, "select">, agentId: string, orgId: string) {
  const [inventory] = await db
    .select({ modules: inventories.modules })
    .from(inventories)
    .where(and(eq(inventories.agentId, agentId), eq(inventories.providerOrgId, orgId)));
  return inventory?.modules ?? [];
}

export function configuredObservations(scopes: string[][], observations: ModuleScanObservation[]) {
  const included = new Set(scopes.map((scope) => JSON.stringify(scope)));
  return observations.filter((o) => !o.scope.length || included.has(JSON.stringify(o.scope)));
}

export class ModuleInventoryService {
  constructor(private readonly db: PgDb) {}

  async snapshot(
    scope: CpScope,
    agentId: string,
    update?: ModuleInventory & { actor: string; scanAttempt?: string },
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
      if (update.scanAttempt) {
        // The scanner locks the same Agent before publishing observations and inventory.
        const [scan] = await tx
          .select()
          .from(agentModuleScans)
          .where(
            and(eq(agentModuleScans.agentId, agentId), eq(agentModuleScans.providerOrgId, orgId)),
          );
        if (scan?.lastAttempt?.toISOString() !== update.scanAttempt)
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            "Scan changed. Refresh the scan and review this mapping again.",
            409,
          );
        const observed = new Set(
          configuredObservations(scan.scopes, scan.observations)
            .filter(moduleScanSucceeded)
            .flatMap((o) => o.names.map((name) => moduleKey({ name, scope: o.scope }))),
        );
        const existing = new Map(current.modules.map((m) => [moduleKey(m), m.external]));
        for (const row of update.modules) {
          const key = moduleKey(row);
          const old = existing.get(key);
          if (
            row.external &&
            (row.external.spec !== old?.spec || row.external.prefix !== old.prefix) &&
            !observed.has(key)
          )
            throw new AppError(
              ErrorCode.VALIDATION_ERROR,
              "Module outside current scan. Refresh before saving.",
              409,
            );
        }
      }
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
