import {
  agentInstalledSoftware,
  agentSoftware,
  jobDispatchOutbox,
  jobs,
  type PgDb,
  softwareOperations,
  usageQuotas,
  workflowExecutionJobs,
} from "@kuintessence/db";
import type {
  JobSubmit,
  LicensedMaterialRequest,
  PlacementPreferenceRejection,
  PlacementTrace,
  RoleName,
  SandboxSignedManifest,
  SoftwareAvailabilityRequest,
  SpackExecution,
} from "@kuintessence/shared";
import { createLogger, WorkflowExecutionInterrupted } from "@kuintessence/shared";
import type { FederationExecutionTarget } from "@kuintessence/shared/federation";
import { and, eq, inArray, or } from "drizzle-orm";
import { resolveFederationTargets } from "../federation/execution-targets";
import type { AgentSessions } from "../grpc/agent-sessions";
import type { AgentDispatcher, JobCancellationOutbox } from "../grpc/dispatcher";
import type { JobDispatchOutbox } from "../grpc/job-dispatch-outbox";
import type { PreferenceService } from "../preferences/preference-service";
import { deriveDataSites } from "../scheduler/data-locality";
import { AutoFilter } from "../scheduler/filters/auto";
import { BillingFilter } from "../scheduler/filters/billing";
import {
  ComputeHealthFilter,
  type ComputeHealthFilterOptions,
} from "../scheduler/filters/compute-health";
import { InstallRightsFilter } from "../scheduler/filters/install-rights";
import { LoadFilter } from "../scheduler/filters/load";
import { ManualFilter } from "../scheduler/filters/manual";
import { PermissionFilter } from "../scheduler/filters/permission";
import { QueueFilter } from "../scheduler/filters/queue";
import { SoftwareFilter, softwareAvailabilityKey } from "../scheduler/filters/software";
import { UrgencyFilter } from "../scheduler/filters/urgency";
import { runPlacementWithTrace } from "../scheduler/placement-trace";
import type { AgentRow, FilterStage, RejectionTrace } from "../scheduler/types";
import type { SoftwareOperationService } from "../software-governance/operation-service";
import {
  SoftwareInstallationWaitError,
  waitForSoftwareInstallation,
} from "../software-governance/wait-for-installation";
import type { LeasedWorkflowJournal } from "../workflow/execution-journal";
import type { AgentManager } from "./agent-manager";
import type { ResolvedDataDelivery, RestrictedSandboxDeliveryBinding } from "./data-delivery";
import type { DataPrerequisitePlacementGate, DataRequirement } from "./data-prerequisite";
import type { JobService } from "./job-service";
import type { QueueDispatchTarget, QueueRegistryService, QueueSelection } from "./queue-registry";
import type { SoftwareAvailabilityService } from "./software-availability";

const logger = createLogger("placement-orchestrator");

/**
 * Stages a placed job's input files onto the selected agent before dispatch.
 * Implemented (in index.ts) by reusing the FileTransferRequest cloud_to_cluster
 * subsystem; injected via setInputStager so the orchestrator stays decoupled
 * from NetDrive (which is built later and only when NETDRIVE_ENABLED).
 */
export type InputStager = (args: {
  jobId: string;
  workflowRunId?: string;
  agentId: string;
  actorUserId: string;
  workingDir: string;
  files: { fileMetadataId: string; stagePath: string }[];
}) => Promise<void>;

export type InputUrlResolver = (args: {
  jobId: string;
  workflowRunId?: string;
  actorUserId: string;
  federation?: boolean;
  files: { fileMetadataId: string; stagePath: string }[];
}) => Promise<DispatchInputStaging[]>;

export type DispatchInputStaging = {
  totalBytes?: number;
  expectedSha256?: string;
  fileMetadataId: string;
  stagePath: string;
  sourceUrl?: string;
  deliveryLeaseId?: string;
  deliveryLeaseExpiresAtUnixMs?: number;

  expectedSizeBytes?: number;
  netdriveInput?: boolean;
  localDataSource?: { locationId: string; managedRootId: string; relativePath: string };
};

export interface PlaceAndDispatchInput {
  forEachGroup?: string;
  jobId: string;
  workflowRunId?: string;
  executionLease?: LeasedWorkflowJournal;
  federationTargets?: readonly FederationExecutionTarget[];
  job: JobSubmit;
  /** The durable invocation retains this intent; the Job command remains fail-closed. */
  spackExecution?: SpackExecution;
  userId: string;
  userRole: RoleName;
  orgId: string | null;
  preferredAgentIds?: string[];
  restrictedNoEgress?: boolean;
  sandboxExecution?: {
    runtimeDigests: Partial<Record<"OCI" | "SIF", string>>;
    build(input: {
      agentId: string;
      schedulerType: string;
      providerOrgId: string | null;
      clusterId: string | null;
      queueName?: string;
      qos?: string;
    }): Promise<SandboxSignedManifest>;
  };
}

export interface PlaceAndDispatchResult {
  selectedAgentId: string | null;
  rejections: RejectionTrace[];
  /** True only when an agent was selected AND the DispatchJob reached a live
   *  channel. The workflow runner uses this to fail the job's awaitCompletion rather
   *  than hang when the job will never run (no agent / closed channel). */
  dispatched: boolean;
  /** Authorized envelope is committed and awaiting Agent delivery/receipt. */
  pendingDelivery?: boolean;
  /** full per-stage trace persisted on the job. */
  trace?: PlacementTrace;
}

export interface LicensedMaterialDispatchMount extends LicensedMaterialRequest {
  expectedFingerprint: string;
  mappingId?: string;
  assetId?: string;
}

const restrictedIsolationReason =
  "Restricted no-egress jobs require an Agent advertising trusted restricted-data isolation";

export function restrictToIsolatedAgents<T extends { restrictedDataIsolation: boolean }>(
  candidates: T[],
  restrictedNoEgress: boolean,
): T[] {
  return restrictedNoEgress
    ? candidates.filter((candidate) => candidate.restrictedDataIsolation)
    : candidates;
}

function preflightRejectionTrace(
  stage: string,
  candidates: AgentRow[],
  reason: string,
): PlacementTrace {
  return {
    generatedAt: new Date().toISOString(),
    preview: false,
    candidateCount: candidates.length,
    stages: [
      {
        name: stage,
        inputCount: candidates.length,
        passed: [],
        rejected: candidates.map((agent) => ({
          agent: {
            agentId: agent.agentId,
            siteName: agent.siteName,
            schedulerType: agent.schedulerType,
            schedulerVersion: agent.schedulerVersion,
          },
          reason,
        })),
      },
    ],
    finalDecision: null,
  };
}

