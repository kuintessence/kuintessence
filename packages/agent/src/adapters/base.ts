import { posix } from "node:path";
import {
  EnvironmentNameSchema,
  type JobSchedulerLimits,
  JobSchedulerLimitsSchema,
  type QueueFailureCode,
  type QueueTargetMode,
  type QueueValidationMode,
  type SandboxComputeResources,
  SandboxComputeResourcesSchema,
  type SandboxExecutionMode,
  type SandboxSelfAccount,
  type SandboxTrustedExecutionProfile,
  type SchedulerAccounting,
  type SchedulerQueueInventory,
  schedulerLimitRejection,
} from "@kuintessence/shared";
import {
  buildHpcCgroupCommand,
  type SandboxCgroupCheck,
  SandboxCgroupCheckSchema,
} from "../sandbox/cgroup-command";

import { shellQuote } from "../shell-quote";

export { shellQuote } from "../shell-quote";

export interface JobSpec {
  jobId: string;
  name: string;
  command: string;
  cpus: number;
  memoryMb: number;
  gpus: number;
  wallTimeSec: number;
  schedulerLimits?: JobSchedulerLimits;
  workingDir: string;
  envVars: Record<string, string>;
  queueName?: string;
  queueTargetMode?: QueueTargetMode;
  queueValidationMode?: QueueValidationMode;
  schedulerName?: string;
  forEachGroup?: string;
  federationDispatchEpoch?: number;
  qos?: string;
  stdinText?: string;
  restrictedNoEgress?: boolean;
  dataDeliveryCleanup?: Array<{
    bindingId: string;
    targetPath: string;
    method: "object-download" | "stage-copy" | "readonly-mount";
  }>;
  licensedMaterialCleanup?: Array<{
    selectorId: string;
    targetPath: string;
    sourcePath: string;
  }>;
  sandbox?: SandboxJobSpec;
}

export function validateSchedulerLimits(spec: JobSpec, scheduler: string) {
  if (!spec.schedulerLimits) return;
  JobSchedulerLimitsSchema.parse(spec.schedulerLimits);
  if (spec.sandbox && (spec.schedulerLimits.nodeCount ?? 1) > 1)
    throw new Error("Sandbox execution requires a single attested node");
  const reason = schedulerLimitRejection(scheduler, spec);
  if (reason) throw new Error(reason);
}

export interface SandboxJobMount {
  descriptor: string;
  ioType: "Text" | "JSON" | "File" | "FileBatch";
  mode: "ReadOnly" | "WriteOnly";
  hostPath: string;
  relativePath: string;
  containerPath: string;
  expectedSha256?: string;
  inlineContentBase64?: string;
  batchEntries?: Array<{ relativePath: string; sha256: string; sizeBytes: number }>;
  sizeLimitBytes: number;
  required: boolean;
}

export type SandboxJobIdentity =
  | {
      mode: "SharedService" | "MappedAccount";
      backend: "Unix";
      accountId: string;
      username: string;
      uid: number;
      gid: number;
      schedulerAccount?: string;
      allowedQueues: string[];
    }
  | {
      mode: "SharedService" | "MappedAccount";
      backend: "Kubernetes";
      accountId: string;
      namespace: string;
      serviceAccount: string;
      quotaPolicy?: string;
    };

export interface SandboxJobSpec {
  language: "python" | "nodejs" | "bash";
  entrypoint: string;
  scriptContent: string;
  scriptHostPath: string;
  contextHostPath: string;
  runtimeKind: "OCI" | "SIF";
  runtimePath: string;
  executionMode: SandboxExecutionMode;
  runtimeAttestationId?: string;
  selfAccount?: SandboxSelfAccount;
  /** Bound from locally attested runtime facts. */
  apptainerPath?: string;
  /** Bound only from a locally attested immutable seccomp profile. */
  seccompProfilePath?: string;
  /** Local attestation facts; optional only to recover existing running jobs. */
  cgroupCheck?: SandboxCgroupCheck;
  attestedQueue?: string;
  /** Scheduler nodes that have passed the runtime attestation probe. */
  attestedNodes?: string[];
  /** Signed immutable identity; never completed or replaced by the Agent. */
  executionProfile?: SandboxTrustedExecutionProfile;
  identity: SandboxJobIdentity;
  mounts: SandboxJobMount[];
  licensedInputs?: Array<{ hostPath: string; containerPath: string; sha256: string }>;
  /** Legacy running jobs may be monitored, but cannot be submitted without signed resources. */
  resources?: SandboxComputeResources;
  limits: { pids: number; outputBytes: number; logBytes: number };
  kubernetesArtifactPvc?: string;
  kubernetesArtifactPvcUid?: string;
}

