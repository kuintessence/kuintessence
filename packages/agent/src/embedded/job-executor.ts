import {
  createLogger,
  type QueueFailureCode,
  type SchedulerAccounting,
} from "@kuintessence/shared";
import type { Logger } from "pino";
import {
  cancelAndConfirmStopped,
  isTerminalSchedulerStatus,
  type JobSpec,
  type JobStatusResult,
  QueueValidationError,
  type SchedulerAdapter,
  SchedulerSubmissionError,
  SchedulerSubmissionUnknownError,
} from "../adapters/base";
import { queueFailureCode } from "../adapters/queue-inventory";
import {
  type ExpectedOutput,
  isRetryableOutputError,
  type OutputCollectionOptions,
} from "../output-collector";

import { type CompletedJobSnapshot, validateCompletionSnapshot } from "./job-snapshot";

const moduleLogger = createLogger("job-runner");
const STDOUT_CAPTURE_LINES = 200;
const STDOUT_DESCRIPTOR = "stdout";

type SubmissionAttempt =
  | {
      kind: "submitted";
      result: Awaited<ReturnType<SchedulerAdapter["submit"]>>;
    }
  | {
      kind: "interrupted";
      reason: "shutdown" | "user-cancel";
    };

export interface JobStatusReport {
  accounting?: SchedulerAccounting;
  schedulerStartedAt?: string;
  schedulerCompletedAt?: string;
  jobId: string;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  schedulerJobId?: string;
  exitCode?: number;
  message?: string;
  failureCode?: QueueFailureCode;
  /** Allocated node / node-list once the scheduler assigns one (Slurm `nodes`,
   *  PBS/Torque `exec_host`, K8s pod node). Surfaced in remote-mode job detail. */
  node?: string;
  /** Scheduler reason a job is pending/blocked (Slurm `state_reason`, PBS/Torque
   *  `comment`). Answers "why isn't it running yet" in remote-mode detail. */
  reason?: string;
  workingDir?: string;
  /** Text content of the job's expected output files, keyed by descriptor.
   *  Present only on a `completed` report; the Server extracts typed values from it. */
  collected?: Record<string, string>;
}

export interface JobRunnerDeps {
  adapter: SchedulerAdapter;
  pollIntervalMs?: number;
  /**
   * Hook called whenever job status changes.
   * Used to emit gRPC updates upstream.
   */
  onStatusUpdate: (report: JobStatusReport) => void | Promise<void>;
  /** Reads the job's expected output files into a descriptor→content map on
   *  completion. Injected (container-aware in production); omit to skip. */
  collectOutputs?: (
    outputs: ExpectedOutput[],
    workingDir: string,
    options?: OutputCollectionOptions,
  ) => Promise<Record<string, string>>;
  /** Ensures the job's working directory exists (container-aware `mkdir -p`)
   *  before submit, so `sbatch --chdir` and relative output collection work.
   *  Skipped for an empty workingDir. */
  ensureWorkingDir?: (path: string) => Promise<void>;
  /** For testability: allows tests to override Bun.sleep. */
  sleep?: (ms: number) => Promise<void>;
  logger?: Logger;
  onSchedulerSubmitted?: (
    spec: JobSpec,
    schedulerJobId: string,
    expectedOutputs: ExpectedOutput[],
    schedulerUid?: string,
  ) => void | Promise<void>;
  onSchedulerSubmitting?: (
    spec: JobSpec,
    expectedOutputs: ExpectedOutput[],
  ) => void | Promise<void>;
  /** True retains a durable submission for reconciliation instead of reporting failure/cleaning inputs. */
  onSubmissionUncertain?: (spec: JobSpec, error: unknown) => Promise<boolean>;
  /** Persist the scheduler's real completion before reading or releasing outputs. */
  onSchedulerCompleted?: (
    spec: JobSpec,
    schedulerJobId: string,
    expectedOutputs: ExpectedOutput[],
    result: JobStatusResult,
  ) => void | Promise<void>;
  onQueueValidationShadowRejection?: (failureCode: QueueFailureCode) => void | Promise<void>;
  onJobFinished?: (jobId: string) => void | Promise<void>;
  validateSandboxOutputs?: (
    spec: NonNullable<JobSpec["sandbox"]>,
    schedulerJobId: string,
  ) => Promise<Record<string, string>>;
}

/**
 * Manages a single dispatched job lifecycle:
 * submit → poll for status changes → emit transitions → stop when terminal.
 * Supports cooperative cancellation via cancel().
 */