function withPreferredQueueRejections(
  trace: PlacementTrace,
  rejections: PlacementPreferenceRejection[],
): PlacementTrace {
  return rejections.length > 0 ? { ...trace, softPreferenceRejections: rejections } : trace;
}

export function assertSandboxDataDeliveryMode(
  restrictedNoEgress: boolean,
  dataDeliveryCount: number,
): void {
  if (dataDeliveryCount > 0 && !restrictedNoEgress) {
    throw new Error("Sandbox Data Market delivery requires restricted no-egress signed mounts");
  }
}

/**
 * Orchestrates the post-submit flow: load candidates, run the placement
 * pipeline, assign the winner to the job, and push a dispatch message over gRPC.
 *
 * If no agent is selected the job remains in "pending" status and the caller
 * receives the rejection traces so they can surface them in the API response.
 */
export class PlacementOrchestrator {
  constructor(
    private deps: {
      agentManager: AgentManager;
      jobService: JobService;
      preferenceService: PreferenceService;
      dispatcher: AgentDispatcher;
      sessions?: Pick<AgentSessions, "live">;
      dispatchOutbox?: Pick<JobDispatchOutbox, "enqueue">;
      jobCancellations?: Pick<JobCancellationOutbox, "enqueue" | "redeliver">;
      queueRegistry?: QueueRegistryService;
      computeHealth?: ComputeHealthFilterOptions;
      db?: PgDb;
      softwareAvailability?: Pick<SoftwareAvailabilityService, "resolve">;
      softwareOperations?: Pick<SoftwareOperationService, "requestInstallForJob" | "getOperation">;
      softwareInstallTimeoutMs?: number;
      dataPrerequisites?: DataPrerequisitePlacementGate;
      loadPersistedDataPrerequisites?: (jobId: string) => Promise<DataRequirement[]>;
      resolveLicensedMaterials?: (input: {
        requests: LicensedMaterialRequest[];
        providerOrgId: string | null;
        agentId: string;
        consumerEntitlementSubjectIds: string[];
      }) => Promise<LicensedMaterialDispatchMount[]>;
    },
  ) {}

  private inputStager?: InputStager;
  private inputUrlResolver?: InputUrlResolver;
  private dataDeliveryResolver?: (input: {
    jobId: string;
    actorUserId: string;
    orgId: string | null;
    agentId: string;
  }) => Promise<ResolvedDataDelivery[]>;
  private restrictedSandboxDeliveryBinder?: (
    manifest: SandboxSignedManifest,
    deliveries: readonly ResolvedDataDelivery[],
  ) => RestrictedSandboxDeliveryBinding;

  /** Wire the input-file stager once NetDrive is available (index.ts). */
  setInputStager(stager: InputStager | undefined): void {
    this.inputStager = stager;
  }

  setInputUrlResolver(resolver: InputUrlResolver | undefined): void {
    this.inputUrlResolver = resolver;
  }

  setDataDeliveryResolver(
    resolver:
      | ((input: {
          jobId: string;
          actorUserId: string;
          orgId: string | null;
          agentId: string;
        }) => Promise<ResolvedDataDelivery[]>)
      | undefined,
  ): void {
    this.dataDeliveryResolver = resolver;
  }

  setRestrictedSandboxDeliveryBinder(
    binder:
      | ((
          manifest: SandboxSignedManifest,
          deliveries: readonly ResolvedDataDelivery[],
        ) => RestrictedSandboxDeliveryBinding)
      | undefined,
  ): void {
    this.restrictedSandboxDeliveryBinder = binder;
  }

  /**
   * Push a cancel to the agent running a job so it kills the scheduler job
   * (scancel/qdel). The server already marks the job cancelled in the DB; this is
   * the propagation that actually frees the cluster allocation (tbd #11).
   * Returns whether the message was queued (false if the agent isn't connected).
   */
  async cancelJob(agentId: string, jobId: string, revokedEpoch = 0): Promise<void> {
    if (this.deps.jobCancellations) {
      await this.deps.jobCancellations.enqueue(agentId, jobId, revokedEpoch);
      await this.deps.jobCancellations.redeliver(agentId);
      return;
    }
    this.deps.dispatcher.pushCancelJob(agentId, jobId, revokedEpoch);
  }

  async validateSchedulingIntent(input: {
    job: JobSubmit;
    userId: string;
    userRole: RoleName;
    orgId: string | null;
  }): Promise<{
    queueSelection: QueueSelection | null;
    preferredQueueSelections: QueueSelection[];
    preferredQueueRejections: PlacementPreferenceRejection[];
  }> {
    const ctx = {
      role: input.userRole,
      orgId: input.orgId,
      userId: input.userId,
    };
    const queueSelection =
      (await this.deps.queueRegistry?.resolveForSubmit(
        input.job.schedulingStrategy?.queueId,
        ctx,
      )) ?? null;
    const preferred = this.deps.queueRegistry
      ? await this.deps.queueRegistry.inspectPreferredForSubmit(
          input.job.schedulingStrategy?.preferredQueueIds,
          ctx,
        )
      : { selections: [], rejections: [] };
    return {
      queueSelection,
      preferredQueueSelections: preferred.selections,
      preferredQueueRejections: preferred.rejections,
    };
  }

  private async withDerivedDataSites(
    job: JobSubmit,
    userId: string,
    orgId: string | null,
  ): Promise<JobSubmit> {
    if (!this.deps.db) return job;
    if (job.requires?.locality?.dataSites !== undefined) return job;
    const fileIds = [
      ...(job.inputStaging ?? []).map((file) => file.fileMetadataId),
      ...Object.values(job.dataInputs ?? {}).flatMap((input) =>
        input.source === "netdrive" ? [input.fileMetadataId] : [],
      ),
    ];
    // A missing locality observation may not block submission.
    try {
      const dataSites = await deriveDataSites(this.deps.db, fileIds, userId, orgId);
      if (dataSites.length === 0) return job;
      return { ...job, requires: { ...job.requires, locality: { dataSites } } };
    } catch (err) {
      logger.warn({ err }, "data-locality derivation failed; placing without locality hint");
      return job;
    }
  }