export interface SandboxPvcPreparation {
  jobId: string;
  preparationId: string;
  binding: {
    namespace: string;
    serviceAccount: string;
    claim: string;
    claimUid: string;
    image: string;
  };
}

export interface JobResult {
  schedulerJobId: string;
  schedulerUid?: string;
}

export interface QueueTargetValidation {
  targetMode: QueueTargetMode;
  queueName?: string;
}

export type QueueTargetValidationResult =
  | { accepted: true; resolvedQueueName: string }
  | { accepted: false; failureCode: QueueFailureCode };

export class QueueValidationError extends Error {
  constructor(readonly failureCode: QueueFailureCode) {
    super("Scheduler queue validation failed");
    this.name = "QueueValidationError";
  }
}

export class SchedulerSubmissionError extends Error {
  readonly failureCode = "SCHEDULER_SUBMIT_FAILED" as const;

  constructor(message = "Scheduler submission failed") {
    super(message);
    this.name = "SchedulerSubmissionError";
  }
}

/** The scheduler may have accepted the job; reconcile its stable tag before retrying. */
export class SchedulerSubmissionUnknownError extends Error {
  constructor(message = "Scheduler submission outcome is unknown") {
    super(message);
    this.name = "SchedulerSubmissionUnknownError";
  }
}

export function isSchedulerQueueName(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value);
}

export function isTerminalSchedulerStatus(status: JobStatusResult["status"]) {
  return status === "completed" || status === "failed" || status === "cancelled";
}

export interface JobStatusResult {
  accounting?: SchedulerAccounting;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  exitCode?: number;
  message?: string;
  /** Allocated node / node-list when the scheduler reports it (e.g. Slurm
   *  `nodes`). Optional — adapters that can't surface it leave it undefined. */
  node?: string;
  /** ISO start time when the scheduler reports it (e.g. Slurm `start_time`).
   *  Optional — undefined for not-yet-started jobs or adapters that omit it. */
  startedAt?: string;
  submittedAt?: string;
  completedAt?: string;
  /** Scheduler-reported reason a job is pending/blocked (e.g. Slurm
   *  `state_reason` = "Resources"/"Priority"). Undefined when not meaningful. */
  reason?: string;
}

export const COMPUTE_HEALTH_CLI_TIMEOUT_MS = 10_000;

export type ComputeHealthState = "unknown" | "ready" | "unavailable";

export const COMPUTE_HEALTH_REASONS = [
  "scheduler_unavailable",
  "scheduler_command_failed",
  "no_operational_nodes",
  "invalid_scheduler_state",
  "unsupported_scheduler",
  "probe_timeout",
  "unknown",
] as const;

export type ComputeHealthReason = (typeof COMPUTE_HEALTH_REASONS)[number];

/** A scheduler-controller observation, separate from Server-Agent transport health. */
export interface ComputeHealthObservation {
  state: ComputeHealthState;
  observedAtUnixMs: number;
  nodeCount: number;
  operationalNodeCount: number;
  reason?: ComputeHealthReason;
}

export function unknownComputeHealth(reason: ComputeHealthReason): ComputeHealthObservation {
  return {
    state: "unknown",
    observedAtUnixMs: Date.now(),
    nodeCount: 0,
    operationalNodeCount: 0,
    reason,
  };
}

export function observedComputeHealth(
  nodeCount: number,
  operationalNodeCount: number,
): ComputeHealthObservation {
  return operationalNodeCount > 0
    ? {
        state: "ready",
        observedAtUnixMs: Date.now(),
        nodeCount,
        operationalNodeCount,
      }
    : {
        state: "unavailable",
        observedAtUnixMs: Date.now(),
        nodeCount,
        operationalNodeCount: 0,
        reason: "no_operational_nodes",
      };
}

/** Only classify an explicit scheduler deletion after PBS reports a terminal state.
 * Exit 143 alone can also mean a timeout or a process receiving SIGTERM. */