export class JobRunner {
  private stopRequested = false;
  private userCancelRequested = false;
  private killRequested = false;
  private killed = false;
  private pendingKill: Promise<void> | undefined;
  private schedulerJobId: string | null = null;
  private schedulerUid: string | undefined;
  private federationDispatchEpoch: number | undefined;
  private jobId: string | null = null;
  private jobFinished = false;
  private schedulerTerminal = false;
  private wakePoll?: () => void;
  private terminalCheck?: PromiseWithResolvers<boolean>;
  private schedulerSubmissionStarted = false;
  private schedulerSubmissionSettled = false;
  private resolveSchedulerSubmission: (() => void) | undefined;
  private readonly schedulerSubmission = new Promise<void>((resolve) => {
    this.resolveSchedulerSubmission = resolve;
  });
  private logger: Logger;

  constructor(private deps: JobRunnerDeps) {
    this.logger = deps.logger ?? moduleLogger;
  }

  /**
   * Submit a job, then poll status until terminal or cancelled.
   * Emits status updates via onStatusUpdate on every status transition.
   * Returns the scheduler job id on success, or null if submission failed.
   */
  async run(spec: JobSpec, expectedOutputs: ExpectedOutput[] = []): Promise<string | null> {
    this.jobId = spec.jobId;
    this.federationDispatchEpoch = spec.federationDispatchEpoch;

    let attempt: SubmissionAttempt;
    try {
      attempt = await this.submitIfReady(spec, expectedOutputs);
    } catch (err) {
      if (this.stopRequested && !this.userCancelRequested) {
        this.markSchedulerSubmissionSettled();
        return null;
      }
      if (this.userCancelRequested && !this.schedulerSubmissionStarted) {
        await this.reportCancelledBeforeSubmission(spec);
        return null;
      }
      if (err instanceof SchedulerSubmissionUnknownError) {
        this.logger.warn(
          { jobId: spec.jobId },
          "Submission outcome unknown; retaining recovery intent",
        );
        this.markSchedulerSubmissionSettled();
        return null;
      }
      return this.reportSubmissionFailure(spec, err);
    }

    if (attempt.kind === "interrupted") {
      if (attempt.reason === "user-cancel") {
        await this.reportCancelledBeforeSubmission(spec);
      } else {
        this.markSchedulerSubmissionSettled();
      }
      return null;
    }

    const schedulerJobId = attempt.result.schedulerJobId;
    this.schedulerJobId = schedulerJobId;
    this.schedulerUid = attempt.result.schedulerUid;
    this.logger.info({ jobId: spec.jobId, schedulerJobId }, "Job submitted to scheduler");
    try {
      await this.deps.onSchedulerSubmitted?.(
        spec,
        schedulerJobId,
        expectedOutputs,
        this.schedulerUid,
      );
    } catch (err) {
      if (err instanceof SchedulerSubmissionUnknownError) {
        this.markSchedulerSubmissionSettled();
        return schedulerJobId;
      }
      return this.reportSubmissionFailure(spec, err);
    }
    let initialStatus: JobStatusReport["status"] | undefined;
    try {
      await this.deps.onStatusUpdate({
        jobId: spec.jobId,
        status: "queued",
        schedulerJobId,
        workingDir: spec.workingDir,
      });
      initialStatus = "queued";
    } catch (err) {
      this.logger.warn(
        { jobId: spec.jobId, err },
        "Submitted job status delivery failed; retaining recovery record and polling",
      );
    }

    try {
      if (this.killRequested) await this.killScheduler();
    } finally {
      this.markSchedulerSubmissionSettled();
    }

    await this.pollUntilTerminal(spec, schedulerJobId, expectedOutputs, initialStatus);
    return schedulerJobId;
  }

  private async submitIfReady(
    spec: JobSpec,
    expectedOutputs: ExpectedOutput[],
  ): Promise<SubmissionAttempt> {
    const { adapter, ensureWorkingDir } = this.deps;
    let interruption = this.submissionInterruption();
    if (interruption) return interruption;
    if (ensureWorkingDir && spec.workingDir && spec.sandbox?.runtimeKind !== "OCI") {
      await ensureWorkingDir(spec.workingDir);
    }
    interruption = this.submissionInterruption();
    if (interruption) return interruption;
    if (spec.sandbox?.runtimeKind === "OCI") {
      if (!adapter.stageSandboxInputs) {
        throw new Error("Kubernetes Sandbox managed PVC input stager is unavailable");
      }
      await adapter.stageSandboxInputs(spec.sandbox, spec.jobId);
    }
    interruption = this.submissionInterruption();
    if (interruption) return interruption;
    await this.validateQueueTarget(spec);
    interruption = this.submissionInterruption();
    if (interruption) return interruption;
    await this.deps.onSchedulerSubmitting?.(spec, expectedOutputs);
    interruption = this.submissionInterruption();
    if (interruption) return interruption;
    this.schedulerSubmissionStarted = true;
    return { kind: "submitted", result: await adapter.submit(spec) };
  }