  async placeAndDispatch(input: PlaceAndDispatchInput): Promise<PlaceAndDispatchResult> {
    const {
      jobId,
      workflowRunId,
      job: requestedJob,
      userId,
      userRole,
      orgId,
      sandboxExecution,
      preferredAgentIds,
      restrictedNoEgress = false,
    } = input;

    const durable = await this.durablePreparation(input);
    if (
      durable &&
      (durable.enqueued || ["completed", "failed", "cancelled"].includes(durable.job.status))
    )
      return {
        selectedAgentId: durable.job.agentId,
        dispatched: !durable.enqueued,
        pendingDelivery: durable.enqueued,
        rejections: [],
      };
    const resume = durable?.job.agentId ? durable.job : undefined;
    if (resume && (resume.status !== "queued" || resume.revokedEpoch >= resume.dispatchEpoch))
      throw new WorkflowExecutionInterrupted("Assigned Job cannot resume dispatch preparation", {
        retryable: false,
      });
    const job = resume
      ? {
          ...requestedJob,
          softwareRequirements: requestedJob.softwareRequirements?.map((item) => ({
            ...item,
            installable: false,
          })),
        }
      : requestedJob;
    const fixedAgentId = resume?.agentId ?? durable?.installationAgentId;
    if (input.federationTargets && (!this.deps.db || !this.deps.queueRegistry))
      throw new WorkflowExecutionInterrupted("Federation target authorization is unavailable", {
        retryable: false,
      });
    const scoped =
      input.federationTargets && this.deps.db && this.deps.queueRegistry
        ? await resolveFederationTargets(
            this.deps.db,
            this.deps.queueRegistry,
            input.federationTargets,
            { role: userRole, orgId, userId },
          )
        : undefined;
    if (scoped && scoped.selections.length === 0)
      throw new WorkflowExecutionInterrupted("No approved federation queue is currently eligible");
    if (
      scoped &&
      job.schedulingStrategy?.queueId &&
      !scoped.selections.some((queue) => queue.queueId === job.schedulingStrategy?.queueId)
    )
      throw new WorkflowExecutionInterrupted(
        "Requested queue is outside the federation authorization",
        { retryable: false },
      );
    const onlineCandidates = await this.deps.agentManager.listOnline();
    const sessions = await this.deps.sessions?.live();
    const liveCandidates = onlineCandidates.filter(
      (agent) =>
        (sessions ? sessions.has(agent.agentId) : this.deps.dispatcher.isOnline(agent.agentId)) &&
        (!job.resources.schedulerLimits ||
          (sessions
            ? sessions.get(agent.agentId)?.schedulerLimits
            : this.deps.dispatcher.getChannel(agent.agentId)?.jobSchedulerLimits) === true) &&
        (!scoped || scoped.selections.some((queue) => queue.agentId === agent.agentId)) &&
        (!fixedAgentId || agent.agentId === fixedAgentId),
    );
    if (fixedAgentId && liveCandidates.length === 0)
      throw new WorkflowExecutionInterrupted(
        "Original Agent is unavailable for preparation recovery",
      );
    let candidates = sandboxExecution
      ? liveCandidates.filter((agent) => {
          if (agent.sandboxReadiness !== "ready") return false;
          const kind = agent.schedulerType === "kubernetes" ? "OCI" : "SIF";
          const requiredDigest = sandboxExecution.runtimeDigests[kind];
          if (!requiredDigest) return false;
          return agent.sandboxRuntimeCache.some(
            (runtime) =>
              runtime.kind === kind &&
              runtime.digest === requiredDigest &&
              runtime.signatureVerified === true,
          );
        })
      : liveCandidates;
    if (input.spackExecution?.pin) {
      candidates = candidates.filter((agent) =>
        sessions
          ? sessions.get(agent.agentId)?.pinnedSpack
          : this.deps.dispatcher.supportsPinnedSpack(agent.agentId),
      );
      if (candidates.length === 0 && liveCandidates.length > 0) {
        const reason =
          "Pinned Spack execution requires a verified Agent with spack_pinned_execution_v1";
        const trace = preflightRejectionTrace("spack-execution-pin", liveCandidates, reason);
        await this.deps.jobService.setPlacementTrace(jobId, trace, input.executionLease);
        await this.failPreparation(input, reason);
        return {
          selectedAgentId: null,
          dispatched: false,
          trace,
          rejections: liveCandidates.map((agent) => ({
            stage: "spack-execution-pin",
            agentId: agent.agentId,
            reason,
          })),
        };
      }
    }
    if (restrictedNoEgress) {
      candidates = restrictToIsolatedAgents(candidates, true);
      if (candidates.length === 0) {
        const reason = restrictedIsolationReason;
        const trace = preflightRejectionTrace("restricted-data-isolation", liveCandidates, reason);
        try {
          await this.deps.jobService.setPlacementTrace(jobId, trace, input.executionLease);
        } catch (error) {
          logger.warn({ error, jobId }, "Failed to persist restricted isolation rejection trace");
        }
        await this.failPreparation(input, reason);
        return {
          selectedAgentId: null,
          rejections: liveCandidates.map((agent) => ({
            stage: "restricted-data-isolation",
            agentId: agent.agentId,
            reason,
          })),
          dispatched: false,
          trace,
        };
      }
    }
    const dataRequirements = this.deps.loadPersistedDataPrerequisites
      ? await this.deps.loadPersistedDataPrerequisites(jobId)
      : dataRequirementsFromJob(job);
    if (this.deps.dataPrerequisites && dataRequirements.length > 0) {
      try {
        const plan = await this.deps.dataPrerequisites.prepare({
          actorUserId: userId,
          orgId,
          requirements: dataRequirements,
          candidateAgentIds: candidates.map((candidate) => candidate.agentId),
        });
        const eligible = new Set(plan.eligibleAgentIds);
        candidates = candidates.filter((candidate) => eligible.has(candidate.agentId));
      } catch (err) {
        const reason = `Data prerequisites block placement: ${errorMessage(err)}`;
        await this.failPreparation(input, reason);
        return {
          selectedAgentId: null,
          rejections: [{ stage: "data-prerequisite", agentId: "", reason }],
          dispatched: false,
        };
      }
    }
    if (candidates.length === 0) {
      if (sandboxExecution && liveCandidates.length > 0) {
        const reason = "No live Agent satisfies the Sandbox capability and signed runtime cache";
        await this.failPreparation(input, reason);
        return {
          selectedAgentId: null,
          rejections: liveCandidates.map((agent) => ({
            stage: "sandbox-capability",
            agentId: agent.agentId,
            reason,
          })),
          dispatched: false,
        };
      }
      if (onlineCandidates.length > 0) {
        logger.warn({ jobId }, "Online agents have no live Server channel; marking job failed");
        await this.failPreparation(
          input,
          "No live agent channel is available for this job. Wait for the agent to reconnect and retry.",
        );
        return { selectedAgentId: null, rejections: [], dispatched: false };
      }
      logger.warn({ jobId }, "No online agents — job remains pending");
      return { selectedAgentId: null, rejections: [], dispatched: false };
    }

    const preferences = await this.deps.preferenceService.resolveEffective(orgId, userId);
    const agentCostRates = await this.deps.preferenceService.resolveAgentCostRates(
      candidates.map((candidate) => candidate.agentId),
      preferences.costRates,
    );
    const schedulingIntent = scoped
      ? {
          queueSelection:
            scoped.selections.find((queue) => queue.queueId === job.schedulingStrategy?.queueId) ??
            null,
          preferredQueueSelections: scoped.selections,
          preferredQueueRejections: scoped.rejections,
        }
      : await this.validateSchedulingIntent({ job, userId, userRole, orgId });

    const placedJob = await this.withDerivedDataSites(job, userId, orgId);

    // Load data needed by the real filter implementations
    const agentIds = candidates.map((a) => a.agentId);
    const agentSoftwareMap = await this.loadAgentSoftware(agentIds);
    const softwareAvailability = await this.loadSoftwareAvailability(placedJob, agentIds, {
      userId,
      userRole,
      orgId,
    });
    const quotaMap = await this.loadQuotas(userId, orgId);
    const activeJobsByAgent = await this.loadActiveJobsByAgent(agentIds);
    const autoQueueRejections = scoped
      ? new Map<string, string>()
      : await this.loadAutoQueueRejections(candidates);

    const sink = new Map<string, number>();
    const stages = this.buildStages(
      sink,
      agentSoftwareMap,
      softwareAvailability,
      quotaMap,
      activeJobsByAgent,
      autoQueueRejections,
    );

    // run the trace path (collect every stage's outcome) so we
    // can persist a complete audit trail on the job. The trace's
    // `finalDecision` is the canonical winner; we still derive a flat
    // `rejections` array from it for the existing /api/jobs response shape
    // so legacy consumers don't break.
    const trace = withPreferredQueueRejections(
      await runPlacementWithTrace({
        candidates,
        context: {
          job: placedJob,
          preferences,
          agentCostRates,
          userRole,
          userId,
          orgId,
          queueSelection: schedulingIntent.queueSelection,
          preferredQueueSelections: schedulingIntent.preferredQueueSelections,
          ...(preferredAgentIds && preferredAgentIds.length > 0 ? { preferredAgentIds } : {}),
        },
        stages,
        scoreSink: sink,
        preview: false,
      }),
      schedulingIntent.preferredQueueRejections,
    );

    const rejections: RejectionTrace[] = trace.stages.flatMap((stage) =>
      stage.rejected.map((r) => ({
        stage: stage.name,
        agentId: r.agent.agentId,
        reason: r.reason,
      })),
    );

    if (!trace.finalDecision) {
      if (durable?.installationAgentId)
        throw new WorkflowExecutionInterrupted(
          "Original software installation target is not currently eligible",
        );
      logger.info({ jobId, rejections: rejections.length }, "Placement found no eligible agent");
      // Preserve rejection traces so callers can explain why no target was selected.
      try {
        await this.deps.jobService.setPlacementTrace(jobId, trace, input.executionLease);
      } catch (err) {
        logger.warn({ jobId, err }, "Failed to persist placement trace for unplaced job");
      }
      await this.failPreparation(
        input,
        "No eligible agent found for this job. Open the placement tab for rejection details.",
      );
      return { selectedAgentId: null, rejections, dispatched: false, trace };
    }

    const agentId = trace.finalDecision.agentId;
    const selectedAgent = candidates.find((candidate) => candidate.agentId === agentId);
    if (!selectedAgent) {
      throw new Error(`Placement selected unknown agent ${agentId}`);
    }
    const selectedQueue =
      schedulingIntent.queueSelection ??
      schedulingIntent.preferredQueueSelections.find(
        (queue) =>
          queue.agentId === agentId && queue.schedulerType === trace.finalDecision?.schedulerType,
      );
    if (scoped && !selectedQueue)
      throw new WorkflowExecutionInterrupted("Federation target has no approved queue", {
        retryable: false,
      });
    try {
      await this.deps.jobService.setPlacementTrace(jobId, trace, input.executionLease);
    } catch (err) {
      logger.warn({ jobId, err }, "Failed to persist placement trace");
    }
    if (!resume && (await this.installMissingSoftware(input, agentId))) {
      return this.placeAndDispatch({
        ...input,
        job: {
          ...input.job,
          softwareRequirements: input.job.softwareRequirements?.map((req) => ({
            ...req,
            installable: false,
          })),
        },
      });
    }
    let dispatchQueue: QueueDispatchTarget | QueueSelection | undefined = selectedQueue;
    try {
      dispatchQueue ??= await this.deps.queueRegistry?.resolveAutoTarget(
        agentId,
        selectedAgent.schedulerType,
      );
    } catch (error) {
      const reason = `Queue validation blocks dispatch: ${errorMessage(error)}`;
      await this.failPreparation(input, reason);
      return { selectedAgentId: null, rejections, dispatched: false, trace };
    }
    const queueTargetMode = dispatchQueue?.targetMode ?? "default";
    if (
      resume &&
      (resume.agentId !== agentId ||
        (scoped && resume.queueId !== selectedQueue?.queueId) ||
        resume.providerOrgId !== selectedAgent.providerOrgId ||
        resume.queueTargetMode !== queueTargetMode ||
        resume.schedulerQueueName !==
          (dispatchQueue?.resolvedQueueName ?? dispatchQueue?.queueName ?? null))
    )
      throw new WorkflowExecutionInterrupted(
        "Assigned Job target changed during preparation recovery",
        { retryable: false },
      );
    const assigned =
      resume ??
      (await this.deps.jobService.assignToAgent(
        jobId,
        agentId,
        selectedAgent.providerOrgId,
        {
          ...(scoped && selectedQueue ? { queueId: selectedQueue.queueId } : {}),
          targetMode: queueTargetMode,
          schedulerQueueName: dispatchQueue?.resolvedQueueName ?? dispatchQueue?.queueName ?? null,
          observedAt: dispatchQueue?.queueObservedAt ?? null,
        },
        input.executionLease,
      ));

    let licensedMaterialMounts: LicensedMaterialDispatchMount[] = [];
    if (this.deps.dataPrerequisites && dataRequirements.length > 0) {
      try {
        await this.deps.dataPrerequisites.verifyBeforeDispatch({
          actorUserId: userId,
          orgId,
          requirements: dataRequirements,
          agentId,
        });
      } catch (err) {
        const reason = `Data prerequisites block dispatch: ${errorMessage(err)}`;
        await this.failPreparation(input, reason, agentId);
        return { selectedAgentId: agentId, rejections, dispatched: false, trace };
      }
    }
    if ((job.licensedMaterials?.length ?? 0) > 0) {
      if (!this.deps.resolveLicensedMaterials) {
        const reason = "Licensed material resolution is unavailable";
        await this.failPreparation(input, reason, agentId);
        return { selectedAgentId: agentId, rejections, dispatched: false, trace };
      }
      try {
        licensedMaterialMounts = await this.deps.resolveLicensedMaterials({
          requests: job.licensedMaterials ?? [],
          providerOrgId: selectedAgent.providerOrgId,
          agentId,
          consumerEntitlementSubjectIds: [userId, ...(orgId ? [orgId] : [])],
        });
      } catch (error) {
        const reason = `Licensed material prerequisites block dispatch: ${errorMessage(error)}`;
        await this.failPreparation(input, reason, agentId);
        return { selectedAgentId: agentId, rejections, dispatched: false, trace };
      }
    }
    let dataDeliveries: ResolvedDataDelivery[] = [];
    if (dataRequirements.length > 0) {
      if (!this.dataDeliveryResolver) {
        const reason = "Data Market delivery resolver is unavailable";
        await this.failPreparation(input, reason, agentId);
        return { selectedAgentId: agentId, rejections, dispatched: false, trace };
      }
      try {
        dataDeliveries = await this.dataDeliveryResolver({
          jobId,
          actorUserId: userId,
          orgId,
          agentId,
        });
      } catch (error) {
        const reason = `Data delivery prerequisites block dispatch: ${errorMessage(error)}`;
        await this.failPreparation(input, reason, agentId);
        return { selectedAgentId: agentId, rejections, dispatched: false, trace };
      }
    }
    let signedSandbox: SandboxSignedManifest | undefined;
    let restrictedSandboxInputs: DispatchInputStaging[] = [];
    if (sandboxExecution) {
      try {
        signedSandbox = await sandboxExecution.build({
          agentId,
          schedulerType: selectedAgent.schedulerType,
          providerOrgId: selectedAgent.providerOrgId,
          clusterId: selectedAgent.clusterId,
          ...(dispatchQueue?.queueName ? { queueName: dispatchQueue.queueName } : {}),
          ...(dispatchQueue?.qos ? { qos: dispatchQueue.qos } : {}),
        });
        assertSandboxDataDeliveryMode(restrictedNoEgress, dataDeliveries.length);
        if (dataDeliveries.length > 0) {
          if (!this.restrictedSandboxDeliveryBinder) {
            throw new Error(
              "Restricted Data Market delivery requires a signed Sandbox input binder",
            );
          }
          const bound = this.restrictedSandboxDeliveryBinder(signedSandbox, dataDeliveries);
          if (bound.inputStaging.some((source) => source.localDataSource) && !scoped)
            throw new Error("Managed local Sandbox data requires federation runtime authorization");
          signedSandbox = bound.manifest;
          restrictedSandboxInputs = bound.inputStaging;
          dataDeliveries = [];
        }
        await this.deps.jobService.setSandboxExecution(jobId, signedSandbox, input.executionLease);
      } catch (err) {
        const reason = `Sandbox manifest construction failed: ${errorMessage(err)}`;
        await this.failPreparation(input, reason, agentId);
        return { selectedAgentId: agentId, rejections, dispatched: false, trace };
      }
    }
    const files = job.inputStaging ?? [];
    const usesAgentManagedWorkRoot = dataDeliveries.length > 0 || licensedMaterialMounts.length > 0;
    if (
      usesAgentManagedWorkRoot &&
      (files.length > 0 || (job.fileOutputDescriptors?.length ?? 0) > 0)
    ) {
      const reason =
        "Data Market execution cannot mix Agent-managed data with NetDrive file inputs or artifact outputs";
      await this.failPreparation(input, reason, agentId);
      return { selectedAgentId: agentId, rejections, dispatched: false, trace };
    }
    let dispatchInputStaging: DispatchInputStaging[] | undefined = job.inputStaging;
    const needsDispatchInputUrls =
      files.length > 0 && (Boolean(scoped) || sandboxExecution !== undefined || !job.workingDir);
    if (needsDispatchInputUrls) {
      if (!this.inputUrlResolver) {
        const reason = "Artifact inputs require signed NetDrive download URLs";
        await this.failPreparation(input, reason, agentId);
        return { selectedAgentId: agentId, rejections, dispatched: false, trace };
      }
      try {
        dispatchInputStaging = await this.inputUrlResolver({
          jobId,
          workflowRunId,
          actorUserId: userId,
          federation: Boolean(scoped),
          files,
        });
      } catch (err) {
        logger.error(
          { jobId, agentId, err },
          "Input URL resolution failed — job will not be dispatched",
        );
        await this.failPreparation(
          input,
          `Input URL resolution failed: ${errorMessage(err)}`,
          agentId,
        );
        return { selectedAgentId: agentId, rejections, dispatched: false, trace };
      }
    } else if (files.length > 0 && this.inputStager) {
      try {
        await this.inputStager({
          jobId,
          workflowRunId,
          agentId,
          actorUserId: userId,
          workingDir: job.workingDir ?? "",
          files,
        });
      } catch (err) {
        logger.error({ jobId, agentId, err }, "Input staging failed — job will not be dispatched");
        await this.failPreparation(input, `Input staging failed: ${errorMessage(err)}`);
        return { selectedAgentId: agentId, rejections, dispatched: false, trace };
      }
    }
    if (restrictedSandboxInputs.length > 0) {
      dispatchInputStaging = [...(dispatchInputStaging ?? []), ...restrictedSandboxInputs];
    }
    try {
      await this.deps.queueRegistry?.assertDispatchTargetAvailable({
        agentId,
        schedulerType: selectedAgent.schedulerType,
        targetMode: queueTargetMode,
        ...(dispatchQueue?.queueName ? { queueName: dispatchQueue.queueName } : {}),
      });
    } catch (error) {
      const reason = `Queue validation blocks dispatch: ${errorMessage(error)}`;
      await this.failPreparation(input, reason, agentId);
      return { selectedAgentId: agentId, rejections, dispatched: false, trace };
    }
    const dispatchClaimed = await this.deps.jobService.claimDispatchEpoch(
      jobId,
      assigned.dispatchEpoch,
      input.executionLease,
    );
    if (!dispatchClaimed) {
      return { selectedAgentId: agentId, rejections, dispatched: false, trace };
    }
    const message = this.deps.dispatcher.buildDispatchJob(jobId, {
      jobIdInternal: jobId,
      dispatchEpoch: assigned.dispatchEpoch,
      federationExecution: Boolean(scoped),
      name: job.name,
      command: job.command,
      resources: job.resources,
      workingDir: job.workingDir,
      envVars: job.envVars,
      inputStaging: dispatchInputStaging,
      expectedOutputs: job.expectedOutputs,
      fileOutputDescriptors: job.fileOutputDescriptors,
      stdinText: job.stdinText,
      queueName: dispatchQueue?.queueName,
      queueTargetMode,
      queueValidationMode: scoped ? "enforce" : (dispatchQueue?.validationMode ?? "off"),
      qos: dispatchQueue?.qos,
      sandboxExecution: signedSandbox,
      spackExecution: input.spackExecution,
      forEachGroup: input.forEachGroup,
      licensedMaterialMounts,
      restrictedNoEgress,
      dataDeliveries,
    });
    const delivery = this.deps.dispatchOutbox
      ? await this.deps.dispatchOutbox.enqueue(
          agentId,
          message,
          workflowRunId,
          input.executionLease,
        )
      : { sent: this.deps.dispatcher.pushPreparedDispatch(agentId, message), pending: false };
    const ok = delivery.sent;
    if (!ok && !delivery.pending) {
      // Assigned but the channel was gone: don't leave a "queued" row that no
      // agent will ever run. Mark failed so it matches the workflow node outcome.
      // Dispatch fails immediately when no Agent channel is available.
      logger.warn({ jobId, agentId }, "Selected agent has no live channel; marking job failed");
      await this.failPreparation(
        input,
        "Selected agent channel is unavailable; the job was not dispatched.",
        agentId,
      );
    }

    logger.info({ jobId, agentId, dispatched: ok }, "Job placement complete");
    return {
      selectedAgentId: agentId,
      rejections,
      dispatched: ok,
      ...(delivery.pending ? { pendingDelivery: true } : {}),
      trace,
    };
  }

