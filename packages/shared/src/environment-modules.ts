import { z } from "zod";

const segment = /^[a-zA-Z0-9_.+@-]+$/;
const moduleName = z
  .string()
  .min(1)
  .max(500)
  .refine(
    (name) =>
      !name.startsWith("-") &&
      name.split("/").every((part) => segment.test(part) && part !== "." && part !== ".."),
    "Invalid module name",
  );
const external = z
  .object({
    spec: z
      .string()
      .min(1)
      .max(500)
      .regex(
        /^[a-z0-9][a-z0-9-]*@=?[a-zA-Z0-9_][a-zA-Z0-9_.-]*(?:[%~+ ][a-zA-Z0-9_+@%.=~ ,:-]+)?$/,
      ),
    prefix: z
      .string()
      .max(1024)
      .regex(/^\/(?:[A-Za-z0-9._+-]+\/)*[A-Za-z0-9._+-]+$/)
      .refine((p) => !p.split("/").some((s) => s === "." || s === "..")),
  })
  .strict();

export const EnvironmentModuleSchema = z
  .object({
    name: moduleName,
    scope: z.array(moduleName).min(1).max(4).optional(),
    external: external.optional(),
  })
  .strict();
export type EnvironmentModule = z.infer<typeof EnvironmentModuleSchema>;
export function moduleKey(row: Pick<EnvironmentModule, "name" | "scope">) {
  return [...(row.scope ?? []), row.name].join(" > ");
}
export function moduleLoadOrder(rows: EnvironmentModule[]) {
  return [...new Set(rows.flatMap((row) => [...(row.scope ?? []), row.name]))];
}
export const ModuleInventorySchema = z
  .array(EnvironmentModuleSchema)
  .max(20000)
  .superRefine((rows, ctx) => {
    if (new Set(rows.map(moduleKey)).size !== rows.length)
      ctx.addIssue({ code: "custom", message: "Duplicate module names" });
  });

export const ModuleInventorySnapshotSchema = z.strictObject({
  revision: z.number().int().nonnegative(),
  modules: ModuleInventorySchema,
});
export type ModuleInventory = z.infer<typeof ModuleInventorySnapshotSchema>;

/** Terse Tcl Modules/Lmod listings or tab-separated module, exact spec and prefix. */
export function parseModuleList(text: string): EnvironmentModule[] {
  if (text.length > 2_000_000) throw new Error("Module inventory exceeds 2 MB");
  const rows = new Map<string, EnvironmentModule>();
  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    if (raw.length > 4096) throw new Error(`Module entry too long at line ${i + 1}`);
    const line = raw.trim();
    if (!line.trim() || /^\/.*:$/.test(line) || /^-+\s+\/.*\s+-+$/.test(line)) continue;
    const fields = raw.split("\t").map((field) => field.trim());
    const key = (fields[0] ?? "").replace(/\s*(?:\((?:default|[A-Z:, ]+)\)|<L>)$/i, "");
    const chain = key.split(" > ");
    const name = chain.pop() ?? "";
    const binding = chain.length ? { name, scope: chain } : { name };
    if (
      fields.length === 1 &&
      name.endsWith("/") &&
      moduleName.safeParse(name.slice(0, -1)).success
    )
      continue;
    const result = EnvironmentModuleSchema.safeParse(
      fields.length === 1
        ? binding
        : fields.length === 3
          ? { ...binding, external: { spec: fields[1], prefix: fields[2] } }
          : null,
    );
    if (!result.success) throw new Error(`Invalid module entry at line ${i + 1}`);
    const old = rows.get(key);
    if (
      old?.external &&
      result.data.external &&
      (old.external.spec !== result.data.external.spec ||
        old.external.prefix !== result.data.external.prefix)
    )
      throw new Error(`Conflicting module entry at line ${i + 1}`);
    if (!old?.external) rows.set(key, result.data);
  }
  return ModuleInventorySchema.parse([...rows.values()]);
}

/** A name-only listing preserves the administrator's existing Spack binding. */
export function reconcileModuleInventory(
  current: EnvironmentModule[],
  incoming: EnvironmentModule[],
  prune = false,
) {
  if (prune && !incoming.length) throw new Error("Cannot prune with an empty module listing");
  const rows = new Map(current.map((row) => [moduleKey(row), row]));
  const seen = new Set(incoming.map(moduleKey));
  const missing = current.map(moduleKey).filter((key) => !seen.has(key));
  const added: string[] = [];
  const updated: string[] = [];
  for (const row of incoming) {
    const key = moduleKey(row);
    const previous = rows.get(key);
    if (!previous) added.push(key);
    else if (
      row.external &&
      (row.external.spec !== previous.external?.spec ||
        row.external.prefix !== previous.external?.prefix)
    )
      updated.push(key);
    if (!previous || row.external) rows.set(key, row);
  }
  if (prune) for (const name of missing) rows.delete(name);
  return { modules: ModuleInventorySchema.parse([...rows.values()]), added, updated, missing };
}

export function spackModulePackages(modules: EnvironmentModule[]) {
  const packages: Record<
    string,
    { buildable: false; externals: Array<{ spec: string; prefix: string; modules: string[] }> }
  > = Object.create(null);
  for (const { name, external, scope } of modules) {
    if (!external) continue;
    const pkg = external.spec.slice(0, external.spec.indexOf("@"));
    packages[pkg] ??= { buildable: false, externals: [] };
    packages[pkg].externals.push({
      spec: external.spec,
      prefix: external.prefix,
      modules: [...(scope ?? []), name],
    });
  }
  return { packages };
}

export function allowedExternalPrefix(prefix: string | undefined, root: string) {
  return prefix === root || !!prefix?.startsWith(`${root}/`);
}

export const ModuleScanSettingsSchema = z.strictObject({
  intervalHours: z.number().int().min(0).max(720),
  // Each scope loads a compiler and optionally MPI before listing its MODULEPATH.
  scopes: z
    .array(z.array(moduleName).min(1).max(4))
    .max(32)
    .refine(
      (rows) => new Set(rows.map((row) => JSON.stringify(row))).size === rows.length,
      "Duplicate scan scope",
    ),
});
export type ModuleScanSettings = z.infer<typeof ModuleScanSettingsSchema>;
export interface ModuleScanObservation {
  scope: string[];
  names: string[];
  observedAt: string | null;
  error: string | null;
  unavailable?: boolean;
}

export function moduleScanSucceeded(observation: ModuleScanObservation) {
  return !observation.error && !observation.unavailable;
}

export interface ModuleScanView extends ModuleScanSettings {
  capability?: "available" | "upgrade" | "offline";
  revision: number;
  pending: boolean;
  running: boolean;
  lastAttempt: string | null;
  observations: ModuleScanObservation[];
}