  private submissionInterruption(): Extract<SubmissionAttempt, { kind: "interrupted" }> | null {
    if (this.userCancelRequested) return { kind: "interrupted", reason: "user-cancel" };
    if (this.stopRequested) return { kind: "interrupted", reason: "shutdown" };
    return null;
  }

  private async reportCancelledBeforeSubmission(spec: JobSpec): Promise<void> {
    try {
      await this.deps.onStatusUpdate({
        jobId: spec.jobId,
        status: "cancelled",
        workingDir: spec.workingDir,
      });
      await this.notifyJobFinished(spec.jobId);
    } finally {
      this.markSchedulerSubmissionSettled();
    }
  }

  private async reportSubmissionFailure(spec: JobSpec, err: unknown): Promise<null> {
    try {
      if (
        this.schedulerSubmissionStarted &&
        !(err instanceof SchedulerSubmissionError && this.schedulerJobId === null) &&
        ((await this.deps.onSubmissionUncertain?.(spec, err)) ||
          err instanceof SchedulerSubmissionUnknownError)
      )
        return null;
      this.logger.error({ jobId: spec.jobId, err }, "Job submission failed");
      await this.deps.onStatusUpdate({
        jobId: spec.jobId,
        status: "failed",
        message: err instanceof Error ? err.message : "submit failed",
        failureCode: queueFailureCode(err),
        workingDir: spec.workingDir,
      });
      await this.notifyJobFinished(spec.jobId);
    } finally {
      this.markSchedulerSubmissionSettled();
    }
    return null;
  }

  private markSchedulerSubmissionSettled(): void {
    if (this.schedulerSubmissionSettled) return;
    this.schedulerSubmissionSettled = true;
    this.resolveSchedulerSubmission?.();
  }

  private async validateQueueTarget(spec: JobSpec): Promise<void> {
    if (
      (spec.queueValidationMode !== "shadow" && spec.queueValidationMode !== "enforce") ||
      (spec.queueTargetMode !== "default" && spec.queueTargetMode !== "named")
    ) {
      return;
    }
    const validate = this.deps.adapter.validateQueueTarget;
    if (!validate) return;
    const result = await validate.call(this.deps.adapter, {
      targetMode: spec.queueTargetMode,
      ...(spec.queueName ? { queueName: spec.queueName } : {}),
    });
    if (result.accepted) return;
    this.logger.warn(
      { jobId: spec.jobId, failureCode: result.failureCode, mode: spec.queueValidationMode },
      "Scheduler queue validation rejected dispatch",
    );
    if (spec.queueValidationMode === "shadow") {
      try {
        await this.deps.onQueueValidationShadowRejection?.(result.failureCode);
      } catch (err) {
        this.logger.warn(
          { jobId: spec.jobId, failureCode: result.failureCode, err },
          "Failed to report scheduler queue validation shadow rejection",
        );
      }
      return;
    }
    if (spec.queueValidationMode === "enforce") {
      throw new QueueValidationError(result.failureCode);
    }
  }

  async resume(
    spec: JobSpec,
    schedulerJobId: string,
    expectedOutputs: ExpectedOutput[] = [],
    schedulerUid?: string,
    completionSnapshot?: CompletedJobSnapshot,
  ): Promise<string> {
    this.jobId = spec.jobId;
    this.schedulerJobId = schedulerJobId;
    this.schedulerUid = schedulerUid;
    this.federationDispatchEpoch = spec.federationDispatchEpoch;
    const completed =
      completionSnapshot === undefined
        ? undefined
        : validateCompletionSnapshot(completionSnapshot, spec, schedulerJobId, expectedOutputs)
            .result;
    if (!completed || spec.sandbox?.runtimeKind === "OCI")
      await this.deps.adapter.prepareResume?.(spec, schedulerJobId, schedulerUid);
    this.logger.info({ jobId: spec.jobId, schedulerJobId }, "Resuming scheduler job polling");
    await this.pollUntilTerminal(spec, schedulerJobId, expectedOutputs, undefined, completed);
    return schedulerJobId;
  }