  private async durablePreparation(input: PlaceAndDispatchInput) {
    const lease = input.executionLease;
    if (!lease) return undefined;
    if (!this.deps.dispatchOutbox || lease.runId !== input.workflowRunId)
      throw new WorkflowExecutionInterrupted(
        "Durable placement requires its run and dispatch outbox",
        { retryable: false },
      );
    return lease.transaction(async (tx) => {
      const [binding] = await tx
        .select()
        .from(workflowExecutionJobs)
        .where(
          and(
            eq(workflowExecutionJobs.runId, lease.runId),
            eq(workflowExecutionJobs.jobId, input.jobId),
          ),
        );
      const [job] = await tx.select().from(jobs).where(eq(jobs.id, input.jobId));
      if (!binding || !job || job.submittedBy !== input.userId || job.orgId !== input.orgId)
        throw new WorkflowExecutionInterrupted("Placement does not match the bound Job principal", {
          retryable: false,
        });
      const [envelope] = await tx
        .select()
        .from(jobDispatchOutbox)
        .where(eq(jobDispatchOutbox.jobId, input.jobId));
      if (
        envelope &&
        (envelope.agentId !== job.agentId ||
          envelope.dispatchEpoch !== job.dispatchEpoch ||
          envelope.workflowRunId !== lease.runId)
      )
        throw new WorkflowExecutionInterrupted("Bound Job has an inconsistent dispatch envelope", {
          retryable: false,
        });
      if (envelope || ["completed", "failed", "cancelled"].includes(job.status))
        return { job, enqueued: !!envelope, installationAgentId: undefined };
      const associations = (job.softwareRequirements ?? []).filter((req) => req.operationId);
      const ids = [
        ...new Set(associations.map((req) => req.operationId).filter((id): id is string => !!id)),
      ];
      const operations = ids.length
        ? await tx.select().from(softwareOperations).where(inArray(softwareOperations.id, ids))
        : [];
      if (
        operations.length !== ids.length ||
        associations.some(
          (req) =>
            !operations.some(
              (op) =>
                op.id === req.operationId &&
                op.action === "install" &&
                op.spec ===
                  (req.spec ?? (req.version ? `${req.name}@${req.version}` : req.name)).trim(),
            ),
        )
      )
        throw new WorkflowExecutionInterrupted("Workflow installation binding is inconsistent", {
          retryable: false,
        });
      const installationAgents = new Set(operations.map((op) => op.agentId));
      if (
        installationAgents.size > 1 ||
        (job.agentId && operations.some((op) => op.agentId !== job.agentId))
      )
        throw new WorkflowExecutionInterrupted("Workflow installation targets conflict", {
          retryable: false,
        });
      const failure = operations.find((op) => op.status === "failed" || op.status === "rejected");
      if (failure)
        throw new Error(
          `Software installation ${failure.id} ${failure.status}: ${failure.error ?? "installation failed"}`,
        );
      return { job, enqueued: !!envelope, installationAgentId: operations[0]?.agentId };
    });
  }

