import {
  agentModuleInventories,
  agents,
  computeCenters,
  computeClusterAgents,
  computeClusters,
  type PgDb,
  agentModuleScans as scans,
} from "@kuintessence/db";
import {
  AppError,
  EnvironmentModuleSchema,
  ErrorCode,
  hpcSchedulers,
  type ModuleScanObservation,
  type ModuleScanSettings,
  ModuleScanSettingsSchema,
  type ModuleScanView,
  moduleKey,
  moduleScanSucceeded,
  parseModuleList,
  reconcileModuleInventory,
} from "@kuintessence/shared";
import { and, eq, inArray, isNull, lte, ne, or } from "drizzle-orm";
import { z } from "zod";
import type { AgentDispatcher } from "../grpc/dispatcher";
import type { CpScope } from "../middleware/cp-rbac";
import { writeAudit } from "./audit-log-writer";
import { configuredObservations, moduleInit } from "./module-inventory";
import probes from "./module-probes.py" with { type: "text" };
import type { ShellExecRegistry } from "./shell-exec-registry";

type Db = Pick<PgDb, "select" | "insert" | "update">;
type Scan = typeof scans.$inferSelect;
const marker = "KQ_MODULE_LIST_COMPLETE";
class ModuleCommandUnavailable extends AppError {
  constructor() {
    super(ErrorCode.VALIDATION_ERROR, "Environment Modules is not configured on this site", 409);
  }
}
function moduleSetup(scope: string[]) {
  ModuleScanSettingsSchema.parse({ intervalHours: 0, scopes: scope.length ? [scope] : [] });
  return [
    "set -eo pipefail",
    moduleInit,
    'type module >/dev/null 2>&1 || { if test -n "$KQ_MODULE_INIT"; then echo KQ_MODULE_INIT_FAILED >&2; else echo KQ_MODULE_UNAVAILABLE >&2; fi; exit 1; }',
    ...(scope.length
      ? [
          `module load ${scope.map((m) => `'${m}'`).join(" ")} >/dev/null || { echo KQ_MODULE_SCOPE_FAILED >&2; exit 1; }`,
        ]
      : []),
  ];
}
export function moduleScanCommand(scope: string[]) {
  return [
    ...moduleSetup(scope),
    'if test -n "$LMOD_CMD"; then module --terse --show_hidden avail; else module -t avail --all; fi 2>&1 | head -c 2000001',
    `printf '\\n%s\\n' '${marker}'`,
  ].join("\n");
}
export function layerCommand(scope: string[], names: string[]) {
  const safe = z.array(EnvironmentModuleSchema.shape.name).max(20).parse(names);
  return [
    ...moduleSetup(scope),
    `for name in ${safe.map((n) => `'${n}'`).join(" ")}; do`,
    '  if ! description=$(module show "$name" 2>&1); then status=error',
    `  elif grep -Eiq '(^|[[:space:]])((prepend[-_]path|append[-_]path|setenv)[^[:alnum:]_]+MODULEPATH([[:space:]",)]|$)|module[[:space:]]+use[[:space:]])' <<< "$description"; then status=layer`,
    "  else status=leaf; fi",
    '  printf "%s\\t%s\\n" "$status" "$name"',
    "done",
  ].join("\n");
}

export function scannedNames(output: string) {
  if (
    !output.endsWith(`\n${marker}\n`) ||
    Buffer.byteLength(output) > 2_000_000 + marker.length + 2
  )
    throw new Error("Incomplete or oversized module listing");
  const rows = parseModuleList(output.slice(0, -marker.length - 2));
  if (rows.some((row) => row.external || row.scope)) throw new Error("Unexpected external in scan");
  return rows.map((row) => row.name);
}

