import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type NativeProfile, type PgDb, schedulerQueues } from "@kuintessence/db";
import {
  AppError,
  type EnvironmentModule,
  ErrorCode,
  type JobSubmit,
  ModuleInventorySchema,
  moduleKey,
  moduleLoadOrder,
  ResourceRequestSchema,
  siteReleaseDigestSchema,
  siteReleaseSchema,
  spackModulePackages,
} from "@kuintessence/shared";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import pullMaterials from "./native-material-pull.py" with { type: "text" };
import checkProfile from "./native-profile-check.py" with { type: "text" };
import verifyLock from "./native-spack-lock.py" with { type: "text" };

export const sitePath = z
  .string()
  .max(1024)
  .regex(/^\/(?:[\w.+-]+\/)*[\w.+-]+$/)
  .refine((value) => !value.split("/").some((part) => part === "." || part === ".."));
const profileTools = z.strictObject({
  spack: sitePath,
  trees: z.array(sitePath).min(1).max(20),
  probe: z
    .tuple([z.string().regex(/^bin\/[a-zA-Z0-9_.+-]+$/)])
    .rest(z.string().max(128))
    .refine((a) => a.length <= 10),
});
const buildSchema = z.strictObject({
  spec: z
    .string()
    .max(200)
    .regex(/^[a-z0-9][a-z0-9-]*@[a-zA-Z0-9_.-]+$/),
  manifest: siteReleaseDigestSchema,
  lockDigest: siteReleaseDigestSchema,
  releaseRoot: sitePath,
  store: sitePath,
  workRoot: sitePath,
  queueId: z.string().min(1).max(255),
  resources: ResourceRequestSchema,
  modules: ModuleInventorySchema,
  samples: z
    .array(
      z.strictObject({
        spec: z.string().max(200),
        label: z.string().min(1).max(100),
        program: z.string().regex(/^bin\/[a-zA-Z0-9_.+-]+$/),
        args: z.array(z.string().max(128)).max(12),
        expected: z.string().min(1).max(1024),
      }),
    )
    .max(16)
    .optional(),
  profileTools: profileTools.optional(),
  externalRoots: z.array(sitePath).min(1).max(32).optional(),
  siteEnv: sitePath.optional(),
  files: z
    .array(z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/))
    .min(1)
    .max(128),
});
export type NativeBuild = z.infer<typeof buildSchema>;

export const siteBindingSchema = buildSchema
  .pick({
    releaseRoot: true,
    workRoot: true,
    store: true,
    resources: true,
    queueId: true,
    profileTools: true,
    externalRoots: true,
    samples: true,
  })
  .extend({
    siteEnv: sitePath,
  });
export async function nativeBuilds(directory: string | undefined, orgId: string, agentId: string) {
  if (
    !directory ||
    !z.string().uuid().safeParse(orgId).success ||
    !/^[a-zA-Z0-9_-][\w.-]{0,254}$/.test(agentId)
  )
    return [];
  // Only deployment operators can write this private allowlist alongside the public releases.
  let bytes: Buffer;
  try {
    bytes = await readFile(join(directory, "native-builds", orgId, `${agentId}.json`));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
  const raw: unknown = JSON.parse(bytes.toString("utf8"));
  const legacy = z.array(buildSchema).max(100);
  const config = Array.isArray(raw)
    ? { approved: legacy.parse(raw), channels: [] }
    : z
        .strictObject({
          approved: legacy,
          channels: z
            .array(siteBindingSchema.extend({ channel: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/) }))
            .max(20),
        })
        .parse(raw);
  const plans = [...config.approved];
  for (const { channel, ...site } of config.channels) {
    const digest = siteReleaseDigestSchema.parse(
      (await readFile(join(directory, "channels", channel), "utf8")).trim(),
    );
    for (const input of await releasedRecipes(directory, digest)) {
      plans.push(buildSchema.parse({ ...site, ...input, manifest: digest }));
    }
  }
  if (
    new Set(plans.map((p) => JSON.stringify([p.queueId, p.spec, p.manifest]))).size !== plans.length
  )
    throw new Error("Duplicate approved native spec for queue");
  return plans;
}