  private failPreparation(input: PlaceAndDispatchInput, reason: string, agentId?: string) {
    return this.deps.jobService.updateStatus(
      input.jobId,
      "failed",
      undefined,
      agentId,
      reason,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      input.executionLease,
    );
  }

  /**
   * return the canonical filter array shared between the
   * dispatch path (PlacementPipeline) and the explainability path
   * (runPlacementWithTrace). Keeping a single source means the trace and the
   * actual placement decision can never drift.
   */
  private buildStages(
    sink: Map<string, number>,
    agentSoftwareMap: Map<string, Set<string>>,
    softwareAvailability: Map<string, Map<string, string[]>>,
    quotaMap: Map<string, number>,
    activeJobsByAgent: Map<string, number>,
    autoQueueRejections: Map<string, string>,
  ): FilterStage[] {
    return [
      new ComputeHealthFilter(this.deps.computeHealth),
      new PermissionFilter(),
      new QueueFilter({ autoDefaultRejections: autoQueueRejections }),
      new SoftwareFilter({ agentSoftware: agentSoftwareMap, availability: softwareAvailability }),
      new BillingFilter({ quotas: quotaMap }),
      new LoadFilter(),
      new UrgencyFilter((agentId) => activeJobsByAgent.get(agentId) ?? 0),
      new InstallRightsFilter(softwareAvailability),
      new ManualFilter(),
      new AutoFilter(sink),
    ];
  }

