import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
  createLogger,
  type SchedulerQueueFact,
  type SchedulerQueueInventory,
} from "@kuintessence/shared";
import { accountingDuration, accountingInteger, schedulerAccounting } from "./accounting";
import {
  appendEnvAndCommand,
  assertSandboxSchedulerMetadata,
  COMPUTE_HEALTH_CLI_TIMEOUT_MS,
  type ComputeHealthObservation,
  formatWallTime as formatWallTimeShared,
  heredocDelimiter,
  isRetainedSchedulerLogJobId,
  isTerminalSchedulerStatus,
  JobLogUnavailableError,
  type JobResult,
  type JobSpec,
  type JobStatusResult,
  type KuintessenceJobLookup,
  type KuintessenceJobLookupResult,
  type ListedJob,
  observedComputeHealth,
  type QueueTargetValidation,
  type QueueTargetValidationResult,
  realSpawner,
  type SchedulerAdapter,
  SchedulerSubmissionError,
  SchedulerSubmissionUnknownError,
  type Spawner,
  schedulerCommand,
  shellQuote,
  unknownComputeHealth,
  validateSchedulerLimits,
} from "./base";
import {
  availableQueueInventory,
  SchedulerQueueInventoryCache,
  unavailableQueueInventory,
  validateQueueTarget,
} from "./queue-inventory";

import { readSchedulerLogs } from "./scheduler-logs";

const logger = createLogger("slurm-adapter");

/** Slurm job-state names that are NOT terminal — the runner must keep polling
 *  rather than report failure. CONFIGURING/REQUEUED-family are pre-run; the
 *  rest are running phases (COMPLETING is on every job's normal path). */
const SLURM_QUEUED = new Set([
  "PENDING",
  "CONFIGURING",
  "REQUEUED",
  "REQUEUE_HOLD",
  "REQUEUE_FED",
  "RESV_DEL_HOLD",
  "SPECIAL_EXIT",
]);
const SLURM_RUNNING = new Set([
  "RUNNING",
  "COMPLETING",
  "SUSPENDED",
  "STAGE_OUT",
  "RESIZING",
  "SIGNALING",
]);
const SLURM_OPERATIONAL_NODE_STATES = new Set([
  "IDLE",
  "MIXED",
  "ALLOCATED",
  "COMPLETING",
  "RUNNING",
  "RESERVED",
]);
const SLURM_NON_OPERATIONAL_NODE_STATES = new Set([
  "DOWN",
  "DRAIN",
  "DRAINING",
  "DRAINED",
  "FAIL",
  "FAILING",
  "FAILED",
  "UNKNOWN",
  "NO_RESPOND",
  "NOT_RESPONDING",
  "FUTURE",
  "MAINT",
  "POWER_DOWN",
  "POWERED_DOWN",
  "POWERING_DOWN",
  "POWERING_UP",
]);

function slurmField(line: string, name: string): string | undefined {
  return new RegExp(`(?:^|\\s)${name}=([^\\s]+)`).exec(line)?.[1];
}

function slurmHostlistCount(value: string): number | undefined {
  if (value.includes("]") && !value.includes("[")) return undefined;
  const brackets = [...value.matchAll(/\[([^\]]+)\]/g)];
  if (brackets.length === 0) return value.includes("[") ? undefined : 1;

  let count = 1;
  for (const bracket of brackets) {
    const members = bracket[1]?.split(",") ?? [];
    if (members.length === 0) return undefined;
    let groupCount = 0;
    for (const member of members) {
      const range = /^(\d+)-(\d+)$/.exec(member);
      if (range) {
        const start = Number.parseInt(range[1] ?? "", 10);
        const end = Number.parseInt(range[2] ?? "", 10);
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) {
          return undefined;
        }
        groupCount += end - start + 1;
      } else if (/^\d+$/.test(member)) {
        groupCount += 1;
      } else {
        return undefined;
      }
    }
    if (!Number.isSafeInteger(groupCount) || groupCount === 0) return undefined;
    count *= groupCount;
    if (!Number.isSafeInteger(count)) return undefined;
  }
  return count;
}

function slurmNodeIsOperational(value: string): boolean | undefined {
  const states = value
    .toUpperCase()
    .split(/[+*]/)
    .filter((state) => state.length > 0);
  if (states.length === 0) return undefined;
  if (states.some((state) => SLURM_NON_OPERATIONAL_NODE_STATES.has(state))) return false;
  return states.some((state) => SLURM_OPERATIONAL_NODE_STATES.has(state)) ? true : undefined;
}

function parseSlurmComputeHealth(
  output: string,
): { nodeCount: number; operationalNodeCount: number } | undefined {
  let nodeCount = 0;
  let operationalNodeCount = 0;
  for (const rawLine of output.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const nodeName = slurmField(line, "NodeName");
    if (!nodeName) return undefined;
    if (nodeName === "DEFAULT") continue;
    const state = slurmField(line, "State");
    const count = slurmHostlistCount(nodeName);
    const operational = state ? slurmNodeIsOperational(state) : undefined;
    if (count === undefined || operational === undefined) return undefined;
    nodeCount += count;
    if (operational) operationalNodeCount += count;
  }
  return { nodeCount, operationalNodeCount };
}

function slurmQueueState(value: string): SchedulerQueueFact["state"] {
  const state = value.toUpperCase();
  if (state === "UP") return "up";
  if (state === "DOWN" || state === "INACTIVE" || state === "DRAIN" || state === "DRAINING") {
    return "down";
  }
  return "unknown";
}

function slurmQueueNodeCount(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  const count = Number.parseInt(value, 10);
  return Number.isSafeInteger(count) && count >= 0 ? count > 0 : undefined;
}

function parseSlurmQueueInventory(
  output: string,
  observedAt = new Date(),
): SchedulerQueueInventory {
  const queues: SchedulerQueueFact[] = [];
  const names = new Set<string>();
  for (const rawLine of output.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const queueName = slurmField(line, "PartitionName");
    const defaultValue = slurmField(line, "Default");
    const rawState = slurmField(line, "State");
    if (
      !queueName ||
      !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(queueName) ||
      names.has(queueName) ||
      (defaultValue !== "YES" && defaultValue !== "NO") ||
      !rawState
    ) {
      return unavailableQueueInventory("invalid_output", observedAt);
    }
    names.add(queueName);
    const state = slurmQueueState(rawState);
    queues.push({
      queueName,
      queueType: "partition",
      isDefault: defaultValue === "YES",
      state,
      acceptsSubmissions: state === "up",
      ...(slurmQueueNodeCount(slurmField(line, "TotalNodes")) === undefined
        ? {}
        : { hasComputeTargets: slurmQueueNodeCount(slurmField(line, "TotalNodes")) }),
      observedAt,
    });
  }
  return availableQueueInventory(queues, observedAt);
}

