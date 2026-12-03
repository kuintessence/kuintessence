import { join } from "node:path";
import type { NativeProfile } from "@kuintessence/db";
import {
  AppError,
  allowedExternalPrefix,
  type EnvironmentModule,
  ErrorCode,
  type JobSubmit,
  moduleKey,
} from "@kuintessence/shared";
import { z } from "zod";
import { type NativeBuild, profileForBuild } from "./native-spack-builds";
import worker from "./native-trial.py" with { type: "text" };

export function trialPlan(p: NativeProfile, plans: NativeBuild[]) {
  return plans.find(
    (plan) =>
      plan.queueId === p.queueId &&
      plan.manifest === p.manifest &&
      (p.kind === "externals"
        ? p.modules.every(
            (m) =>
              m.external &&
              plan.externalRoots?.some((root) => allowedExternalPrefix(m.external?.prefix, root)),
          )
        : (!p.upstream || plan.profileTools?.trees.includes(p.upstream)) &&
          profileForBuild(plan, p.orgId, p.agentId, p.upstream).revision === p.revision),
  );
}
export function currentNativePlan(
  profile: NativeProfile,
  plans: NativeBuild[],
  modules: EnvironmentModule[],
) {
  const plan = trialPlan(profile, plans);
  if (!plan)
    throw new AppError(
      ErrorCode.VALIDATION_ERROR,
      "Site plan or approved paths changed; reverify this environment",
      409,
    );
  const current = new Map(modules.map((m) => [moduleKey(m), m]));
  for (const m of profile.modules) {
    const row = current.get(moduleKey(m));
    if (
      !row ||
      row.external?.spec !== m.external?.spec ||
      row.external?.prefix !== m.external?.prefix
    )
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Module mapping changed: ${moduleKey(m)}. Reverify this environment`,
        409,
      );
  }
  return plan;
}
export function trialSamples(p: NativeProfile, plan: NativeBuild) {
  return [
    { kind: "activation", label: "activation", expected: "loaded" },
    ...(p.kind === "externals" && p.spec.startsWith("openblas@")
      ? [{ kind: "openblas", label: "OpenBLAS DGEMM", expected: "[19.0,22.0,43.0,50.0]" }]
      : []),
    ...(plan.samples ?? [])
      .filter((s) => s.spec === p.spec)
      .map((s) => ({ ...s, kind: "program" })),
  ];
}
export function trialJob(
  jobId: string,
  p: NativeProfile,
  plan: NativeBuild,
  prefix: string,
  label: string,
): JobSubmit {
  const [sample, ...duplicates] = trialSamples(p, plan).filter((s) => s.label === label);
  if (!sample || duplicates.length)
    throw new AppError(ErrorCode.VALIDATION_ERROR, "Select an approved sample", 409);
  return {
    name: `trial-${p.spec}`,
    nativeProfileJobId: jobId,
    workingDir: join(plan.workRoot, crypto.randomUUID()),
    resources: plan.resources,
    schedulingStrategy: { queueId: p.queueId },
    command: `python3 -I - <<'KQ_SAMPLE'\n${worker}\nKQ_SAMPLE`,
    envVars: {
      KQ_TRIAL_PREFIX: prefix,
      KQ_TRIAL_SAMPLE: JSON.stringify(sample),
      OPENBLAS_NUM_THREADS: "1",
    },
    expectedOutputs: [{ descriptor: "sample", path: "sample-result.json", isBatch: false }],
  };
}

const sampleReceipt = z.object({
  jobId: z.string(),
  sample: z.string().min(1).max(100),
  expected: z.string().max(1024),
  actual: z.string().max(2048),
  passed: z.boolean(),
});
export function readTrialReceipt(raw: string | null, jobId: string | null) {
  if (!raw || !jobId || raw.length > 16384) return null;
  try {
    const r = sampleReceipt.safeParse(JSON.parse(raw));
    return r.success &&
      r.data.jobId === jobId &&
      (!r.data.passed || r.data.expected === r.data.actual)
      ? r.data
      : null;
  } catch {
    return null;
  }
}