export function pbsTerminalResult(exitCode: number | undefined, comment?: string): JobStatusResult {
  if (
    comment &&
    /^job (?:was )?(?:deleted|cancelled|canceled) (?:at (?:the )?request of|by)\s+\S/i.test(
      comment.trim(),
    )
  ) {
    return { status: "cancelled", exitCode };
  }
  if (exitCode === 0) return { status: "completed", exitCode };
  if (exitCode === undefined || !Number.isInteger(exitCode)) {
    throw new Error("PBS terminal record has no valid exit status");
  }
  return { status: "failed", exitCode, message: `Exit ${exitCode}` };
}

/** Extract distinct host names from a PBS/Torque `exec_host` string like
 *  "node01/0*4+node02/0*4" or "node01/0+node01/1+node02/0" → "node01,node02".
 *  Undefined when absent/empty. Shared by the PBS Pro and Torque adapters. */
export function parseExecHost(execHost: string | undefined): string | undefined {
  if (!execHost?.trim()) return undefined;
  const hosts = execHost
    .split("+")
    .map((chunk) => chunk.split("/")[0]?.trim())
    .filter((h): h is string => !!h);
  const distinct = [...new Set(hosts)];
  return distinct.length > 0 ? distinct.join(",") : undefined;
}

/** HH:MM:SS wall-time formatting shared by the Slurm/PBS/Torque adapters. */
export function formatWallTime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/** Append the shared submit-script tail (env exports + the command) and
 *  return the joined script. Single-quote values are shell-escaped. */