export async function releasedRecipes(directory: string, digest: string) {
  siteReleaseDigestSchema.parse(digest);
  const release = join(directory, "releases", digest);
  const { manifest } = await buildManifest(directory, { manifest: digest });
  const file = manifest.files.find(
    (f) => f.name === "native-recipes.json" && f.role === "tool" && f.size <= 256000,
  );
  if (!file) throw new Error("Native recipe catalog missing in approved channel");
  const catalog = await readFile(join(release, file.name));
  if (
    catalog.length !== file.size ||
    createHash("sha256").update(catalog).digest("hex") !== file.sha256
  )
    throw new Error("Native recipe catalog digest mismatch");
  return z
    .array(buildSchema.pick({ spec: true, lockDigest: true, modules: true, files: true }))
    .max(100)
    .parse(JSON.parse(catalog.toString("utf8")));
}

export function nativeBuildRevision(plan: NativeBuild) {
  return createHash("sha256").update(JSON.stringify(plan)).digest("hex");
}

export function profileForBuild(
  plan: NativeBuild,
  orgId: string,
  agentId: string,
  upstream: string | null,
): NativeProfile {
  if (upstream && (!plan.profileTools?.trees.includes(upstream) || plan.store === upstream))
    throw new AppError(ErrorCode.VALIDATION_ERROR, "Select a separate approved upstream tree", 409);
  const base = nativeBuildRevision(plan);
  return {
    spec: plan.spec,
    queueId: plan.queueId,
    revision: upstream
      ? createHash("sha256")
          .update(JSON.stringify([base, upstream]))
          .digest("hex")
      : base,
    manifest: plan.manifest,
    lockDigest: plan.lockDigest,
    modules: plan.modules,
    store: plan.store,
    upstream,
    agentId,
    orgId,
  };
}

export async function buildManifest(directory: string, plan: Pick<NativeBuild, "manifest">) {
  const bytes = await readFile(join(directory, "releases", plan.manifest, "manifest.json"));
  if (createHash("sha256").update(bytes).digest("hex") !== plan.manifest)
    throw new Error("Native release digest mismatch");
  return { bytes, manifest: siteReleaseSchema.parse(JSON.parse(bytes.toString("utf8"))) };
}

export function nativePullCommand(plan: NativeBuild) {
  if (!plan.siteEnv) return null;
  return `set -eo pipefail\nsource '${plan.siteEnv}'\npython3 -I - '${plan.releaseRoot}' '${plan.manifest}' ${plan.files.map((f) => `'${f}'`).join(" ")} <<'KQ_PULL'\n${pullMaterials}\nKQ_PULL`;
}