  /**
   * run the full pipeline in collect-all-stages mode and
   * return a `PlacementTrace` for UI consumption. Used by both the
   * pre-submit `POST /api/scheduler/preview-placement` endpoint (preview =
   * true, no DB persistence) and the post-submit dispatch path (preview =
   * false, persisted on the job by `placeAndDispatch`).
   *
   * The decision a caller acts on (e.g. dispatch the job to which agent) is
   * `trace.finalDecision`. The same data structure also explains each stage
   * for the audit / preview UI.
   */
  async runWithTrace(input: {
    job: JobSubmit;
    userId: string;
    userRole: RoleName;
    orgId: string | null;
    preview: boolean;
  }): Promise<PlacementTrace> {
    const { userId, userRole, orgId, preview } = input;
    const job = await this.withDerivedDataSites(input.job, userId, orgId);

    const sessions = await this.deps.sessions?.live();
    let candidates = (await this.deps.agentManager.listOnline()).filter((agent) =>
      sessions ? sessions.has(agent.agentId) : this.deps.dispatcher.isOnline(agent.agentId),
    );
    const schedulingIntent = await this.validateSchedulingIntent({ job, userId, userRole, orgId });
    const dataRequirements = dataRequirementsFromJob(job);
    if (
      (dataRequirements.length || job.licensedMaterials?.length) &&
      (await this.deps.jobService.requiresRestrictedIsolation(job, userId, orgId))
    ) {
      const targetAgent = schedulingIntent.queueSelection?.agentId;
      const targets = targetAgent
        ? candidates.filter((candidate) => candidate.agentId === targetAgent)
        : candidates;
      candidates = restrictToIsolatedAgents(targets, true);
      if (!candidates.length) {
        return {
          ...preflightRejectionTrace(
            "restricted-data-isolation",
            targets,
            restrictedIsolationReason,
          ),
          preview,
        };
      }
    }
    if (this.deps.dataPrerequisites && dataRequirements.length > 0) {
      const plan = await this.deps.dataPrerequisites.prepare({
        actorUserId: userId,
        orgId,
        requirements: dataRequirements,
        candidateAgentIds: candidates.map((candidate) => candidate.agentId),
      });
      const eligible = new Set(plan.eligibleAgentIds);
      candidates = candidates.filter((candidate) => eligible.has(candidate.agentId));
    }
    const preferences = await this.deps.preferenceService.resolveEffective(orgId, userId);
    const agentCostRates = await this.deps.preferenceService.resolveAgentCostRates(
      candidates.map((candidate) => candidate.agentId),
      preferences.costRates,
    );
    const agentIds = candidates.map((a) => a.agentId);
    const agentSoftwareMap = await this.loadAgentSoftware(agentIds);
    const softwareAvailability = await this.loadSoftwareAvailability(job, agentIds, {
      userId,
      userRole,
      orgId,
    });
    const quotaMap = await this.loadQuotas(userId, orgId);
    const activeJobsByAgent = await this.loadActiveJobsByAgent(agentIds);
    const autoQueueRejections = await this.loadAutoQueueRejections(candidates);

    const sink = new Map<string, number>();
    const stages = this.buildStages(
      sink,
      agentSoftwareMap,
      softwareAvailability,
      quotaMap,
      activeJobsByAgent,
      autoQueueRejections,
    );

    return withPreferredQueueRejections(
      await runPlacementWithTrace({
        candidates,
        context: {
          job,
          preferences,
          agentCostRates,
          userRole,
          userId,
          orgId,
          queueSelection: schedulingIntent.queueSelection,
          preferredQueueSelections: schedulingIntent.preferredQueueSelections,
        },
        stages,
        scoreSink: sink,
        preview,
      }),
      schedulingIntent.preferredQueueRejections,
    );
  }