  /** Wake the normal poll so completion still goes through output collection and durable reporting. */
  async checkSchedulerTerminal(schedulerJobId: string): Promise<boolean> {
    if (this.schedulerJobId !== schedulerJobId || this.shouldStopPolling()) return false;
    if (this.schedulerTerminal) return true;
    this.terminalCheck ??= Promise.withResolvers<boolean>();
    this.wakePoll?.();
    return this.terminalCheck.promise;
  }

  private async pollUntilTerminal(
    spec: JobSpec,
    schedulerJobId: string,
    expectedOutputs: ExpectedOutput[],
    initialStatus?: JobStatusReport["status"],
    completedResult?: JobStatusResult,
  ): Promise<void> {
    const { adapter, onStatusUpdate, pollIntervalMs = 10_000 } = this.deps;
    const sleep = this.deps.sleep ?? ((ms: number) => Bun.sleep(ms));
    let lastStatus = initialStatus;
    // Also track node/reason: a queued job's `reason` ("why isn't it running")
    // and a running job's `node` often change *without* a status transition, and
    // the Server should see those updates too — emit on any of the three changing.
    let lastNode: string | undefined;
    let lastReason: string | undefined;
    let terminal = false;

    // A short job can finish before the first regular scheduler poll.
    // Check once early, then keep the normal cadence for long-running jobs.
    let nextPollMs = completedResult ? 0 : Math.min(1000, pollIntervalMs);
    while (!this.shouldStopPolling()) {
      if (!this.terminalCheck) {
        const wake = Promise.withResolvers<void>();
        this.wakePoll = wake.resolve;
        await Promise.race([sleep(nextPollMs), wake.promise]);
        this.wakePoll = undefined;
      }
      nextPollMs = pollIntervalMs;
      if (this.shouldStopPolling()) {
        this.terminalCheck?.resolve(false);
        break;
      }

      const requestedBeforePoll = this.terminalCheck;
      let result: JobStatusResult;
      try {
        result = completedResult ?? (await adapter.status(schedulerJobId));
        this.schedulerTerminal = isTerminalSchedulerStatus(result.status);
      } catch (err) {
        this.logger.warn({ jobId: spec.jobId, err }, "Status poll failed; will retry");
        continue;
      } finally {
        // A nonterminal sample taken before a cancellation request may already
        // be stale. Leave that request pending for an immediate fresh poll.
        if (this.schedulerTerminal || requestedBeforePoll === this.terminalCheck) {
          this.terminalCheck?.resolve(this.schedulerTerminal);
          this.terminalCheck = undefined;
        }
      }

      if (!completedResult && result.status === "completed") {
        if (this.deps.onSchedulerCompleted) {
          await this.deps.onSchedulerCompleted(spec, schedulerJobId, expectedOutputs, result);
        } else {
          this.logger.debug(
            { jobId: spec.jobId },
            "No durable completion hook configured; retaining only the in-process result",
          );
        }
        // A configured durable hook must succeed before any output is read.
        completedResult = result;
      }
      if (this.shouldStopPolling()) break;

      const statusChanged = result.status !== lastStatus;
      if (statusChanged || result.node !== lastNode || result.reason !== lastReason) {
        lastStatus = result.status;
        lastNode = result.node;
        lastReason = result.reason;
        let reportStatus = result.status;
        let reportMessage = result.message;
        let collected: Record<string, string> | undefined;
        if (statusChanged && result.status === "completed") {
          try {
            if (spec.restrictedNoEgress) {
              collected = undefined;
            } else if (spec.sandbox) {
              if (!this.deps.validateSandboxOutputs) {
                throw new Error("Sandbox output validator is unavailable");
              }
              const sandboxFacts = await this.deps.validateSandboxOutputs(
                spec.sandbox,
                schedulerJobId,
              );
              collected = { ...(collected ?? {}), ...sandboxFacts };
            }
            if (!spec.restrictedNoEgress) {
              collected = {
                ...(collected ?? {}),
                ...(await this.collectTerminalOutputs(
                  expectedOutputs,
                  spec.workingDir,
                  schedulerJobId,
                  spec.jobId,
                  !spec.sandbox,
                )),
              };
            }
          } catch (err) {
            if (!spec.sandbox && isRetryableOutputError(err)) {
              this.logger.warn(
                { jobId: spec.jobId, err },
                "Scheduler job completed; retaining outputs and retrying collection",
              );
              lastStatus = undefined;
              continue;
            }
            const message = err instanceof Error ? err.message : "output collection failed";
            this.logger.error({ jobId: spec.jobId, err }, "Output collection failed");
            reportStatus = "failed";
            reportMessage = `output collection failed: ${message}`;
          }
        }
        await onStatusUpdate({
          jobId: spec.jobId,
          status: reportStatus,
          schedulerJobId,
          exitCode: result.exitCode,
          message: reportMessage,
          node: result.node,
          reason: result.reason,
          ...(result.startedAt ? { schedulerStartedAt: result.startedAt } : {}),
          ...(result.completedAt ? { schedulerCompletedAt: result.completedAt } : {}),
          ...(result.accounting ? { accounting: result.accounting } : {}),
          collected,
          workingDir: spec.workingDir,
        });
      }

      if (this.schedulerTerminal) {
        terminal = true;
        break;
      }
    }

    if (!terminal && this.userCancelRequested) {
      await this.killScheduler();
      terminal = this.killed;
    }
    if (terminal) {
      await this.notifyJobFinished(spec.jobId);
      await adapter.releaseJob?.(schedulerJobId);
    }
  }