export function nativeBuildJob(
  plan: NativeBuild,
  manifestBytes: Buffer,
  inventory: EnvironmentModule[],
  validation?: { profile: NativeProfile; dag?: string },
): JobSubmit {
  if (createHash("sha256").update(manifestBytes).digest("hex") !== plan.manifest)
    throw new Error("Native release digest mismatch");
  const manifest = siteReleaseSchema.parse(JSON.parse(manifestBytes.toString("utf8")));
  const files = plan.files.map((name) => {
    const file = manifest.files.find((f) => f.name === name && f.role === "tool");
    if (!file) throw new Error("Native build input missing from release");
    return file;
  });
  if (!files.some((f) => f.name === "native-build.py"))
    throw new Error("Native build worker missing from release");
  const byName = new Map(inventory.map((m) => [moduleKey(m), m]));
  for (const row of plan.modules) {
    const found = byName.get(moduleKey(row));
    if (
      !found ||
      row.external?.spec !== found.external?.spec ||
      row.external?.prefix !== found.external?.prefix
    )
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        "Module configuration differs from the approved build",
        409,
      );
  }
  const profile = validation?.profile;
  const tree = profile?.upstream;
  if (
    tree &&
    (!validation?.dag ||
      !/^[a-z2-7]{32}$/.test(validation.dag) ||
      !plan.profileTools?.trees.includes(tree))
  )
    throw new Error("Missing verified base DAG or upstream");
  const script = [
    "set -eo pipefail",
    "umask 077",
    'test -n "$SLURM_JOB_ID"',
    ...(plan.modules.length
      ? [
          'if ! type module >/dev/null 2>&1 && test -n "$KQ_MODULE_INIT"; then source "$KQ_MODULE_INIT"; fi',
          `module load ${moduleLoadOrder(plan.modules).join(" ")}`,
        ]
      : []),
    "mkdir profile",
    'printf "%s\\n" "$KQ_NATIVE_PACKAGES_JSON" > profile/packages.yaml',
    'printf "%s\\n" "$KQ_NATIVE_UPSTREAMS_JSON" > profile/upstreams.yaml',
    'export KQ_NATIVE_PACKAGES="$PWD/profile/packages.yaml"',
    ...(tree
      ? [
          'mkdir -p "$PWD/profile/store"',
          `printf '{"config":{"install_tree":{"root":"%s"}}}\\n' "$PWD/profile/store" > profile/config.yaml`,
          'export SPACK_USER_CACHE_PATH="$PWD/cache" SPACK_DISABLE_LOCAL_CONFIG=1',
        ]
      : [
          "mkdir release",
          ...files.map(
            (f) => `cp -- ${plan.releaseRoot}/${plan.manifest}/${f.name} release/${f.name}`,
          ),
          ...files.map((f) => `echo "${f.sha256}  release/${f.name}" | sha256sum -c --status`),
          "python3 release/native-build.py",
          `python3 -I - <<'KQ_VERIFY_LOCK'\n${verifyLock}\nKQ_VERIFY_LOCK`,
        ]),
    ...(profile ? [`python3 -I - <<'KQ_CHECK_PROFILE'\n${checkProfile}\nKQ_CHECK_PROFILE`] : []),
  ].join("\n");
  return {
    name: `native-spack-${plan.spec.replace("@", "-")}`,
    command: `/bin/bash -lc '${script.replaceAll("'", "'\\''")}'`,
    resources: plan.resources,
    workingDir: join(plan.workRoot, randomUUID()),
    schedulingStrategy: { queueId: plan.queueId },
    tags: ["native-spack", plan.manifest],
    envVars: {
      KQ_NATIVE_STORE: plan.store,
      KQ_NATIVE_UPSTREAMS_JSON: JSON.stringify({
        upstreams: tree ? { site: { install_tree: tree } } : {},
      }),
      ...(profile
        ? { KQ_NATIVE_TREE: tree ?? plan.store, KQ_NATIVE_REVISION: profile.revision }
        : {}),
      ...(tree && plan.profileTools && validation?.dag
        ? {
            KQ_NATIVE_UPSTREAM: tree,
            KQ_NATIVE_SPACK: plan.profileTools.spack,
            KQ_NATIVE_PROBE: JSON.stringify(plan.profileTools.probe),
            KQ_NATIVE_DAG: validation.dag,
          }
        : {}),
      KQ_NATIVE_SPEC: plan.spec,
      KQ_NATIVE_LOCK: plan.lockDigest,
      KQ_NATIVE_PACKAGES_JSON: JSON.stringify(spackModulePackages(plan.modules)),
    },
    expectedOutputs: [
      ...(tree ? [] : [{ descriptor: "result", path: "result.json", isBatch: false }]),
      ...(profile ? [{ descriptor: "profile", path: "profile-result.json", isBatch: false }] : []),
    ],
    fileOutputDescriptors: tree ? ["profile"] : ["result"],
  };
}

export async function prepareNativeBuild(
  db: PgDb,
  directory: string,
  plan: NativeBuild,
  orgId: string,
  agentId: string,
  inventory: EnvironmentModule[],
  validation?: { profile: NativeProfile; dag?: string },
) {
  const [queue] = await db
    .select({ id: schedulerQueues.queueId })
    .from(schedulerQueues)
    .where(
      and(
        eq(schedulerQueues.queueId, plan.queueId),
        eq(schedulerQueues.providerOrgId, orgId),
        eq(schedulerQueues.agentId, agentId),
        eq(schedulerQueues.schedulerType, "slurm"),
        eq(schedulerQueues.enabled, true),
      ),
    );
  if (!queue)
    throw new AppError(ErrorCode.VALIDATION_ERROR, "Approved Slurm queue is unavailable", 409);
  return nativeBuildJob(
    plan,
    await readFile(join(directory, "releases", plan.manifest, "manifest.json")),
    inventory,
    validation,
  );
}