export function modulePrefixHints(output: string) {
  const hints = new Map<string, string>();
  for (const line of output.split("\n")) {
    // Tcl Modules and Lmod render either whitespace-separated or function-style directives.
    const m =
      /^\s*(setenv|(?:prepend|append)[-_]path)[(\s]+["']?([A-Z][A-Z0-9_]*)["']?[,\s]+["']?(\/[\w.+/-]+)["']?\)?\s*$/.exec(
        line,
      );
    if (!m) continue;
    const [, operation, variable, value] = m;
    if (!variable || !value) continue;
    const root =
      operation === "setenv" && /(?:_ROOT|_HOME|^EBROOT[A-Z0-9]+)$/.test(variable)
        ? value
        : variable === "CMAKE_PREFIX_PATH"
          ? value
          : variable === "PATH" && value.endsWith("/bin")
            ? value.slice(0, -4)
            : /^(?:LD_LIBRARY_PATH|LIBRARY_PATH)$/.test(variable) && /\/lib(?:64)?$/.test(value)
              ? value.replace(/\/lib(?:64)?$/, "")
              : null;
    if (
      root &&
      EnvironmentModuleSchema.shape.external.unwrap().shape.prefix.safeParse(root).success
    )
      hints.set(root, variable);
  }
  return Array.from(hints, ([prefix, evidence]) => ({ prefix, evidence })).slice(0, 16);
}

async function owner(tx: Db, agentId: string, scope?: CpScope) {
  const [agent] = await tx
    .select({ org: agents.providerOrgId })
    .from(agents)
    .innerJoin(computeClusterAgents, eq(computeClusterAgents.agentId, agents.agentId))
    .innerJoin(computeClusters, eq(computeClusters.id, computeClusterAgents.clusterId))
    .innerJoin(
      computeCenters,
      and(
        eq(computeCenters.id, computeClusters.centerId),
        eq(computeCenters.orgId, agents.providerOrgId),
      ),
    )
    .where(and(eq(agents.agentId, agentId), inArray(agents.schedulerType, hpcSchedulers)))
    .for("update", { of: agents });
  if (
    !agent?.org ||
    (scope?.activeOrganizationId && scope.activeOrganizationId !== agent.org) ||
    (scope &&
      !scope.isPlatformWide &&
      scope.localAllowed !== false &&
      !scope.orgIds.includes(agent.org))
  )
    throw new AppError(
      ErrorCode.FORBIDDEN,
      "Select a bound Slurm, PBS Pro or Torque Agent in this organization",
      403,
    );
  return agent.org;
}
function view(row?: Scan): ModuleScanView {
  return {
    intervalHours: row?.intervalHours ?? 24,
    scopes: row?.scopes ?? [],
    revision: row?.revision ?? 0,
    pending: row?.nextRunAt ? row.nextRunAt.getTime() <= Date.now() : !row,
    running: !!row?.leaseUntil && row.leaseUntil.getTime() > Date.now(),
    lastAttempt: row?.lastAttempt?.toISOString() ?? null,
    observations: row ? configuredObservations(row.scopes, row.observations) : [],
  };
}

export class ModuleScanService {
  constructor(
    private db: PgDb,
    private dispatcher: Pick<
      AgentDispatcher,
      "onlineAgentIds" | "pushShellExec" | "moduleScanCapability"
    >,
    private replies: ShellExecRegistry,
  ) {}
  private async record(tx: Db, agentId: string, org: string) {
    const [row] = await tx.select().from(scans).where(eq(scans.agentId, agentId));
    if (row?.providerOrgId === org) return row;
    const [fresh] = await tx
      .insert(scans)
      .values({ agentId, providerOrgId: org })
      .onConflictDoUpdate({
        target: scans.agentId,
        set: {
          providerOrgId: org,
          intervalHours: 24,
          scopes: [],
          observations: [],
          revision: 0,
          requestedBy: null,
          lease: null,
          leaseUntil: null,
          lastAttempt: null,
          nextRunAt: new Date(),
        },
      })
      .returning();
    if (!fresh) throw new Error("Missing scan state");
    return fresh;
  }

  async control(
    scope: CpScope,
    agentId: string,
    action?: "schedule" | "request",
    actor?: string,
    settings?: ModuleScanSettings & { revision: number },
  ) {
    const result = await this.db.transaction(async (tx) => {
      const org = await owner(tx, agentId, scope);
      if (action === "request" && this.dispatcher.moduleScanCapability(agentId) === "upgrade")
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          "Update Agent to enable authenticated module scanning",
          409,
        );
      if (!action) {
        const [row] = await tx
          .select()
          .from(scans)
          .where(and(eq(scans.agentId, agentId), eq(scans.providerOrgId, org)));
        return view(row);
      }
      const row = await this.record(tx, agentId, org);
      if (view(row).running) {
        if (action === "request") return view(row);
        throw new AppError(ErrorCode.VALIDATION_ERROR, "Scan in progress", 409);
      }
      if (settings && settings.revision !== row.revision)
        throw new AppError(ErrorCode.VALIDATION_ERROR, "Scan schedule changed", 409);
      const [updated] = await tx
        .update(scans)
        .set({
          requestedBy: actor,
          lease: null,
          leaseUntil: null,
          nextRunAt: new Date(),
          ...(settings
            ? {
                intervalHours: settings.intervalHours,
                scopes: settings.scopes,
                observations: configuredObservations(settings.scopes, view(row).observations),
                revision: row.revision + 1,
                nextRunAt:
                  settings.intervalHours ||
                  !row.lastAttempt ||
                  JSON.stringify(row.scopes) !== JSON.stringify(settings.scopes)
                    ? new Date()
                    : null,
              }
            : {}),
        })
        .where(eq(scans.agentId, agentId))
        .returning();
      return view(updated);
    });
    if (action && actor)
      await writeAudit(this.db, {
        actor,
        action: `agent.module_scan.${action}`,
        target: agentId,
        diff: { after: { revision: result.revision } },
      });
    return { ...result, capability: this.dispatcher.moduleScanCapability(agentId) };
  }

  async layers(scope: CpScope, id: string, parent: string[], offset: number, observedAt: string) {
    const state = await this.control(scope, id);
    const observation = state.observations.find(
      (o) =>
        moduleScanSucceeded(o) &&
        o.observedAt === observedAt &&
        JSON.stringify(o.scope) === JSON.stringify(parent),
    );
    if (!observation || parent.length >= 4)
      throw new AppError(ErrorCode.VALIDATION_ERROR, "Scan changed; select a current scope", 409);
    const names = observation.names.filter((n) => !parent.includes(n)).slice(offset, offset + 20);
    if (!names.length) return { rows: [], more: false };
    const lines = (await this.inspectOutput(id, layerCommand(parent, names))).trimEnd().split("\n");
    if (lines.length !== names.length) throw new Error("Incomplete module layer inspection");
    const rows = names.map((name, i) => {
      const [status, actual] = (lines[i] ?? "").split("\t");
      if (name !== actual) throw new Error("Incomplete module layer inspection");
      return { name, status: z.enum(["layer", "leaf", "error"]).parse(status) };
    });
    return {
      rows,
      more: offset + names.length < observation.names.filter((n) => !parent.includes(n)).length,
    };
  }

  async inspect(scope: CpScope, id: string, input: string, loadScope?: string[]) {
    const name = EnvironmentModuleSchema.shape.name.parse(input);
    const state = await this.control(scope, id);
    const matching = state.observations.filter(
      (o) =>
        moduleScanSucceeded(o) &&
        o.names.includes(name) &&
        (!loadScope ||
          moduleKey({ name, scope: o.scope }) === moduleKey({ name, scope: loadScope })),
    );
    const observation = matching.length === 1 ? matching[0] : undefined;
    if (!observation || state.capability !== "available")
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        "Select a module from a successful scan on a connected Agent",
        409,
      );
    // Reuse the authenticated scan environment, loading the same compiler/MPI scope.
    const setup = moduleSetup(observation.scope);
    const output = await this.inspectOutput(
      id,
      [...setup, `module show '${name}' 2>&1 | head -c 65536`].join("\n"),
    );
    const hints = modulePrefixHints(output);
    if (!hints.length) return { name, hints: [] };
    const args = hints.map((h) => `'${h.prefix}'`).join(" ");
    const files = await this.inspectOutput(
      id,
      `python3 -I - ${args} <<'KQ_PROBES'\n${probes}\nKQ_PROBES`,
    );
    const byRoot = z
      .record(z.string(), z.array(z.string().max(200)).max(12))
      .parse(JSON.parse(files));
    return { name, hints: hints.map((h) => ({ ...h, probes: byRoot[h.prefix] ?? [] })) };
  }

  private async inspectOutput(id: string, command: string) {
    if (this.dispatcher.moduleScanCapability(id) !== "available")
      throw new AppError(ErrorCode.VALIDATION_ERROR, "Authenticated Agent required", 409);
    const request = crypto.randomUUID();
    const reply = this.replies.await(request, 24000, id);
    // Login profiles can print a banner before any command output.
    const marker = `KQ_MODULE_OUTPUT_${request}`;
    const framed = `printf '\\n%s\\n' '${marker}'\n${command}`;
    if (!this.dispatcher.pushShellExec(id, request, framed, 20)) {
      this.replies.discard(request);
      throw new AppError(ErrorCode.VALIDATION_ERROR, "Agent offline", 409);
    }
    const result = await reply;
    if (result.exitCode || result.error) {
      const reason = result.stderr.trimEnd().split("\n").at(-1);
      if (reason === "KQ_MODULE_UNAVAILABLE" && !result.error) throw new ModuleCommandUnavailable();
      const message =
        reason === "KQ_MODULE_INIT_FAILED"
          ? "KQ_MODULE_INIT could not initialize the module command. Check the configured script."
          : reason === "KQ_MODULE_SCOPE_FAILED"
            ? "Could not load the prerequisite modules for this scan scope."
            : "Module command failed";
      throw new AppError(ErrorCode.VALIDATION_ERROR, message, 409);
    }
    const boundary = `\n${marker}\n`;
    const start = result.stdout.indexOf(boundary);
    if (start < 0) throw new AppError(ErrorCode.VALIDATION_ERROR, "Incomplete module output", 409);
    return result.stdout.slice(start + boundary.length);
  }

  async tick() {
    const ids = this.dispatcher
      .onlineAgentIds()
      .filter((id) => this.dispatcher.moduleScanCapability(id) === "available");
    if (!ids.length) return;
    const candidates = await this.db
      .select({ id: agents.agentId })
      .from(agents)
      .innerJoin(computeClusterAgents, eq(computeClusterAgents.agentId, agents.agentId))
      .innerJoin(computeClusters, eq(computeClusters.id, computeClusterAgents.clusterId))
      .innerJoin(
        computeCenters,
        and(
          eq(computeCenters.id, computeClusters.centerId),
          eq(computeCenters.orgId, agents.providerOrgId),
        ),
      )
      .leftJoin(scans, eq(agents.agentId, scans.agentId))
      .where(
        and(
          inArray(agents.agentId, ids),
          inArray(agents.schedulerType, hpcSchedulers),
          or(
            isNull(scans.agentId),
            ne(scans.providerOrgId, agents.providerOrgId),
            and(
              lte(scans.nextRunAt, new Date()),
              or(isNull(scans.leaseUntil), lte(scans.leaseUntil, new Date())),
            ),
          ),
        ),
      );
    for (const { id } of candidates) await this.run(id);
  }

  private async run(id: string) {
    const lease = crypto.randomUUID();
    const row = await this.db.transaction(async (tx) => {
      const org = await owner(tx, id);
      const current = await this.record(tx, id, org);
      if (!view(current).pending || view(current).running) return;
      await tx
        .update(scans)
        .set({
          lease,
          leaseUntil: new Date(
            Date.now() + Math.max(5 * 60_000, (current.scopes.length + 2) * 30_000),
          ),
        })
        .where(eq(scans.agentId, id));
      return current;
    });
    if (!row) return;
    const observations: ModuleScanObservation[] = [];
    let total = 0;
    for (const scope of [[], ...row.scopes]) {
      try {
        const names = scannedNames(await this.inspectOutput(id, moduleScanCommand(scope)));
        if (total + names.length > 20000) throw new Error("Too many module entries across scopes");
        total += names.length;
        observations.push({ scope, names, observedAt: new Date().toISOString(), error: null });
      } catch (error) {
        const previous = row.observations.find(
          (o) => JSON.stringify(o.scope) === JSON.stringify(scope),
        );
        observations.push({
          scope,
          names: previous?.names ?? [],
          observedAt: previous?.observedAt ?? null,
          ...(error instanceof ModuleCommandUnavailable
            ? { unavailable: true, error: null }
            : { error: error instanceof Error ? error.message.slice(0, 180) : "Scan failed" }),
        });
      }
    }
    await this.db.transaction(async (tx) => {
      if ((await owner(tx, id)) !== row.providerOrgId) return;
      const [current] = await tx
        .select()
        .from(scans)
        .where(and(eq(scans.agentId, id), eq(scans.lease, lease)));
      if (!current) return;
      const [stored] = await tx
        .select()
        .from(agentModuleInventories)
        .where(eq(agentModuleInventories.agentId, id));
      const inventory = stored?.providerOrgId === row.providerOrgId ? stored : undefined;
      const additions = observations
        .filter(moduleScanSucceeded)
        .flatMap((o) =>
          o.names.map((name) => (o.scope.length ? { name, scope: o.scope } : { name })),
        );
      if (observations.some(moduleScanSucceeded)) {
        try {
          const merged = reconcileModuleInventory(inventory?.modules ?? [], additions);
          if (!inventory || merged.added.length) {
            const values = {
              agentId: id,
              providerOrgId: row.providerOrgId,
              revision: (inventory?.revision ?? 0) + 1,
              modules: merged.modules,
              updatedAt: new Date(),
              updatedBy: row.requestedBy,
            };
            await tx
              .insert(agentModuleInventories)
              .values(values)
              .onConflictDoUpdate({ target: agentModuleInventories.agentId, set: values });
          }
        } catch (error) {
          if (!(error instanceof Error) || error.name !== "ZodError") throw error;
          for (const o of observations.filter(moduleScanSucceeded))
            o.error = "Combined inventory exceeds limit";
        }
      }
      await tx
        .update(scans)
        .set({
          observations,
          lease: null,
          leaseUntil: null,
          requestedBy: null,
          lastAttempt: new Date(),
          nextRunAt:
            this.dispatcher.moduleScanCapability(id) === "offline"
              ? new Date()
              : row.intervalHours
                ? new Date(Date.now() + row.intervalHours * 3600_000)
                : null,
        })
        .where(eq(scans.agentId, id));
    });
  }
}