  private async collectTerminalOutputs(
    expectedOutputs: ExpectedOutput[],
    workingDir: string,
    schedulerJobId: string,
    jobId: string,
    retryTransientIO: boolean,
  ): Promise<Record<string, string>> {
    const collected =
      this.deps.collectOutputs && expectedOutputs.length > 0
        ? await this.deps.collectOutputs(expectedOutputs, workingDir, { retryTransientIO })
        : {};
    if (!this.deps.adapter.getJobLogs || STDOUT_DESCRIPTOR in collected) {
      return collected;
    }
    try {
      collected[STDOUT_DESCRIPTOR] = await this.deps.adapter.getJobLogs(
        schedulerJobId,
        STDOUT_CAPTURE_LINES,
        jobId,
      );
    } catch (err) {
      if (retryTransientIO && isRetryableOutputError(err)) throw err;
      this.logger.warn(
        { schedulerJobId, err },
        "Failed to capture job stdout for value extraction",
      );
    }
    return collected;
  }

  /**
   * Signal the polling loop to stop WITHOUT killing the cluster job. Idempotent.
   * Used on agent shutdown (`stop()`): the scheduler job keeps running and the
   * agent re-attaches to it on reconnect.
   */
  cancel(): void {
    this.stopRequested = true;
  }

  /**
   * User-initiated cancel: stop polling AND kill the cluster job (scancel/qdel).
   * Concurrent requests share one stop check; an unconfirmed stop remains retryable.
   */
  async cancelAndKill(): Promise<void> {
    this.userCancelRequested = true;
    this.killRequested = true;
    await this.killScheduler();
    this.wakePoll?.();
  }

  private shouldStopPolling(): boolean {
    return this.stopRequested || this.userCancelRequested;
  }

  async waitForPendingCancellation(): Promise<void> {
    if (!this.killRequested || this.killed) return;
    if (!this.schedulerSubmissionSettled) await this.schedulerSubmission;
    if (this.schedulerSubmissionStarted && !this.schedulerJobId)
      throw new Error("Scheduler submission outcome is unknown; cancellation remains pending");
    await this.killScheduler();
  }

  private async killScheduler(): Promise<void> {
    if (this.killed || !this.schedulerJobId) return;
    if (this.pendingKill) return this.pendingKill;
    const schedulerJobId = this.schedulerJobId;
    const kill = async () => {
      await cancelAndConfirmStopped(
        this.deps.adapter,
        schedulerJobId,
        this.jobId && (this.schedulerUid || this.federationDispatchEpoch !== undefined)
          ? {
              jobId: this.jobId,
              schedulerUid: this.schedulerUid,
              federationDispatchEpoch: this.federationDispatchEpoch,
            }
          : undefined,
      );
      this.killed = true;
      this.logger.info({ jobId: this.jobId, schedulerJobId }, "Scheduler job stop confirmed");
    };
    this.pendingKill = kill().finally(() => {
      this.pendingKill = undefined;
    });
    return this.pendingKill;
  }

  private async notifyJobFinished(jobId: string): Promise<void> {
    if (this.jobFinished) return;
    this.jobFinished = true;
    await this.deps.onJobFinished?.(jobId);
  }
}

export { JobRunner as JobExecutor };