export function appendEnvAndCommand(
  lines: string[],
  spec: JobSpec,
  scheduler: "slurm" | "pbs-pro" | "torque",
): string {
  lines.push("");
  if (!spec.sandbox) {
    // qsub exports only selected variables. Carry the shared init path into the batch shell.
    const siteInit = process.env.KQ_MODULE_INIT;
    if (scheduler !== "slurm" && siteInit && !Object.hasOwn(spec.envVars, "KQ_MODULE_INIT"))
      lines.push(`export KQ_MODULE_INIT=${shellQuote(siteInit)}`);
    for (const [k, v] of Object.entries(spec.envVars)) {
      EnvironmentNameSchema.parse(k);
      const escaped = v.replace(/'/g, `'\\''`);
      lines.push(`export ${k}='${escaped}'`);
    }
  }
  lines.push("");
  lines.push(
    spec.sandbox
      ? buildApptainerSandboxCommand(spec.sandbox, scheduler)
      : commandWithOptionalStdin(spec),
  );
  return lines.join("\n");
}

export function schedulerCommand(spec: JobSpec, command: string[]): string[] {
  const sandbox = spec.sandbox;
  const identity = sandbox?.identity;
  if (!identity || identity.backend !== "Unix") return command;
  if (identity.uid <= 0 || identity.gid <= 0) {
    throw new Error("Sandbox execution account cannot use uid/gid 0");
  }
  if (spec.queueName && !identity.allowedQueues.includes(spec.queueName)) {
    throw new Error(`Sandbox execution account is not entitled to queue ${spec.queueName}`);
  }
  if (sandbox.executionMode === "SelfAccount") {
    assertHpcSubmission(sandbox);
    return command;
  }
  assertHpcSubmission(sandbox);
  return [
    "setpriv",
    `--reuid=${identity.uid}`,
    `--regid=${identity.gid}`,
    "--init-groups",
    "--",
    "env",
    "-i",
    "PATH=/usr/local/bin:/usr/bin:/bin:/opt/pbs/bin",
    "HOME=/nonexistent",
    `USER=${identity.username}`,
    `LOGNAME=${identity.username}`,
    "LC_ALL=C",
    ...command,
  ];
}

function isCanonicalAbsolutePath(value: string | undefined): value is string {
  return !!value && /^\/[^\0\r\n ]+$/.test(value) && !value.split("/").includes("..");
}

function assertHpcSubmission(sandbox: SandboxJobSpec): void {
  if (
    !/^[0-9a-f]{64}$/.test(sandbox.runtimeAttestationId ?? "") ||
    !isCanonicalAbsolutePath(sandbox.apptainerPath) ||
    !isCanonicalAbsolutePath(sandbox.seccompProfilePath) ||
    !SandboxCgroupCheckSchema.safeParse(sandbox.cgroupCheck).success ||
    !sandbox.attestedQueue ||
    !isSchedulerQueueName(sandbox.attestedQueue) ||
    !sandbox.attestedNodes?.length ||
    sandbox.attestedNodes.some((node) => !/^[A-Za-z0-9._-]{1,255}$/.test(node))
  )
    throw new Error("HPC Sandbox submission does not match local execution facts");
  if (sandbox.executionMode === "SelfAccount") assertSelfAccountSubmission(sandbox);
}

function assertSelfAccountSubmission(sandbox: SandboxJobSpec): void {
  const identity = sandbox.identity;
  const selfAccount = sandbox.selfAccount;
  if (
    identity.backend !== "Unix" ||
    identity.mode !== "MappedAccount" ||
    !selfAccount ||
    selfAccount.uid <= 0 ||
    selfAccount.gid <= 0 ||
    identity.username !== selfAccount.username ||
    identity.uid !== selfAccount.uid ||
    identity.gid !== selfAccount.gid ||
    sandbox.executionProfile
  ) {
    throw new Error("SelfAccount Sandbox submission does not match local execution facts");
  }
}

export function assertSandboxComputeResources(spec: JobSpec): void {
  if (!spec.sandbox) return;
  const resources = SandboxComputeResourcesSchema.parse(spec.sandbox.resources);
  if (resources.cpus !== spec.cpus || resources.memoryMb !== spec.memoryMb) {
    throw new Error("Sandbox scheduler resources do not match the signed manifest");
  }
}

export function assertSandboxSchedulerMetadata(spec: JobSpec): void {
  assertSandboxComputeResources(spec);
  if (spec.queueName && !isSchedulerQueueName(spec.queueName)) {
    throw new QueueValidationError("QUEUE_NOT_FOUND");
  }
  if (spec.restrictedNoEgress) {
    if (!spec.sandbox) {
      throw new Error("Restricted no-egress jobs require a verified trusted execution profile");
    }
    if (spec.sandbox.runtimeKind !== "SIF") {
      throw new Error("Restricted no-egress jobs require a pinned SIF execution profile");
    }
    if (!spec.sandbox.apptainerPath?.startsWith("/")) {
      throw new Error("Restricted no-egress jobs require a verified absolute Apptainer path");
    }
    const profile = spec.sandbox.executionProfile;
    if (!profile) {
      throw new Error("Restricted no-egress jobs require a signed trusted wrapper profile");
    }
    if (
      spec.sandbox.apptainerPath !== profile.apptainerCanonicalPath ||
      spec.sandbox.runtimePath !== profile.sifCanonicalPath ||
      spec.sandbox.runtimeKind !== "SIF"
    ) {
      throw new Error("Restricted no-egress job execution profile was altered after verification");
    }
    if (
      spec.sandbox.identity.backend !== "Unix" ||
      spec.sandbox.identity.mode !== "MappedAccount"
    ) {
      throw new Error("Restricted no-egress jobs require a mapped Unix execution identity");
    }
    if (spec.sandbox.mounts.some((mount) => mount.mode === "WriteOnly")) {
      throw new Error("Restricted no-egress jobs cannot expose writable output mounts");
    }
  }
  if (!spec.sandbox) return;
  if (spec.sandbox.identity.backend === "Unix") {
    assertHpcSubmission(spec.sandbox);
    if (spec.queueName !== spec.sandbox.attestedQueue) {
      throw new Error("HPC Sandbox queue has not passed local runtime attestation");
    }
  }
  const token = /^[A-Za-z0-9._-]{1,128}$/;
  if (!token.test(spec.schedulerName ?? spec.name)) {
    throw new Error("Sandbox job name is not scheduler-safe");
  }
  for (const [field, value] of [
    ["queue", spec.queueName],
    ["qos", spec.qos],
    [
      "scheduler account",
      spec.sandbox.identity.backend === "Unix" ? spec.sandbox.identity.schedulerAccount : undefined,
    ],
  ] as const) {
    if (value && !token.test(value)) throw new Error(`Sandbox ${field} is not scheduler-safe`);
  }
}

export function sandboxInterpreter(language: SandboxJobSpec["language"]): string {
  if (language === "python") return "/usr/bin/python3";
  if (language === "nodejs") return "/usr/bin/node";
  return "/bin/bash";
}

export function buildApptainerSandboxArgv(sandbox: SandboxJobSpec): string[] {
  if (sandbox.runtimeKind !== "SIF") throw new Error("HPC Sandbox requires a SIF runtime");
  assertHpcSubmission(sandbox);
  const hostPaths = [
    sandbox.scriptHostPath,
    sandbox.contextHostPath,
    ...sandbox.mounts.map((mount) => mount.hostPath),
  ];
  if (hostPaths.some((path) => !path.startsWith("/") || /[:,\r\n]/.test(path))) {
    throw new Error("Sandbox bind paths must be absolute managed paths without bind separators");
  }
  const outputs = sandbox.mounts.filter((mount) => mount.mode === "WriteOnly");
  const outputDirectory = posix.join(posix.dirname(sandbox.contextHostPath), "outputs");
  if (
    outputs.some((mount) => {
      const name = posix.basename(mount.containerPath);
      return (
        !/^\/kq\/outputs\/[A-Za-z0-9._-]{1,128}$/.test(mount.containerPath) ||
        name === "." ||
        name === ".." ||
        mount.hostPath !== `${outputDirectory}/${name}`
      );
    })
  ) {
    throw new Error("HPC Sandbox outputs require a prepared job output directory");
  }
  const licensed = sandbox.licensedInputs ?? [];
  const inputs = sandbox.mounts.filter((m) => m.mode === "ReadOnly");
  const targets = new Set(inputs.map((m) => m.containerPath));
  const validInput = /^\/kq\/inputs\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,128}$/;
  if (inputs.some((m) => !validInput.test(m.containerPath)) || targets.size !== inputs.length)
    throw new Error("Invalid Sandbox input bind destination");
  if (
    licensed.length &&
    (!sandbox.executionProfile ||
      sandbox.executionMode !== "RootImpersonation" ||
      sandbox.identity.backend !== "Unix" ||
      sandbox.identity.mode !== "MappedAccount" ||
      outputs.length)
  )
    throw new Error("Licensed inputs require an output-free mapped trusted profile");
  for (const mount of licensed) {
    if (
      !validInput.test(mount.containerPath) ||
      targets.has(mount.containerPath) ||
      !mount.hostPath.startsWith("/") ||
      /[:,\r\n]/.test(mount.hostPath) ||
      mount.hostPath.includes("\0") ||
      !/^[a-f0-9]{64}$/.test(mount.sha256)
    )
      throw new Error("Invalid licensed Sandbox input binding");
    targets.add(mount.containerPath);
  }
  const binds = [
    ...licensed.map((m) => `${m.hostPath}:${m.containerPath}:ro`),
    `${sandbox.scriptHostPath}:/kq/script/${sandbox.entrypoint}:ro`,
    `${sandbox.contextHostPath}:/kq/context.json:ro`,
    ...sandbox.mounts
      .filter((mount) => mount.mode === "ReadOnly")
      .map((mount) => `${mount.hostPath}:${mount.containerPath}:ro`),
    ...(outputs.length > 0 ? [`${outputDirectory}:/kq/outputs:rw`] : []),
  ];
  return [
    sandbox.apptainerPath as string,
    "exec",
    "--containall",
    "--cleanenv",
    "--no-home",
    "--no-eval",
    "--no-mount",
    "hostfs,cwd,home",
    "--net",
    "--network",
    "none",
    "--drop-caps",
    "all",
    "--security",
    sandbox.executionProfile
      ? "no-new-privs"
      : `no-new-privs,seccomp:${sandbox.seccompProfilePath}`,
    "--pwd",
    "/kq",
    ...binds.flatMap((bind) => ["--bind", bind]),
    sandbox.runtimePath,
    sandboxInterpreter(sandbox.language),
    `/kq/script/${sandbox.entrypoint}`,
  ];
}

export function buildApptainerSandboxCommand(
  sandbox: SandboxJobSpec,
  scheduler: "slurm" | "pbs-pro" | "torque",
): string {
  const fileBlocks = Math.max(1, Math.ceil(sandbox.limits.outputBytes / 512));
  const apptainerArgv = buildApptainerSandboxArgv(sandbox);
  const argv = buildTrustedSandboxArgv(sandbox, apptainerArgv).map(shellQuote).join(" ");
  const resourceCheck = `${buildHpcCgroupCommand(sandbox.cgroupCheck, sandbox.resources, scheduler)} >/dev/null || exit 126; `;
  const nodeCheck = `[[ $(/usr/bin/hostname) == ${shellQuote(sandbox.attestedNodes?.[0] as string)} ]] || exit 126; `;
  if (sandbox.licensedInputs?.length)
    return `(ulimit -u ${sandbox.limits.pids}; ulimit -f ${fileBlocks}; ${nodeCheck}${resourceCheck}exec ${argv}) </dev/null >/dev/null 2>&1`;
  return `set -o pipefail; (ulimit -u ${sandbox.limits.pids}; ulimit -f ${fileBlocks}; ${nodeCheck}${resourceCheck}exec ${argv}) 2>&1 | head -c ${sandbox.limits.logBytes}`;
}

export function buildTrustedSandboxArgv(
  sandbox: SandboxJobSpec,
  apptainerArgv: string[],
): string[] {
  const profile = sandbox.executionProfile;
  if (!profile) return apptainerArgv;
  const resources = SandboxComputeResourcesSchema.parse(sandbox.resources);
  if (
    apptainerArgv[0] !== profile.apptainerCanonicalPath ||
    sandbox.runtimePath !== profile.sifCanonicalPath
  ) {
    throw new Error("Sandbox trusted execution profile does not match the rendered argv");
  }
  return [
    profile.trustedWrapperCanonicalPath,
    "--profile-id",
    profile.profileId,
    "--apptainer-path",
    profile.apptainerCanonicalPath,
    "--apptainer-sha256",
    profile.apptainerSha256,
    "--sif-path",
    profile.sifCanonicalPath,
    "--sif-sha256",
    profile.sifSha256,
    "--wrapper-sha256",
    profile.trustedWrapperSha256,
    "--cpus",
    String(resources.cpus),
    "--memory-mb",
    String(resources.memoryMb),
    ...(sandbox.licensedInputs ?? []).flatMap((m) => ["--licensed-input", m.hostPath, m.sha256]),
    "--",
    ...apptainerArgv,
  ];
}

export function commandWithOptionalStdin(spec: JobSpec): string {
  if (spec.stdinText === undefined) {
    return spec.command;
  }
  const stdinPath = `.kq-stdin-${spec.jobId.replace(/[^A-Za-z0-9_-]/g, "_")}`;
  const delimiter = heredocDelimiter(spec.stdinText, spec.jobId);
  return [
    `cat > ${shellQuote(stdinPath)} <<'${delimiter}'`,
    spec.stdinText,
    delimiter,
    `sh -c ${shellQuote(spec.command)} < ${shellQuote(stdinPath)}`,
  ].join("\n");
}

export function heredocDelimiter(
  value: string,
  jobId: string,
  purpose: "STDIN" | "SCRIPT" = "STDIN",
): string {
  const base = `__KQ_${purpose}_${jobId.replace(/[^A-Za-z0-9_]/g, "_")}__`;
  let delimiter = base;
  let i = 0;
  while (value.split("\n").includes(delimiter)) {
    i += 1;
    delimiter = `${base}_${i}`;
  }
  return delimiter;
}

export function isRetainedSchedulerLogJobId(value: string | undefined): value is string {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value ?? "",
  );
}

export class JobLogUnavailableError extends Error {
  constructor() {
    super("Job log file is not available");
    this.name = "JobLogUnavailableError";
  }
}

/** A job as enumerated from the scheduler's own queue (e.g. `squeue`). Used by
 *  the all-in-one TUI's local backend, which has no Server database to list from. */
export interface ListedJob {
  schedulerJobId: string;
  name: string;
  status: JobStatusResult["status"];
  queue?: string;
  submittedAt?: string;
}

/** Scheduler-specific context retained with a pre-submit cleanup intent. */
export interface KuintessenceJobLookup {
  includeCompleted?: boolean;
  submittedAfter?: string;
  jobId: string;
  schedulerUid?: string;
  federationDispatchEpoch?: number;
  /** Include retained completed jobs during submission recovery, starting at this receipt time. */
  submittedAfterUnixMs?: number;
  schedulerName?: string;
  schedulerAccount?: string;
  namespace?: string;
  /** Verified Unix identity used to submit a mapped Sandbox job. */
  executionUser?: { uid: number; username: string };
}

/**
 * A crash-recovery lookup must distinguish a confirmed miss from an
 * unavailable or ambiguous scheduler response. Callers must fail closed on
 * `indeterminate`.
 */
export type KuintessenceJobLookupResult =
  | { status: "found"; schedulerJobId: string; schedulerUid?: string }
  | { status: "not_found" }
  | { status: "indeterminate"; reason: string };

/**
 * Minimal abstraction over Bun.spawn for testability.
 * Production: real Bun.spawn. Tests: mock implementation.
 */
export interface Spawner {
  run(
    command: string[],
    options?: { cwd?: string; timeoutMs?: number; stdin?: string },
  ): Promise<{
    exitCode: number;
    stdout: string;
    stderr: string;
  }>;
}

export const realSpawner: Spawner = {
  async run(cmd, options) {
    const proc = Bun.spawn(cmd, {
      stdin: options?.stdin === undefined ? undefined : new TextEncoder().encode(options.stdin),
      stdout: "pipe",
      stderr: "pipe",
      cwd: options?.cwd,
      timeout: options?.timeoutMs,
    });
    const [exitCode, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    return { exitCode, stdout, stderr };
  },
};

export interface SchedulerAdapter {
  readonly type: string;
  readonly version: string;

  submit(spec: JobSpec): Promise<JobResult>;
  cancel(schedulerJobId: string, lookup?: KuintessenceJobLookup): Promise<void>;
  status(schedulerJobId: string): Promise<JobStatusResult>;
  /** Positive proof that execution stopped; missing/failed queries must not return true. */
  confirmStopped?(schedulerJobId: string, lookup?: KuintessenceJobLookup): Promise<boolean>;

  inspectQueues?(): Promise<SchedulerQueueInventory>;
  validateQueueTarget?(target: QueueTargetValidation): Promise<QueueTargetValidationResult>;

  /**
   * Observe whether the scheduler control plane has any operational compute
   * node. Omitted by legacy/custom adapters; the stream reports unknown.
   */
  inspectComputeHealth?(): Promise<ComputeHealthObservation>;

  /**
   * Enumerate the current user's jobs from the scheduler queue. Optional —
   * not every scheduler exposes cheap enumeration. When absent, the all-in-one
   * TUI reports that local listing is unsupported for that scheduler type.
   */
  listJobs?(): Promise<ListedJob[]>;

  /** Find a submitted job through the scheduler's durable Kuintessence UUID metadata. */
  findByKuintessenceJobId?(lookup: KuintessenceJobLookup): Promise<KuintessenceJobLookupResult>;

  /**
   * Tail stdout, optionally including stderr for user diagnostics. The Server job id recovers a
   * deterministic retained path after the scheduler purges its job record.
   */
  getJobLogs?(
    schedulerJobId: string,
    lines: number,
    jobId?: string,
    includeStderr?: boolean,
  ): Promise<string>;
  prepareResume?(
    spec: JobSpec,
    schedulerJobId: string,
    schedulerUid?: string,
  ): void | Promise<void>;
  releaseJob?(schedulerJobId: string): void | Promise<void>;
  identifySandboxPvc?(
    sandbox: SandboxJobSpec,
    jobId: string,
  ): Promise<SandboxPvcPreparation | undefined>;
  releaseSandboxPvc?(preparation: SandboxPvcPreparation): Promise<void>;
  stageSandboxInputs?(sandbox: SandboxJobSpec, jobId: string): Promise<void>;
  stageSandboxOutputs?(sandbox: SandboxJobSpec, schedulerJobId: string): Promise<void>;
}

/** A cancellation response is not proof that processes have stopped. */
export async function cancelAndConfirmStopped(
  adapter: SchedulerAdapter,
  schedulerJobId: string,
  lookup?: KuintessenceJobLookup,
): Promise<void> {
  const failures: unknown[] = [];
  try {
    await adapter.cancel(schedulerJobId, lookup);
  } catch (error) {
    failures.push(error);
  }
  try {
    if (await adapter.confirmStopped?.(schedulerJobId, lookup)) return;
  } catch (error) {
    failures.push(error);
  }
  throw new AggregateError(failures, "Scheduler stop is not confirmed; retaining job inputs");
}