/**
 * Map a raw Slurm job-state + exit code to a JobStatusResult. Shared by the
 * squeue/sacct/scontrol paths so a non-terminal state (esp. COMPLETING, or a
 * job still RUNNING when squeue is transiently empty) is never mis-reported as
 * failed. Terminal errors (FAILED/TIMEOUT/…) and a
 * COMPLETED with a non-zero exit fall through to failed.
 */
/** Convert Slurm `squeue --json` `start_time` to ISO. Newer Slurm emits an
 *  object `{ set, infinite, number }`, older a bare epoch-seconds number. A
 *  zero/unset value (not-yet-started) yields undefined. */
function slurmJsonNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "object" || value === null) return undefined;
  if ("set" in value && value.set === false) return undefined;
  const number = (value as { number?: unknown }).number;
  return typeof number === "number" && Number.isFinite(number) ? number : undefined;
}

function slurmStateName(value: unknown): string {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return (
    value.find(
      (state): state is string =>
        typeof state === "string" && (SLURM_RUNNING.has(state) || SLURM_QUEUED.has(state)),
    ) ??
    value.find((state): state is string => typeof state === "string") ??
    ""
  );
}

function accountingTimestamp(value?: string) {
  if (!value || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return undefined;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : undefined;
}

function slurmEpochToIso(value: unknown): string | undefined {
  const epoch = slurmJsonNumber(value);
  if (epoch === undefined || epoch <= 0) return undefined;
  return new Date(epoch * 1000).toISOString();
}

const SLURM_TERMINAL = new Set([
  "COMPLETED",
  "FAILED",
  "CANCELLED",
  "TIMEOUT",
  "OUT_OF_MEMORY",
  "NODE_FAIL",
  "PREEMPTED",
  "BOOT_FAIL",
  "DEADLINE",
  "REVOKED",
]);

function mapSlurmState(rawState: string, exitCode?: number): JobStatusResult {
  const state = rawState.trim().split(/[ +]/)[0] ?? "";
  if (SLURM_QUEUED.has(state)) return { status: "queued" };
  if (SLURM_RUNNING.has(state)) return { status: "running" };
  if (!SLURM_TERMINAL.has(state))
    throw new Error("Unknown Slurm job state; retry status reconciliation");
  if (state === "COMPLETED" && exitCode === undefined)
    throw new Error("Slurm completed job exit code is unavailable; retry status reconciliation");
  if (state === "COMPLETED" && exitCode === 0) return { status: "completed", exitCode: 0 };
  if (state === "CANCELLED") {
    return { status: "cancelled", ...(exitCode === undefined ? {} : { exitCode }) };
  }
  return {
    status: "failed",
    ...(exitCode === undefined ? {} : { exitCode }),
    message: `Slurm state: ${state}`,
  };
}

function slurmExitCode(value: string | undefined): number | undefined {
  const match = /^(\d+):(\d+)$/.exec(value ?? "");
  if (!match) return undefined;
  const code = Number(match[1]);
  const signal = Number(match[2]);
  return Number.isSafeInteger(code) && Number.isSafeInteger(signal)
    ? code || (signal ? 128 + signal : 0)
    : undefined;
}

/**
 * Map a bare Slurm state name (from `squeue %T`, no exit code available) to a
 * coarse listing status. Terminal-but-bad states map to "failed"; COMPLETED to
 * "completed" — though completed jobs usually drop out of squeue entirely.
 */
function mapSlurmStateName(state: string): ListedJob["status"] {
  if (SLURM_QUEUED.has(state)) return "queued";
  if (SLURM_RUNNING.has(state)) return "running";
  if (state === "COMPLETED") return "completed";
  return "failed";
}

function isSlurmJobRecordMissing(stderr: string): boolean {
  return /invalid job id/i.test(stderr);
}

type JobLogReadResult =
  | { kind: "available"; text: string }
  | { kind: "missing" }
  | { kind: "failed"; error: Error };

// Six UUIDs fit in the 256-character Slurm accounting comment used for reconciliation.
const MAX_ARRAY_MEMBERS = 6;
class SlurmArrayRejected extends SchedulerSubmissionError {}
const arrayElementId = /^([1-9]\d*)_(0|[1-9]\d*)$/;

interface ReadyArrayMember {
  spec: JobSpec;
  body: string;
  resolve(result: JobResult): void;
  reject(error: unknown): void;
}

function slurmCommentMatches(
  jobId: string,
  id: string,
  comment: string,
  grouped: boolean,
): boolean {
  if (!grouped || !comment.startsWith("KQ_ARRAY="))
    return comment === `KQ_JOB_ID=${jobId}` && (!grouped || /^\d+$/.test(id));
  return arrayMemberUuid(id, comment) === jobId;
}

function arrayMemberUuid(id: string, comment: string): string | undefined {
  if (!comment.startsWith("KQ_ARRAY=")) return undefined;
  const members = comment.slice("KQ_ARRAY=".length).split(",");
  const element = arrayElementId.exec(id);
  if (
    !element ||
    members.length < 2 ||
    members.length > MAX_ARRAY_MEMBERS ||
    !members.every(isRetainedSchedulerLogJobId) ||
    new Set(members).size !== members.length
  )
    return undefined;
  return members[Number(element[2])];
}

function controllerElementId(record: string): string | undefined {
  const parents = [...record.matchAll(/(?:^|\s)ArrayJobId=([^\s]+)/g)];
  const tasks = [...record.matchAll(/(?:^|\s)ArrayTaskId=([^\s]+)/g)];
  const id = `${parents[0]?.[1]}_${tasks[0]?.[1]}`;
  return parents.length === 1 && tasks.length === 1 && arrayElementId.test(id) ? id : undefined;
}

export type SlurmMemoryMode = "per-node" | "per-cpu" | "omit";

export interface SlurmAdapterDeps {
  spawner?: Spawner;
  /** Retained stdout/stderr directory for non-sandbox jobs; also the default cwd. */
  logDir?: string;
  /**
   * Which backend to use when a job is no longer visible in squeue.
   * - `"sacct"` (default): runs `sacct -j <id>` — production Slurm clusters with
   *   accounting enabled.
   * - `"scontrol"`: runs `scontrol show job <id>` — works even when Slurm
   *   accounting storage is disabled (e.g. the nathanhess/slurm:full test image).
   */
  terminalStatusBackend?: "sacct" | "scontrol";
  queueInventoryRefreshMs?: number;
  queueInventoryTimeoutMs?: number;
}

export class SlurmAdapter implements SchedulerAdapter {
  readonly type = "slurm";
  private readonly readyArrays = new Map<string, ReadyArrayMember[]>();
  private spawner: Spawner;
  private logDir: string;
  private memoryMode: SlurmMemoryMode = "per-node";
  private preferPartitionMemory = false;
  private perCpuPartitions = new Set<string>();
  private defaultPartition?: string;
  private schedulerUser: string | undefined;
  private terminalStatusBackend: "sacct" | "scontrol";
  private queueInventoryTimeoutMs: number;
  private queueInventoryCache: SchedulerQueueInventoryCache;

  constructor(
    readonly version: string,
    deps: SlurmAdapterDeps = {},
  ) {
    this.spawner = deps.spawner ?? realSpawner;
    this.logDir = deps.logDir ?? tmpdir();
    this.terminalStatusBackend = deps.terminalStatusBackend ?? "sacct";
    this.queueInventoryTimeoutMs = deps.queueInventoryTimeoutMs ?? COMPUTE_HEALTH_CLI_TIMEOUT_MS;
    this.queueInventoryCache = new SchedulerQueueInventoryCache(deps.queueInventoryRefreshMs);
  }

  async configureMemory(mode: SlurmMemoryMode | "auto") {
    this.preferPartitionMemory = false;
    if (mode !== "auto") {
      this.memoryMode = mode;
      return;
    }
    this.memoryMode = "omit";
    try {
      const result = await this.spawner.run(["sbatch", "--help"], {
        timeoutMs: this.queueInventoryTimeoutMs,
      });
      if (result.exitCode !== 0) throw new Error("sbatch --help failed");
      const help = `${result.stdout}\n${result.stderr}`;
      const node = /^\s*--mem(?:[=\s]|$)/m.test(help);
      const cpu = /^\s*--mem-per-cpu(?:[=\s]|$)/m.test(help);
      this.memoryMode = node ? "per-node" : cpu ? "per-cpu" : "omit";
      this.preferPartitionMemory = node && cpu;
      if (this.preferPartitionMemory) await this.inspectQueues();
    } catch (err) {
      logger.warn({ err }, "Could not inspect Slurm memory options");
    }
    logger.info(
      { fallback: this.memoryMode, perCpuPartitions: [...this.perCpuPartitions] },
      "Detected Slurm memory request modes",
    );
  }

  memoryOption(
    queue: string | undefined,
    memoryMb: number,
    cpus: number,
    nodes: number,
  ): string | undefined {
    const mode =
      this.preferPartitionMemory && this.perCpuPartitions.has(queue ?? this.defaultPartition ?? "")
        ? "per-cpu"
        : this.memoryMode;
    if (mode === "per-cpu") return `--mem-per-cpu=${Math.ceil(memoryMb / cpus)}M`;
    if (mode === "per-node") return `--mem=${memoryMb / nodes}M`;
    return undefined;
  }

  formatWallTime(seconds: number): string {
    return formatWallTimeShared(seconds);
  }

  buildSubmitScript(spec: JobSpec): string {
    return appendEnvAndCommand(this.submitDirectives(spec, false), spec, "slurm");
  }

  private submitDirectives(spec: JobSpec, array: boolean): string[] {
    validateSchedulerLimits(spec, "slurm");
    const nodes = spec.schedulerLimits?.nodeCount ?? 1;
    assertSandboxSchedulerMetadata(spec);
    const lines: string[] = ["#!/bin/bash"];
    const executionRoot = spec.workingDir || this.logDir;
    // Mapped sandbox accounts may not be able to access the Agent's private log directory.
    const logPath = array
      ? "/dev/null"
      : join(
          spec.sandbox ? join(executionRoot, ".scheduler-logs") : this.logDir,
          `kq-${spec.jobId}.out`,
        );
    lines.push(`#SBATCH --job-name=${spec.schedulerName ?? spec.name}`);
    if (!array) lines.push(`#SBATCH --comment=KQ_JOB_ID=${spec.jobId}`);
    if (nodes > 1)
      lines.push(
        `#SBATCH --nodes=${nodes}`,
        `#SBATCH --ntasks=${nodes}`,
        "#SBATCH --ntasks-per-node=1",
      );
    if (spec.schedulerLimits?.stopTime)
      lines.push(`#SBATCH --deadline=UTS${spec.schedulerLimits.stopTime}`);
    lines.push(`#SBATCH --cpus-per-task=${spec.cpus / nodes}`);
    const memory = this.memoryOption(spec.queueName, spec.memoryMb, spec.cpus, nodes);
    if (memory) lines.push(`#SBATCH ${memory}`);
    else if (spec.sandbox || spec.restrictedNoEgress)
      throw new SchedulerSubmissionError(
        "Isolated jobs require a supported scheduler memory reservation",
      );
    lines.push(`#SBATCH --output=${logPath}`);
    lines.push(`#SBATCH --error=${logPath}`);
    if (spec.queueName) {
      lines.push(`#SBATCH --partition=${spec.queueName}`);
    }
    if (spec.qos) {
      lines.push(`#SBATCH --qos=${spec.qos}`);
    }
    if (spec.sandbox?.identity.backend === "Unix" && spec.sandbox.identity.schedulerAccount) {
      lines.push(`#SBATCH --account=${spec.sandbox.identity.schedulerAccount}`);
    }
    if (spec.sandbox) {
      lines.push(`#SBATCH --nodelist=${spec.sandbox.attestedNodes?.[0]}`);
    }
    if (spec.wallTimeSec > 0) {
      lines.push(`#SBATCH --time=${this.formatWallTime(spec.wallTimeSec)}`);
    }
    if (spec.gpus > 0) {
      lines.push(`#SBATCH --gpus=${spec.gpus}`);
    }
    lines.push(`#SBATCH --chdir=${array ? this.logDir : executionRoot}`);
    return lines;
  }

  async submit(spec: JobSpec): Promise<JobResult> {
    if (
      spec.forEachGroup &&
      isAbsolute(this.logDir) &&
      (!spec.workingDir || isAbsolute(spec.workingDir)) &&
      /^[a-f0-9]{64}$/.test(spec.forEachGroup) &&
      spec.schedulerName === `kqa-${spec.forEachGroup}` &&
      isRetainedSchedulerLogJobId(spec.jobId) &&
      !spec.sandbox &&
      !spec.restrictedNoEgress &&
      spec.federationDispatchEpoch === undefined &&
      !spec.licensedMaterialCleanup?.length &&
      !spec.dataDeliveryCleanup?.length &&
      !/^\s*#SBATCH\b/m.test(spec.command)
    ) {
      const header = this.submitDirectives(spec, true);
      const body = appendEnvAndCommand(
        [
          `exec > ${shellQuote(join(this.logDir, `kq-${spec.jobId}.out`))} 2>&1 || exit 1`,
          `cd -- ${shellQuote(spec.workingDir || this.logDir)} || exit 1`,
        ],
        spec,
        "slurm",
      );
      // Keep the combined batch script bounded even when a member has large inline inputs.
      if (Buffer.byteLength(body) <= 16_384 && header.every((line) => !/[\r\n]/.test(line))) {
        const key = header.join("\n");
        return new Promise<JobResult>((resolve, reject) => {
          let batch = this.readyArrays.get(key);
          if (!batch) {
            batch = [];
            this.readyArrays.set(key, batch);
            const members = batch;
            setTimeout(() => {
              if (this.readyArrays.get(key) === members) {
                this.readyArrays.delete(key);
                void this.submitReadyMembers(key, members);
              }
            }, 25);
          }
          batch.push({ spec, body, resolve, reject });
          if (batch.length === MAX_ARRAY_MEMBERS) {
            this.readyArrays.delete(key);
            void this.submitReadyMembers(key, batch);
          }
        });
      }
    }
    return this.submitScript(spec, this.buildSubmitScript(spec));
  }

  private async submitReadyMembers(header: string, members: ReadyArrayMember[]): Promise<void> {
    const first = members[0];
    if (!first) return;
    try {
      if (members.length === 1) {
        first.resolve(await this.submitScript(first.spec, this.buildSubmitScript(first.spec)));
        return;
      }
      const script = [
        header,
        `#SBATCH --comment=KQ_ARRAY=${members.map((member) => member.spec.jobId).join(",")}`,
        `#SBATCH --array=0-${members.length - 1}`,
        'case "$SLURM_ARRAY_TASK_ID" in',
        ...members.map((member, index) => {
          const end = heredocDelimiter(member.body, member.spec.jobId, "SCRIPT");
          // Keep commands and inline inputs out of process arguments and preserve the job's stdin.
          return `${index}) exec /bin/bash /dev/fd/3 3<<'${end}'\n${member.body}\n${end}\n;;`;
        }),
        "*) exit 1 ;;",
        "esac",
      ].join("\n");
      const result = await this.submitScript(first.spec, script);
      for (const [index, member] of members.entries())
        member.resolve({ schedulerJobId: `${result.schedulerJobId}_${index}` });
    } catch (error) {
      for (const member of members) {
        if (error instanceof SlurmArrayRejected) {
          this.submitScript(member.spec, this.buildSubmitScript(member.spec)).then(
            member.resolve,
            member.reject,
          );
        } else {
          member.reject(error);
        }
      }
    }
  }

  private async submitScript(spec: JobSpec, script: string): Promise<JobResult> {
    const command = schedulerCommand(spec, ["sbatch", "--parsable"]);
    try {
      const { exitCode, stdout, stderr } = await this.spawner.run(command, {
        stdin: script,
        timeoutMs: 30_000,
      });

      if (exitCode < 0 || exitCode >= 128) {
        throw new SchedulerSubmissionUnknownError(
          "sbatch interrupted before its result was confirmed",
        );
      }
      if (exitCode !== 0) {
        logger.warn(
          { jobId: spec.jobId, exitCode, stderr: stderr.trim() },
          "Slurm submission returned a nonzero result",
        );
        // sbatch can exit nonzero after acceptance when the controller's reply is lost.
        if (
          !stdout.trim() &&
          stderr.trim() ===
            "sbatch: error: Batch job submission failed: Invalid job array specification"
        )
          throw new SlurmArrayRejected("Slurm rejected the array specification");
        const rejection =
          /^sbatch: error: Batch job submission failed: (Invalid partition name specified|Invalid account or account\/partition combination specified|Invalid qos specification|Requested node configuration is not available|Job violates accounting\/QOS policy \(job submit limit, user's size and\/or time limits\))$/i;
        const invalidPartition =
          /^sbatch: error: invalid partition specified: [A-Za-z0-9_.-]+\r?\nsbatch: error: Batch job submission failed: Invalid partition name specified$/i;
        const policyReject =
          /^sbatch: error: \[Policy Reject\] Partition [\w.-]+: [^\r\n]+\r?\nsbatch: error: Batch job submission failed: Unspecified error$/;
        if (!stdout.trim()) {
          const reason = rejection.exec(stderr.trim())?.[1]?.toLowerCase();
          // Preserve a known reason without forwarding arbitrary scheduler output or policy text.
          if (reason === "requested node configuration is not available")
            throw new SchedulerSubmissionError("sbatch failed (NODE_CONFIGURATION_UNAVAILABLE)");
          if (reason === "invalid partition name specified" || invalidPartition.test(stderr.trim()))
            throw new SchedulerSubmissionError("sbatch failed (INVALID_PARTITION)");
          if (reason === "invalid account or account/partition combination specified")
            throw new SchedulerSubmissionError("sbatch failed (INVALID_ACCOUNT)");
          if (reason || policyReject.test(stderr.trim()))
            throw new SchedulerSubmissionError("sbatch failed (SCHEDULER_POLICY)");
        }
        throw new SchedulerSubmissionUnknownError(
          "sbatch failed without a confirmed controller rejection",
        );
      }

      const schedulerJobId = stdout.trim().split(";")[0]?.trim() ?? "";
      if (!/^\d+$/.test(schedulerJobId)) {
        logger.warn({ jobId: spec.jobId }, "Slurm submission returned no job id");
        throw new SchedulerSubmissionUnknownError("sbatch returned no valid job id");
      }
      logger.info({ jobId: spec.jobId, schedulerJobId }, "Job submitted to Slurm");
      return { schedulerJobId };
    } catch (err) {
      if (err instanceof SchedulerSubmissionError || err instanceof SchedulerSubmissionUnknownError)
        throw err;
      logger.warn({ jobId: spec.jobId, err }, "Slurm submission command failed");
      throw new SchedulerSubmissionUnknownError("sbatch result could not be confirmed");
    }
  }

  async inspectQueues(): Promise<SchedulerQueueInventory> {
    return this.queueInventoryCache.inspect(() => this.inspectQueuesNow());
  }

  async validateQueueTarget(target: QueueTargetValidation): Promise<QueueTargetValidationResult> {
    return validateQueueTarget(await this.inspectQueuesNow(), target);
  }

  private async inspectQueuesNow(): Promise<SchedulerQueueInventory> {
    try {
      const result = await this.spawner.run(["scontrol", "show", "partition", "-o"], {
        timeoutMs: this.queueInventoryTimeoutMs,
      });
      if (result.exitCode !== 0) return unavailableQueueInventory("command_failed");
      const inventory = parseSlurmQueueInventory(result.stdout);
      if (this.preferPartitionMemory && inventory.status === "available") {
        this.perCpuPartitions = new Set(
          result.stdout.split("\n").flatMap((line) => {
            const name = slurmField(line, "PartitionName");
            return name && (slurmField(line, "DefMemPerCPU") || slurmField(line, "MaxMemPerCPU"))
              ? [name]
              : [];
          }),
        );
        this.defaultPartition = inventory.defaultQueueName;
      }
      return inventory;
    } catch {
      return unavailableQueueInventory("command_failed");
    }
  }

  private async currentSchedulerUser(): Promise<string> {
    if (this.schedulerUser !== undefined) return this.schedulerUser;
    // Resolve on the scheduler side: ContainerSpawner may use a different UID than this process.
    const result = await this.spawner.run(["id", "-u"], { timeoutMs: 5_000 });
    const uid = result.stdout.trim();
    if (result.exitCode !== 0 || !/^\d+$/.test(uid))
      throw new Error("Cannot determine scheduler execution user");
    this.schedulerUser = uid;
    return uid;
  }

  async listJobs(): Promise<ListedJob[]> {
    // --user and the old-style output template also work on Slurm versions without --me.
    const { exitCode, stdout, stderr } = await this.spawner.run(
      [
        "squeue",
        "--array",
        "--user",
        await this.currentSchedulerUser(),
        "--noheader",
        "-o",
        "%i|%j|%T|%P|%V",
      ],
      { timeoutMs: 10_000 },
    );
    if (exitCode !== 0) {
      throw new Error(`squeue failed (exit ${exitCode}): ${stderr.trim()}`);
    }
    const jobs: ListedJob[] = [];
    for (const line of stdout.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const [id, name, state, queue, submittedAt] = trimmed.split("|").map((f) => f.trim());
      if (!id) continue;
      jobs.push({
        schedulerJobId: id,
        name: name ?? "",
        status: mapSlurmStateName(state ?? ""),
        queue: queue || undefined,
        submittedAt: submittedAt || undefined,
      });
    }
    return jobs;
  }

  async findByKuintessenceJobId(
    lookup: KuintessenceJobLookup,
  ): Promise<KuintessenceJobLookupResult> {
    try {
      const uid = lookup.executionUser
        ? String(lookup.executionUser.uid)
        : lookup.schedulerAccount
          ? undefined
          : await this.currentSchedulerUser();
      if (uid !== undefined && !/^\d+$/.test(uid))
        return { status: "indeterminate", reason: "Invalid Slurm execution UID" };
      const includeCompleted = lookup.includeCompleted || lookup.submittedAfterUnixMs !== undefined;
      const submittedAfter =
        lookup.submittedAfter ??
        (lookup.submittedAfterUnixMs !== undefined && Number.isFinite(lookup.submittedAfterUnixMs)
          ? new Date(lookup.submittedAfterUnixMs - 86_400_000).toISOString().slice(0, 10)
          : undefined);
      const grouped = /^kqa-[a-f0-9]{64}$/.test(lookup.schedulerName ?? "");
      const command = [
        "squeue",
        ...(grouped ? ["--array"] : []),
        "--noheader",
        ...(lookup.schedulerName ? ["--name", lookup.schedulerName] : []),
        ...(lookup.schedulerAccount ? ["--account", lookup.schedulerAccount] : []),
        ...(uid !== undefined ? ["--user", uid] : []),
        "--format=%i|%j|%k|%a",
      ];
      const { exitCode, stdout, stderr } = await this.spawner.run(command, { timeoutMs: 10_000 });
      if (exitCode !== 0) {
        return { status: "indeterminate", reason: `squeue failed: ${stderr.trim()}` };
      }
      const matches: string[][] = [];
      const observedMembers = new Map<string, string>();
      const observe = (fields: string[]) => {
        const [id, name, comment, account] = fields;
        if (
          !id ||
          (lookup.schedulerName && name !== lookup.schedulerName) ||
          (lookup.schedulerAccount && account !== lookup.schedulerAccount)
        )
          return;
        const member = grouped ? arrayMemberUuid(id, comment ?? "") : undefined;
        if (member) {
          const previous = observedMembers.get(id);
          if (
            previous &&
            previous !== member &&
            (member === lookup.jobId || previous === lookup.jobId)
          )
            throw new Error("Slurm sources disagree about array member identity");
          observedMembers.set(id, member);
        }
        if (slurmCommentMatches(lookup.jobId, id, comment ?? "", grouped)) matches.push(fields);
      };
      const observeRows = (rows: string) => {
        for (const line of rows.split("\n"))
          observe(
            line
              .trim()
              .split("|")
              .map((field) => field.trim()),
          );
      };
      observeRows(stdout);
      if (lookup.includeCompleted || (includeCompleted && matches.length === 0)) {
        if (!submittedAfter || !/^\d{4}-\d{2}-\d{2}$/.test(submittedAfter))
          return { status: "indeterminate", reason: "submission time is unavailable" };
        const reconcileController = async (): Promise<KuintessenceJobLookupResult | undefined> => {
          if (!lookup.schedulerName)
            return { status: "indeterminate", reason: "stable Slurm job name is unavailable" };
          const history = await this.spawner.run(["scontrol", "show", "job", "-o"], {
            timeoutMs: 10_000,
          });
          if (history.exitCode !== 0)
            return { status: "indeterminate", reason: "Slurm controller lookup failed" };
          if (!lookup.schedulerAccount && uid === undefined)
            return { status: "indeterminate", reason: "Slurm lookup user is unavailable" };
          const controllerIds = new Set<string>();
          let controllerMatches = 0;
          for (const line of history.stdout.split("\n").filter((line) => line.trim())) {
            const fields: Record<string, string> = {};
            for (const key of ["JobId", "JobName", "Comment", "Account", "UserId"]) {
              const values = [...line.matchAll(new RegExp(`(?:^|\\s)${key}=([^\\s]*)`, "g"))];
              const value = values[0]?.[1];
              if (values.length !== 1 || value === undefined)
                return { status: "indeterminate", reason: "ambiguous Slurm controller identity" };
              fields[key] = value;
            }
            const rawId = fields.JobId ?? "";
            const id = grouped ? (controllerElementId(line) ?? rawId) : rawId;
            const user = /^([^()\s]+)\((\d+)\)$/.exec(fields.UserId ?? "");
            if (
              !/^[1-9]\d*$/.test(rawId) ||
              !Number.isSafeInteger(Number(rawId)) ||
              !user ||
              !Number.isSafeInteger(Number(user[2])) ||
              controllerIds.has(id)
            )
              return { status: "indeterminate", reason: "invalid Slurm controller identity" };
            controllerIds.add(id);
            const matchesIdentity =
              slurmCommentMatches(lookup.jobId, id, fields.Comment ?? "", grouped) &&
              fields.JobName === lookup.schedulerName &&
              (!lookup.schedulerAccount || fields.Account === lookup.schedulerAccount) &&
              (uid === undefined || user[2] === uid);
            if (!matchesIdentity && matches.some((fields) => fields[0] === id))
              return { status: "indeterminate", reason: "Slurm controller identity mismatch" };
            if (matchesIdentity) {
              controllerMatches++;
              observe([id, fields.JobName ?? "", fields.Comment ?? "", fields.Account ?? ""]);
            }
          }
          if (controllerMatches === 0)
            return {
              status: "indeterminate",
              reason: "Slurm controller history cannot confirm submission",
            };
        };
        if (this.terminalStatusBackend === "scontrol") {
          const result = await reconcileController();
          if (result) return result;
        } else {
          const history = await this.spawner.run(
            [
              "sacct",
              "--noheader",
              "--parsable2",
              "--allocations",
              ...(grouped ? ["--array"] : []),
              "--starttime",
              submittedAfter,
              ...(lookup.schedulerName ? ["--name", lookup.schedulerName] : []),
              ...(lookup.schedulerAccount ? ["--account", lookup.schedulerAccount] : []),
              ...(uid !== undefined ? ["--user", uid] : []),
              grouped
                ? "--format=JobID%64,JobName%128,Comment%256,Account%128"
                : "--format=JobIDRaw,JobName%128,Comment%256,Account%128",
            ],
            { timeoutMs: 10_000 },
          );
          if (history.exitCode === 0) observeRows(history.stdout);
          // Some sites do not retain comments in accounting. The controller may still have the record.
          if (history.exitCode !== 0 || (grouped && matches.length === 0)) {
            const result = await reconcileController();
            if (result) return result;
          }
        }
      }
      if (
        matches.some(
          ([id]) => !/^\d+$/.test(id ?? "") && !(grouped && arrayElementId.test(id ?? "")),
        )
      )
        return { status: "indeterminate", reason: "Slurm lookup returned an invalid job id" };
      const identifiers = [...new Set(matches.map((fields) => fields[0]))];
      if (identifiers.length === 0)
        return grouped
          ? { status: "indeterminate", reason: "Slurm cannot confirm array member identity" }
          : { status: "not_found" };
      if (identifiers.length !== 1) {
        return { status: "indeterminate", reason: "multiple Slurm jobs share Kuintessence UUID" };
      }
      const schedulerJobId = identifiers[0];
      if (!schedulerJobId) {
        return { status: "indeterminate", reason: "Slurm lookup returned an invalid job id" };
      }
      return { status: "found", schedulerJobId };
    } catch (error) {
      return {
        status: "indeterminate",
        reason: error instanceof Error ? error.message : "squeue lookup failed",
      };
    }
  }

  async cancel(schedulerJobId: string): Promise<void> {
    const element = arrayElementId.exec(schedulerJobId);
    if (element) {
      // scancel may cancel the entire array when the pending member is still folded into its parent.
      const parent = element[1] as string;
      const records = async () => {
        const result = await this.spawner.run(["scontrol", "show", "job", parent, "-o"], {
          timeoutMs: 10_000,
        });
        if (result.exitCode !== 0) throw new Error("Slurm array member identity is unavailable");
        return result.stdout.split("\n");
      };
      const split = (rows: string[]) =>
        rows.filter((row) => controllerElementId(row) === schedulerJobId).length === 1;
      const before = await records();
      if (!split(before)) {
        if (
          !before.some(
            (row) =>
              slurmField(row, "ArrayJobId") === parent && slurmField(row, "JobState") === "PENDING",
          )
        )
          throw new Error("Slurm array member is unavailable for cancellation");
        // A hold on the precise element materializes its own pending record.
        await this.spawner.run(["scontrol", "hold", schedulerJobId], { timeoutMs: 10_000 });
        if (!split(await records())) throw new Error("Slurm array member stop is unconfirmed");
      }
    }
    const { exitCode, stderr } = await this.spawner.run(["scancel", schedulerJobId], {
      timeoutMs: 10_000,
    });
    if (exitCode !== 0) {
      throw new Error(`scancel failed (exit ${exitCode}): ${stderr.trim()}`);
    }
  }

  async inspectComputeHealth(): Promise<ComputeHealthObservation> {
    try {
      const result = await this.spawner.run(["scontrol", "show", "nodes", "-o"], {
        timeoutMs: COMPUTE_HEALTH_CLI_TIMEOUT_MS,
      });
      if (result.exitCode !== 0) return unknownComputeHealth("scheduler_command_failed");
      const parsed = parseSlurmComputeHealth(result.stdout);
      return parsed
        ? observedComputeHealth(parsed.nodeCount, parsed.operationalNodeCount)
        : unknownComputeHealth("invalid_scheduler_state");
    } catch {
      return unknownComputeHealth("scheduler_command_failed");
    }
  }

  async getJobLogs(
    schedulerJobId: string,
    lines: number,
    jobId?: string,
    includeStderr = false,
  ): Promise<string> {
    const member = arrayElementId.test(schedulerJobId);
    if (member && isRetainedSchedulerLogJobId(jobId)) {
      return this.unwrapLogRead(await this.tailLog(join(this.logDir, `kq-${jobId}.out`), lines));
    }
    // `scontrol show job -o` prints one line of key=value pairs incl. StdOut.
    const scontrol = await this.spawner.run(["scontrol", "show", "job", schedulerJobId, "-o"], {
      timeoutMs: 10_000,
    });
    if (member && scontrol.exitCode === 0) {
      if (controllerElementId(scontrol.stdout) !== schedulerJobId)
        throw new JobLogUnavailableError();
      const uuid = arrayMemberUuid(schedulerJobId, slurmField(scontrol.stdout, "Comment") ?? "");
      if (uuid)
        return this.unwrapLogRead(await this.tailLog(join(this.logDir, `kq-${uuid}.out`), lines));
    }
    const retainedPath = isRetainedSchedulerLogJobId(jobId)
      ? join(this.logDir, `kq-${jobId}.out`)
      : undefined;

    if (includeStderr) {
      const stdoutPath =
        scontrol.exitCode === 0 ? /StdOut=(\S+)/.exec(scontrol.stdout)?.[1] : undefined;
      const stderrPath =
        scontrol.exitCode === 0 ? /StdErr=(\S+)/.exec(scontrol.stdout)?.[1] : undefined;
      try {
        return await readSchedulerLogs(
          this.spawner,
          lines,
          [stdoutPath, retainedPath],
          [
            stderrPath,
            isRetainedSchedulerLogJobId(jobId) ? join(this.logDir, `kq-${jobId}.err`) : undefined,
          ],
        );
      } catch (error) {
        if (
          error instanceof JobLogUnavailableError &&
          scontrol.exitCode !== 0 &&
          !isSlurmJobRecordMissing(scontrol.stderr)
        ) {
          throw new Error(
            `scontrol show job failed (exit ${scontrol.exitCode}): ${scontrol.stderr.trim()}`,
          );
        }
        throw error;
      }
    }
    if (scontrol.exitCode !== 0) {
      const retained = retainedPath ? await this.tailLog(retainedPath, lines) : undefined;
      if (retained?.kind === "available") return retained.text;
      if (retained?.kind === "failed") throw retained.error;
      if (retained?.kind === "missing" && isSlurmJobRecordMissing(scontrol.stderr)) {
        throw new JobLogUnavailableError();
      }
      throw new Error(
        `scontrol show job failed (exit ${scontrol.exitCode}): ${scontrol.stderr.trim()}`,
      );
    }
    const match = /StdOut=(\S+)/.exec(scontrol.stdout);
    const path = match?.[1];
    if (!path) {
      if (!retainedPath) return "";
      return this.unwrapLogRead(await this.tailLog(retainedPath, lines));
    }
    const primary = await this.tailLog(path, lines);
    if (primary.kind === "available") return primary.text;

    if (retainedPath && retainedPath !== path) {
      const retained = await this.tailLog(retainedPath, lines);
      if (retained.kind === "available") return retained.text;
      if (retained.kind === "failed") throw retained.error;
      if (primary.kind === "failed") throw primary.error;
      throw new JobLogUnavailableError();
    }
    return this.unwrapLogRead(primary);
  }

  private async tailLog(path: string, lines: number): Promise<JobLogReadResult> {
    const tail = await this.spawner.run(["tail", "-n", String(lines), path], { timeoutMs: 10_000 });
    if (tail.exitCode === 0) return { kind: "available", text: tail.stdout };
    if (/no such file or directory/i.test(tail.stderr)) return { kind: "missing" };
    return {
      kind: "failed",
      error: new Error(`tail job stdout failed (exit ${tail.exitCode}): ${tail.stderr.trim()}`),
    };
  }

  private unwrapLogRead(result: JobLogReadResult): string {
    if (result.kind === "available") return result.text;
    if (result.kind === "missing") throw new JobLogUnavailableError();
    throw result.error;
  }

  async confirmStopped(schedulerJobId: string): Promise<boolean> {
    const result = await this.status(schedulerJobId);
    return isTerminalSchedulerStatus(result.status);
  }

  async status(schedulerJobId: string): Promise<JobStatusResult> {
    const element = arrayElementId.exec(schedulerJobId);
    const { exitCode, stdout } = await this.spawner.run(
      ["squeue", ...(element ? ["--array"] : []), "--json", "-j", schedulerJobId],
      { timeoutMs: 10_000 },
    );

    if (exitCode !== 0 || !stdout.trim()) {
      return this.checkCompleted(schedulerJobId);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(stdout);
    } catch {
      return this.checkCompleted(schedulerJobId);
    }

    const data = parsed as {
      jobs?: Array<{
        job_id?: number | string;
        array_job_id?: unknown;
        array_task_id?: unknown;
        job_state?: unknown;
        exit_code?: { return_code?: unknown; signal?: unknown };
        nodes?: string;
        start_time?: unknown;
        state_reason?: string;
      }>;
    };
    const jobsArr = data.jobs ?? [];
    // Some Slurm builds' `squeue --json -j <id>` ignore the -j filter and return
    // every job, so we must select the requested one by job_id rather than take
    // jobs[0]. Compared as strings so the match is schema-agnostic (some builds
    // emit job_id as a string). Fall back to the sole entry when job_id is absent
    // (older format / a correctly-filtered single result).
    const matches = element
      ? jobsArr.filter(
          (j) =>
            slurmJsonNumber(j.array_job_id) === Number(element[1]) &&
            slurmJsonNumber(j.array_task_id) === Number(element[2]),
        )
      : jobsArr.filter((j) => j.job_id != null && String(j.job_id) === schedulerJobId);
    const job =
      matches.length === 1
        ? matches[0]
        : !element && jobsArr.length === 1 && jobsArr[0]?.job_id == null
          ? jobsArr[0]
          : undefined;
    if (!job) {
      if (
        element &&
        !matches.length &&
        jobsArr.some(
          (j) =>
            slurmJsonNumber(j.array_job_id) === Number(element[1]) &&
            slurmStateName(j.job_state) === "PENDING",
        )
      ) {
        // Some JSON plugins return the folded pending record even with --array.
        const expanded = await this.spawner.run(
          ["squeue", "--array", "--noheader", "-j", schedulerJobId, "--format=%i|%T"],
          { timeoutMs: 10_000 },
        );
        const rows = expanded.stdout
          .trim()
          .split("\n")
          .map((row) => row.trim())
          .filter((row) => row.startsWith(`${schedulerJobId}|`));
        if (expanded.exitCode === 0 && rows.length === 1 && rows[0] === `${schedulerJobId}|PENDING`)
          return { status: "queued" };
      }
      return this.checkCompleted(schedulerJobId);
    }

    const state = slurmStateName(job.job_state);
    const returnCode = slurmJsonNumber(job.exit_code?.return_code);
    const signal = slurmJsonNumber(job.exit_code?.signal);
    const result =
      state === "COMPLETED" && returnCode === undefined
        ? await this.checkCompleted(schedulerJobId)
        : mapSlurmState(state, returnCode === 0 && signal ? 128 + signal : returnCode);
    const node = typeof job.nodes === "string" && job.nodes.trim() ? job.nodes : undefined;
    const startedAt = slurmEpochToIso(job.start_time);
    const reason = job.state_reason && job.state_reason !== "None" ? job.state_reason : undefined;
    let accounting: JobStatusResult["accounting"];
    if (
      isTerminalSchedulerStatus(result.status) &&
      this.terminalStatusBackend === "sacct" &&
      !(state === "COMPLETED" && returnCode === undefined)
    ) {
      try {
        accounting = (await this.sacctStatus(schedulerJobId)).accounting;
      } catch {
        logger.debug("Scheduler accounting unavailable for terminal status");
      }
    }
    return {
      ...(accounting ? { accounting } : {}),
      ...result,
      ...(node ? { node } : {}),
      ...(startedAt ? { startedAt } : {}),
      ...(reason ? { reason } : {}),
    };
  }

  private async checkCompleted(schedulerJobId: string): Promise<JobStatusResult> {
    if (this.terminalStatusBackend === "scontrol") {
      return this.scontrolStatus(schedulerJobId);
    }
    return this.sacctStatus(schedulerJobId);
  }

  private async sacctStatus(schedulerJobId: string): Promise<JobStatusResult> {
    const { exitCode: sacctExitCode, stdout } = await this.spawner.run(
      [
        "sacct",
        ...(arrayElementId.test(schedulerJobId) ? ["--array"] : []),
        "-j",
        schedulerJobId,
        arrayElementId.test(schedulerJobId)
          ? "--format=State%64,ExitCode,JobID%64,ElapsedRaw,AllocCPUS,TotalCPU,Submit,Start,End"
          : "--format=State%64,ExitCode,JobIDRaw,ElapsedRaw,AllocCPUS,TotalCPU,Submit,Start,End",
        "--duplicates",
        "--noheader",
        "--parsable2",
      ],
      { timeoutMs: 10_000 },
    );
    if (sacctExitCode !== 0) {
      return this.scontrolStatus(schedulerJobId);
    }

    const rows = stdout
      .trim()
      .split("\n")
      .map((line) => line.split("|"));
    const matches = rows.filter((parts) => parts[2]?.trim() === schedulerJobId);
    if (matches.length !== 1) return this.scontrolStatus(schedulerJobId);
    const parts = matches[0];
    if (!parts) return this.scontrolStatus(schedulerJobId);
    const result = mapSlurmState(parts[0] ?? "", slurmExitCode(parts[1]));
    const submittedAt = accountingTimestamp(parts[6]);
    const startedAt = accountingTimestamp(parts[7]);
    const completedAt = accountingTimestamp(parts[8]);
    if (submittedAt) result.submittedAt = submittedAt;
    if (startedAt) result.startedAt = startedAt;
    if (completedAt) result.completedAt = completedAt;
    if (!isTerminalSchedulerStatus(result.status)) return result;
    const elapsedSeconds = accountingInteger(parts[3]);
    const cpuTimeMilliseconds = accountingDuration(parts[5], true);
    // Slurm can expose terminal allocation rows before step accounting has finished merging.
    for (const step of rows.filter((row) => row[2]?.trim().startsWith(`${schedulerJobId}.`))) {
      let state: JobStatusResult["status"];
      try {
        state = mapSlurmState(step[0] ?? "", 0).status;
      } catch {
        return result;
      }
      const stepElapsed = accountingInteger(step[3]);
      const stepCpu = accountingDuration(step[5], true);
      if (
        !isTerminalSchedulerStatus(state) ||
        (elapsedSeconds !== undefined &&
          stepElapsed !== undefined &&
          BigInt(stepElapsed) > BigInt(elapsedSeconds)) ||
        (cpuTimeMilliseconds !== undefined &&
          stepCpu !== undefined &&
          BigInt(stepCpu) > BigInt(cpuTimeMilliseconds))
      )
        return result;
    }
    const accounting = schedulerAccounting("slurm-sacct", schedulerJobId, {
      elapsedMilliseconds:
        elapsedSeconds === undefined
          ? undefined
          : accountingInteger((BigInt(elapsedSeconds) * 1000n).toString()),
      allocatedCpus: accountingInteger(parts[4]),
      cpuTimeMilliseconds,
    });
    return { ...result, ...(accounting ? { accounting } : {}) };
  }

  private async scontrolStatus(schedulerJobId: string): Promise<JobStatusResult> {
    const { exitCode: spawnExit, stdout } = await this.spawner.run(
      ["scontrol", "show", "job", schedulerJobId],
      { timeoutMs: 10_000 },
    );
    if (spawnExit !== 0) throw new Error("Slurm job status is unavailable; retry reconciliation");
    const identifiers = [...stdout.matchAll(/\bJobId=([^\s]+)/g)];
    const id = arrayElementId.test(schedulerJobId)
      ? controllerElementId(stdout)
      : identifiers[0]?.[1];
    if (identifiers.length !== 1 || id !== schedulerJobId)
      throw new Error("Slurm job status identity is unavailable; retry reconciliation");
    const stateMatch = /\bJobState=(\w+)/.exec(stdout);
    if (!stateMatch) throw new Error("Slurm output did not contain JobState; retry reconciliation");
    const exitCodeMatch = /\bExitCode=(\d+:\d+)/.exec(stdout);
    return mapSlurmState(stateMatch[1] ?? "", slurmExitCode(exitCodeMatch?.[1]));
  }
}
