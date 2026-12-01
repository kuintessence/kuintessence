import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type PgDb, schedulerQueues } from "@kuintessence/db";
import {
  AppError,
  type EnvironmentModule,
  ErrorCode,
  type JobSubmit,
  ModuleInventorySchema,
  ResourceRequestSchema,
  siteReleaseDigestSchema,
  siteReleaseSchema,
  spackModulePackages,
} from "@kuintessence/shared";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import verifyLock from "./native-spack-lock.py" with { type: "text" };

const sitePath = z
  .string()
  .max(1024)
  .regex(/^\/(?:[\w.+-]+\/)*[\w.+-]+$/)
  .refine((value) => !value.split("/").some((part) => part === "." || part === ".."));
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
  files: z
    .array(z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/))
    .min(1)
    .max(128),
});
export type NativeBuild = z.infer<typeof buildSchema>;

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
  const plans = z
    .array(buildSchema)
    .max(100)
    .parse(JSON.parse(bytes.toString("utf8")));
  if (new Set(plans.map((p) => JSON.stringify([p.queueId, p.spec]))).size !== plans.length)
    throw new Error("Duplicate approved native spec for queue");
  return plans;
}

export function nativeBuildRevision(plan: NativeBuild) {
  return createHash("sha256").update(JSON.stringify(plan)).digest("hex");
}

export function nativeBuildJob(
  plan: NativeBuild,
  manifestBytes: Buffer,
  inventory: EnvironmentModule[],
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
  const byName = new Map(inventory.map((m) => [m.name, m]));
  for (const row of plan.modules) {
    const found = byName.get(row.name);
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
  const script = [
    "set -eo pipefail",
    "umask 077",
    'test -n "$SLURM_JOB_ID"',
    "mkdir release",
    ...files.map((f) => `cp -- ${plan.releaseRoot}/${plan.manifest}/${f.name} release/${f.name}`),
    ...files.map((f) => `echo "${f.sha256}  release/${f.name}" | sha256sum -c --status`),
    ...(plan.modules.length ? [`module load ${plan.modules.map((m) => m.name).join(" ")}`] : []),
    'printf "%s\\n" "$KQ_NATIVE_PACKAGES_JSON" > packages.yaml',
    'export KQ_NATIVE_PACKAGES="$PWD/packages.yaml"',
    "python3 release/native-build.py",

    `python3 -I - <<'KQ_VERIFY_LOCK'\n${verifyLock}\nKQ_VERIFY_LOCK`,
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
      KQ_NATIVE_SPEC: plan.spec,
      KQ_NATIVE_LOCK: plan.lockDigest,
      KQ_NATIVE_PACKAGES_JSON: JSON.stringify(spackModulePackages(plan.modules)),
    },
    expectedOutputs: [{ descriptor: "result", path: "result.json", isBatch: false }],
    fileOutputDescriptors: ["result"],
  };
}

export async function prepareNativeBuild(
  db: PgDb,
  directory: string,
  plan: NativeBuild,
  orgId: string,
  agentId: string,
  inventory: EnvironmentModule[],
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
  );
}