  /**
   * Load all software installed on the given agents from the current
   * agent_installed_software ledger and the legacy agent_software table.
   * Returns a Map<agentId, Set<"name@version">>.
   */
  private async loadAgentSoftware(agentIds: string[]): Promise<Map<string, Set<string>>> {
    const result = new Map<string, Set<string>>();
    if (!this.deps.db || agentIds.length === 0) return result;

    const [reportedRows, legacyRows] = await Promise.all([
      this.deps.db
        .select()
        .from(agentInstalledSoftware)
        .where(inArray(agentInstalledSoftware.agentId, agentIds)),
      this.deps.db.select().from(agentSoftware).where(inArray(agentSoftware.agentId, agentIds)),
    ]);

    for (const row of reportedRows) {
      if (!result.has(row.agentId)) {
        result.set(row.agentId, new Set());
      }
      result.get(row.agentId)?.add(row.spec);
      result.get(row.agentId)?.add(`${row.name}@${row.version}`);
    }
    for (const row of legacyRows) {
      const key = `${row.softwareName}@${row.softwareVersion}`;
      if (!result.has(row.agentId)) {
        result.set(row.agentId, new Set());
      }
      result.get(row.agentId)?.add(key);
    }
    return result;
  }

  private async installMissingSoftware(
    input: PlaceAndDispatchInput,
    agentId: string,
  ): Promise<boolean> {
    let installed = false;
    const saved = input.executionLease ? await this.deps.jobService.getById(input.jobId) : null;
    for (const requirement of input.job.softwareRequirements ?? []) {
      if (!requirement.installable) continue;
      const availability = this.deps.softwareAvailability;
      const operations = this.deps.softwareOperations;
      if (!availability || !operations)
        throw new Error("Governed software installation is unavailable");
      const principal = {
        sub: input.userId,
        userId: input.userId,
        role: input.userRole,
        email: `${input.userId}@local`,
        orgId: input.orgId,
        orgIds: input.orgId ? [input.orgId] : [],
        memberships: [],
        capabilities: [],
      };
      const request = availabilityRequestForRequirement(requirement, [agentId]);
      const resolved = await availability.resolve(request, principal);
      const linked = saved?.softwareRequirements?.some(
        (req) =>
          req.operationId &&
          (req.spec ?? (req.version ? `${req.name}@${req.version}` : req.name)).trim() ===
            resolved.spec,
      );
      const ready = resolved.installedAvailable.some((node) => node.agentId === agentId);
      if (ready && !linked) continue;
      if (!ready && !resolved.installableAvailable.some((node) => node.agentId === agentId)) {
        throw new Error(
          `Software installation denied: ${resolved.blocked.flatMap((node) => node.reasons).join("; ")}`,
        );
      }
      const expectedPin =
        input.spackExecution?.spec === resolved.spec ? input.spackExecution.pin : undefined;
      const operation = await operations.requestInstallForJob({
        jobId: input.jobId,
        agentId,
        spec: resolved.spec,
        requestedBy: input.userId,
        executionLease: input.executionLease,
        expectedPin,
      });
      try {
        await waitForSoftwareInstallation({
          operationId: operation.id,
          signal: input.executionLease?.signal,
          timeoutMs: this.deps.softwareInstallTimeoutMs ?? 24 * 60 * 60 * 1000,
          readJobStatus: async () =>
            (await this.deps.jobService.getById(input.jobId))?.status ?? "failed",
          readOperation: () =>
            input.executionLease
              ? operations.requestInstallForJob({
                  jobId: input.jobId,
                  agentId,
                  spec: resolved.spec,
                  requestedBy: input.userId,
                  executionLease: input.executionLease,
                  expectedPin,
                })
              : operations.getOperation(operation.id),
          inventoryReady: async () =>
            (
              await availability.resolve({ ...request, installable: false }, principal)
            ).installedAvailable.some((node) => node.agentId === agentId),
        });
      } catch (cause) {
        if (
          !input.executionLease ||
          cause instanceof WorkflowExecutionInterrupted ||
          (cause instanceof SoftwareInstallationWaitError && cause.reason === "failed")
        )
          throw cause;
        throw new WorkflowExecutionInterrupted("Waiting for the original software installation", {
          cause,
          retryable: !(
            cause instanceof SoftwareInstallationWaitError && cause.reason === "missing"
          ),
        });
      }
      installed = true;
    }
    return installed;
  }

