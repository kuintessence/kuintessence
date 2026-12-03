import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import type { NativeProfile } from "@kuintessence/db";
import {
  AppError,
  allowedExternalPrefix,
  type EnvironmentModule,
  EnvironmentModuleSchema,
  ErrorCode,
  type JobSubmit,
  moduleKey,
  moduleLoadOrder,
  spackModulePackages,
} from "@kuintessence/shared";
import { z } from "zod";
import verify from "./native-external-check.py" with { type: "text" };
import { type NativeBuild, nativeBuildRevision } from "./native-spack-builds";

export const ExternalChecks = z
  .array(
    z.strictObject({
      name: EnvironmentModuleSchema.shape.name,
      scope: EnvironmentModuleSchema.shape.scope,
      probe: z
        .string()
        .max(200)
        .regex(/^(?:bin\/[a-zA-Z0-9_+-][\w.+-]*|lib(?:64)?\/lib[\w.+-]+\.so(?:\.[\w.-]+)?)$/),
    }),
  )
  .min(1)
  .max(100)
  .refine((rows) => new Set(rows.map((r) => r.name)).size === rows.length);
export function externalVerification(
  plan: NativeBuild,
  orgId: string,
  agentId: string,
  inventory: EnvironmentModule[],
  checks: z.infer<typeof ExternalChecks>,
) {
  const roots = plan.externalRoots ?? [];
  const modules = checks.map((check) => {
    const row = inventory.find((m) => moduleKey(m) === moduleKey(check));
    if (!row?.external || !roots.some((root) => allowedExternalPrefix(row.external?.prefix, root)))
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        "External mapping outside site-approved roots",
        409,
      );
    return { ...row, external: row.external };
  });
  const first = modules[0];
  if (!first) throw new Error("Empty external selection");
  const revision = createHash("sha256")
    .update(JSON.stringify([nativeBuildRevision(plan), modules, checks]))
    .digest("hex");
  const profile: NativeProfile = {
    kind: "externals",
    orgId,
    agentId,
    queueId: plan.queueId,
    spec: first.external.spec,
    revision,
    manifest: plan.manifest,
    lockDigest: null,
    store: first.external.prefix,
    upstream: null,
    modules,
  };
  const script = [
    "set -eo pipefail",
    "umask 077",
    'test -n "$SLURM_JOB_ID"',
    'if ! type module >/dev/null 2>&1 && test -n "$KQ_MODULE_INIT"; then source "$KQ_MODULE_INIT"; fi',
    `module load ${moduleLoadOrder(modules).join(" ")}`,
    `python3 -I - <<'KQ_EXTERNAL_CHECK'\n${verify}\nKQ_EXTERNAL_CHECK`,
  ].join("\n");
  const job: JobSubmit = {
    name: "verify-spack-externals",
    command: `/bin/bash -lc '${script.replaceAll("'", "'\\''")}'`,
    workingDir: join(plan.workRoot, randomUUID()),
    resources: plan.resources,
    schedulingStrategy: { queueId: plan.queueId },
    envVars: {
      KQ_NATIVE_REVISION: revision,
      KQ_EXTERNAL_PREFIX: first.external.prefix,
      KQ_PACKAGES_JSON: JSON.stringify(spackModulePackages(modules)),
      KQ_UPSTREAMS_JSON: '{"upstreams":{}}',
      KQ_EXTERNAL_CHECKS: JSON.stringify(
        modules.map((m, i) => ({
          ...m.external,
          name: m.name,
          scope: m.scope,
          probe: checks[i]?.probe,
          roots: roots.filter((r) => allowedExternalPrefix(m.external.prefix, r)),
        })),
      ),
    },
    expectedOutputs: [{ descriptor: "profile", path: "profile-result.json", isBatch: false }],
  };
  return { profile, job };
}