  private async loadSoftwareAvailability(
    job: JobSubmit,
    agentIds: string[],
    principal: { userId: string; userRole: RoleName; orgId: string | null },
  ): Promise<Map<string, Map<string, string[]>>> {
    const result = new Map<string, Map<string, string[]>>();
    if (!this.deps.softwareAvailability || agentIds.length === 0) return result;

    await Promise.all(
      (job.softwareRequirements ?? []).map(async (req) => {
        const key = softwareAvailabilityKey(req);
        const response = await this.deps.softwareAvailability?.resolve(
          availabilityRequestForRequirement(req, agentIds),
          {
            sub: principal.userId,
            role: principal.userRole,
            email: `${principal.userId}@local`,
            userId: principal.userId,
            orgId: principal.orgId,
            orgIds: principal.orgId ? [principal.orgId] : [],
            memberships: principal.orgId ? [{ orgId: principal.orgId, role: "member" }] : [],
            capabilities: [],
          },
        );
        const reasonsByAgent = new Map(
          agentIds.map((id) => [id, ["software availability was not confirmed"]]),
        );
        for (const allowed of [
          ...(response?.installedAvailable ?? []),
          ...(response?.installableAvailable ?? []),
        ]) {
          reasonsByAgent.set(allowed.agentId, []);
        }
        for (const blocked of response?.blocked ?? []) {
          reasonsByAgent.set(blocked.agentId, blocked.reasons);
        }
        result.set(key, reasonsByAgent);
      }),
    );

    return result;
  }

  /**
   * Load credit quotas for the given user and org from usage_quotas table.
   * Returns a Map<"scope:scopeId", remainingCreditUnits>.
   */
  private async loadQuotas(userId: string, orgId: string | null): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    if (!this.deps.db) return result;

    const conditions = [
      and(eq(usageQuotas.scope, "user"), eq(usageQuotas.scopeId, userId)),
      ...(orgId ? [and(eq(usageQuotas.scope, "org"), eq(usageQuotas.scopeId, orgId))] : []),
    ];

    const rows = await this.deps.db
      .select()
      .from(usageQuotas)
      .where(or(...conditions));

    for (const row of rows) {
      result.set(`${row.scope}:${row.scopeId}`, row.remainingCreditUnits);
    }
    return result;
  }

  private async loadAutoQueueRejections(candidates: AgentRow[]): Promise<Map<string, string>> {
    const queueRegistry = this.deps.queueRegistry;
    if (
      !queueRegistry ||
      typeof queueRegistry.autoCandidateRejection !== "function" ||
      candidates.length === 0
    ) {
      return new Map();
    }
    const outcomes = await Promise.all(
      candidates.map(async (candidate) => ({
        agentId: candidate.agentId,
        reason: await queueRegistry.autoCandidateRejection(
          candidate.agentId,
          candidate.schedulerType,
        ),
      })),
    );
    const rejections = new Map<string, string>();
    for (const outcome of outcomes) {
      if (outcome.reason) rejections.set(outcome.agentId, outcome.reason);
    }
    return rejections;
  }

  /**
   * Count running+queued jobs per agent to feed UrgencyFilter.
   */
  private async loadActiveJobsByAgent(agentIds: string[]): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    if (!this.deps.db || agentIds.length === 0) return result;

    const rows = await this.deps.db
      .select({ agentId: jobs.agentId, status: jobs.status })
      .from(jobs)
      .where(
        and(
          inArray(jobs.agentId, agentIds),
          or(eq(jobs.status, "running"), eq(jobs.status, "queued")),
        ),
      );

    for (const row of rows) {
      if (!row.agentId) continue;
      result.set(row.agentId, (result.get(row.agentId) ?? 0) + 1);
    }
    return result;
  }
}

export function availabilityRequestForRequirement(
  requirement: NonNullable<JobSubmit["softwareRequirements"]>[number],
  agentIds: string[],
): SoftwareAvailabilityRequest {
  const rawSpec =
    requirement.spec ??
    (requirement.version ? `${requirement.name}@${requirement.version}` : requirement.name);
  return {
    rawSpec,
    ...(requirement.siteRuntimeRevisionId
      ? { siteRuntimeRevisionId: requirement.siteRuntimeRevisionId }
      : {}),
    ...(requirement.assetId
      ? {
          assetRef: {
            kind: requirement.siteRuntimeRevisionId
              ? ("site-runtime" as const)
              : ("spack-package" as const),
            id: requirement.assetId,
          },
        }
      : {}),
    targetAgentIds: agentIds,
    installable: requirement.installable ?? false,
  };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function dataRequirementsFromJob(job: JobSubmit): DataRequirement[] {
  return Object.values(job.dataInputs ?? {}).flatMap((input) => {
    if (input.source !== "data-market") return [];
    return [
      {
        assetId: input.assetId,
        versionId: input.versionId,
        manifestDigest: input.manifestDigest,
        ...(input.selectedEntries.length > 0 ? { requiredPaths: input.selectedEntries } : {}),
      },
    ];
  });
}
