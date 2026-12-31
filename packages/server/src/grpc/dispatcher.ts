import { create } from "@bufbuild/protobuf";
import {
  jobCancellations,
  jobs,
  jobWorkRootReleases,
  type PgDb,
  sandboxPvcReleases,
} from "@kuintessence/db";
import {
  AgentUpdateRequestSchema,
  CancelJobSchema,
  DataDeliveryBindingSchema,
  DataDeliveryEntrySchema,
  DataDeliveryMethod,
  DataDeliveryRevokeSchema,
  type DataReplicaCommand,
  DataScanRequestSchema,
  DispatchJobSchema,
  FederationAccountingRequestSchema,
  FileTransferCancelSchema,
  FileTransferRequestSchema,
  InputStagingSchema,
  JobLogsRequestSchema,
  LicensedMaterialMountSchema,
  PartUrlSchema,
  PartUrlsResponseSchema,
  QueueTargetMode as ProtoQueueTargetMode,
  QueueValidationMode as ProtoQueueValidationMode,
  ReleaseJobWorkRootSchema,
  SandboxArtifactMountSchema,
  SandboxArtifactReleaseItemSchema,
  SandboxArtifactReleaseSchema,
  SandboxBatchEntrySchema,
  SandboxExecutionSchema,
  SandboxIoType,
  SandboxLanguage,
  SandboxMountMode,
  SandboxResourceLimitsSchema,
  SandboxRuntimeKind,
  SandboxRuntimeRefSchema,
  SandboxScriptBundleSchema,
  SandboxSignatureEnvelopeSchema,
  type ServerMessage,
  ServerMessageSchema,
  ShellExecRequestSchema,
  type SoftwareOperationAction,
  SoftwareOperationRequestSchema,
  SpackJobExecutionSchema,
} from "@kuintessence/proto";
import type {
  JobSubmit,
  QueueTargetMode,
  QueueValidationMode,
  SandboxSignedManifest,
  SpackAuditContext,
  SpackExecution,
} from "@kuintessence/shared";
import {
  AppError,
  createLogger,
  ErrorCode,
  SPACK_PINNED_EXECUTION_PLACEHOLDER,
} from "@kuintessence/shared";
import type { FederationAccountingRequest } from "@kuintessence/shared/federation";
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { ResolvedDataDelivery } from "../services/data-delivery";
import { enqueueJobCancellation } from "../services/job-cancellation";
import { enqueueTerminalSandboxPvc } from "../services/sandbox-pvc-release";

import { sandboxIdentityToProto } from "./sandbox-identity";

const logger = createLogger("dispatcher");

function sandboxLanguage(value: SandboxSignedManifest["script"]["language"]): SandboxLanguage {
  if (value === "python") return SandboxLanguage.PYTHON;
  if (value === "nodejs") return SandboxLanguage.NODEJS;
  return SandboxLanguage.BASH;
}

function queueTargetModeToProto(value: QueueTargetMode | undefined): ProtoQueueTargetMode {
  if (value === "default") return ProtoQueueTargetMode.DEFAULT;
  if (value === "named") return ProtoQueueTargetMode.NAMED;
  return ProtoQueueTargetMode.UNSPECIFIED;
}

function queueValidationModeToProto(
  value: QueueValidationMode | undefined,
): ProtoQueueValidationMode {
  if (value === "off") return ProtoQueueValidationMode.OFF;
  if (value === "shadow") return ProtoQueueValidationMode.SHADOW;
  if (value === "enforce") return ProtoQueueValidationMode.ENFORCE;
  return ProtoQueueValidationMode.UNSPECIFIED;
}

function sandboxIoType(value: SandboxSignedManifest["mounts"][number]["ioType"]): SandboxIoType {
  if (value === "Text") return SandboxIoType.TEXT;
  if (value === "JSON") return SandboxIoType.JSON;
  if (value === "File") return SandboxIoType.FILE;
  return SandboxIoType.FILE_BATCH;
}

export function sandboxExecutionToProto(manifest: SandboxSignedManifest) {
  return create(SandboxExecutionSchema, {
    script: create(SandboxScriptBundleSchema, {
      language: sandboxLanguage(manifest.script.language),
      entrypoint: manifest.script.entrypoint,
      content: Buffer.from(manifest.script.contentBase64, "base64"),
      sha256: manifest.script.sha256,
      bundleSha256: manifest.script.bundleSha256,
    }),
    runtime: create(SandboxRuntimeRefSchema, {
      profileId: manifest.runtime.profileId,
      kind: manifest.runtime.kind === "OCI" ? SandboxRuntimeKind.OCI : SandboxRuntimeKind.SIF,
      digest: manifest.runtime.digest,
    }),
    executionMode: manifest.executionMode,
    runtimeAttestationId: manifest.runtimeAttestationId ?? "",
    ...(manifest.executionProfile
      ? {
          executionProfile: manifest.executionProfile,
        }
      : {}),
    executionIdentity: sandboxIdentityToProto(manifest.identity),
    artifactMounts: manifest.mounts.map((mount) =>
      create(SandboxArtifactMountSchema, {
        descriptor: mount.descriptor,
        ioType: sandboxIoType(mount.ioType),
        mode: mount.mode === "ReadOnly" ? SandboxMountMode.READ_ONLY : SandboxMountMode.WRITE_ONLY,
        relativePath: mount.relativePath,
        containerPath: mount.containerPath,
        expectedSha256: mount.expectedSha256 ?? "",
        sizeLimitBytes: BigInt(mount.sizeLimitBytes),
        required: mount.required,
        inlineContent: mount.inlineContentBase64
          ? Buffer.from(mount.inlineContentBase64, "base64")
          : new Uint8Array(),
        batchEntries: mount.batchEntries.map((entry) =>
          create(SandboxBatchEntrySchema, {
            relativePath: entry.relativePath,
            sha256: entry.sha256,
            sizeBytes: BigInt(entry.sizeBytes),
          }),
        ),
      }),
    ),
    computeResources: {
      cpus: manifest.resources.cpus,
      memoryMb: BigInt(manifest.resources.memoryMb),
    },
    limits: create(SandboxResourceLimitsSchema, {
      pids: manifest.limits.pids,
      outputBytes: BigInt(manifest.limits.outputBytes),
      logBytes: BigInt(manifest.limits.logBytes),
    }),
    envelope: create(SandboxSignatureEnvelopeSchema, {
      keyId: manifest.envelope.keyId,
      nonce: manifest.envelope.nonce,
      issuedAtUnixMs: BigInt(manifest.envelope.issuedAtUnixMs),
      expiresAtUnixMs: BigInt(manifest.envelope.expiresAtUnixMs),
      manifestSha256: manifest.envelope.manifestSha256,
      signature: Buffer.from(manifest.envelope.signatureBase64, "base64"),
    }),
    networkDisabled: manifest.networkDisabled,
  });
}

export interface AgentChannel {
  controlSessionId?: string;
  dataReplicaCopy?: boolean;
  replicaRangeTransfer?: boolean;
  jobSchedulerLimits?: boolean;
  jobTerminalCheck?: boolean;
  moduleScanV1?: boolean;
  agentUpdateV1?: boolean;
  push(msg: ServerMessage): void;
  close(): void;
  spackMaterialDeliveryV1?: boolean;
  spackPinnedExecutionV1?: boolean;
  softwareOperationReplayV1?: boolean;
  federationAccountingV1?: boolean;
  federationMediaExportV1?: boolean;
  federationMediaObjectExportV1?: boolean;
  federationMediaImportV1?: boolean;
  federationMediaUploadV1?: boolean;
  federationTargetTransferV1?: boolean;
  federationInputCopyV1?: boolean;
  federationInputVerifyV1?: boolean;
  federationResultCopyV1?: boolean;
  federationResultVerifyV1?: boolean;
  federationExecutionV1?: boolean;
  federationComputeLeaseV1?: boolean;
  federationSandboxSignatureRenewalV1?: boolean;
  federationSandboxInputLeaseV1?: boolean;
  federationSandboxLocalInputV1?: boolean;
  federationDataPreparationLeaseV1?: boolean;
  federationNetdriveInputLeaseV1?: boolean;
  federationInstallationV1?: boolean;
  federationInstallationLeaseV1?: boolean;
  federationInstallationMaterialLeaseV1?: boolean;
  verifiedCertFingerprint?: string;
  siteAuditContext?: SpackAuditContext;
  siteAuditObservedAt?: number;
}

/**
 * Tracks active connectRPC streams keyed by agent ID. Each stream's outbound
 * generator (in agent-handler.ts) registers itself by calling `register`, and
 * deregisters on disconnect via `unregister`.
 *
 * The dispatcher exposes pushDispatchJob/pushCancelJob to send messages to a
 * specific agent without the caller needing to know about the underlying stream.
 */
export class AgentDispatcher {
  interactionRelay?: Pick<
    import("./interaction-relay").InteractionRelay,
    "channel" | "online" | "reply"
  >;
  interactionChannel(agentId: string) {
    return this.getChannel(agentId) ?? this.interactionRelay?.channel(agentId);
  }
  interactionAgentIds() {
    return [...new Set([...this.onlineAgentIds(), ...(this.interactionRelay?.online() ?? [])])];
  }
  private pushInteraction(agentId: string, message: ServerMessage) {
    const channel = this.interactionChannel(agentId);
    if (!channel) return false;
    try {
      channel.push(message);
      return true;
    } catch {
      return false;
    }
  }
  private channels = new Map<string, AgentChannel>();
  private readonly terminalChecks = new Map<
    string,
    { agentId: string; resolve: (terminal: boolean) => void }
  >();

  async checkJobTerminal(agentId: string, jobId: string, schedulerJobId: string): Promise<boolean> {
    const local = this.getChannel(agentId);
    if (local && !local.jobTerminalCheck) return false;
    const requestId = crypto.randomUUID();
    const check = Promise.withResolvers<boolean>();
    this.terminalChecks.set(requestId, { agentId, resolve: check.resolve });
    const timeout = setTimeout(() => {
      // An offline Agent still needs a durable cancellation fence. A slow
      // online Agent may already be collecting outputs for a finished job.
      if (!this.interactionChannel(agentId)) check.resolve(false);
      else
        check.reject(
          new AppError(ErrorCode.AGENT_OFFLINE, "Scheduler status check timed out", 504),
        );
    }, 10_000);
    try {
      const sent = this.pushInteraction(
        agentId,
        create(ServerMessageSchema, {
          payload: { case: "jobTerminalCheck", value: { requestId, jobId, schedulerJobId } },
        }),
      );
      return sent && (await check.promise);
    } finally {
      clearTimeout(timeout);
      this.terminalChecks.delete(requestId);
    }
  }

  resolveJobTerminalCheck(agentId: string, requestId: string, terminal: boolean) {
    const check = this.terminalChecks.get(requestId);
    if (check?.agentId === agentId) check.resolve(terminal);
  }

  pushAgentUpdate(agentId: string, requestId: string, release: string): boolean {
    if (!this.getChannel(agentId)?.agentUpdateV1) return false;
    return this.pushToAgent(
      agentId,
      create(ServerMessageSchema, {
        payload: {
          case: "agentUpdateRequest",
          value: create(AgentUpdateRequestSchema, { requestId, release }),
        },
      }),
    );
  }

  register(agentId: string, channel: AgentChannel): void {
    const existing = this.channels.get(agentId);
    if (existing) {
      logger.warn({ agentId }, "Replacing existing channel for agent");
      existing.close();
    }
    this.channels.set(agentId, channel);
    logger.info({ agentId }, "Agent channel registered");
  }

  unregister(agentId: string, channel?: AgentChannel): void {
    if (channel && this.channels.get(agentId) !== channel) {
      logger.debug({ agentId }, "Ignoring stale agent channel unregister");
      return;
    }
    this.channels.delete(agentId);
    logger.info({ agentId }, "Agent channel unregistered");
  }

  isOnline(agentId: string): boolean {
    return this.channels.has(agentId);
  }

  isCurrentChannel(agentId: string, channel: AgentChannel): boolean {
    return this.channels.get(agentId) === channel;
  }

  /**
   * Read-only accessor for the per-agent channel so
   * the software-governance PolicyPusher can push ServerMessage payloads
   * without having to copy the dispatch encoding logic. Returns undefined
   * when the agent is offline; callers MUST handle that case.
   */
  getChannel(agentId: string): AgentChannel | undefined {
    return this.channels.get(agentId);
  }

  /**
   * Read-only accessor for currently-online agent IDs. Used by the
   * software-governance push path to fan out to all online agents
   * without exposing the channels map.
   */
  onlineAgentIds(): string[] {
    return Array.from(this.channels.keys());
  }

  private pushToAgent(agentId: string, msg: ServerMessage): boolean {
    const ch = this.channels.get(agentId);
    if (!ch) return false;
    try {
      ch.push(msg);
      return true;
    } catch (err) {
      this.channels.delete(agentId);
      logger.warn({ agentId, err }, "Agent channel push failed; channel removed");
      return false;
    }
  }

  /**
   * Push a DispatchJob message to the given agent. Returns true if queued,
   * false if the agent is not currently connected.
   */
  pushDispatchJob(
    agentId: string,
    jobId: string,
    job: Parameters<AgentDispatcher["buildDispatchJob"]>[1],
  ): boolean {
    return this.pushPreparedDispatch(agentId, this.buildDispatchJob(jobId, job));
  }

  pushPreparedDispatch(agentId: string, message: ServerMessage): boolean {
    if (message.payload.case !== "dispatchJob") throw new Error("Expected a job dispatch message");
    if (message.payload.value.schedulerLimits && !this.getChannel(agentId)?.jobSchedulerLimits)
      return false;
    if (
      message.payload.value.inputStaging.some((input) => input.localDataSource) &&
      (!message.payload.value.federationExecution ||
        !this.supportsFederationSandboxLocalInput(agentId))
    )
      return false;
    if (message.payload.value.federationExecution && !this.supportsFederationExecution(agentId))
      return false;
    if (
      message.payload.value.federationExecution &&
      message.payload.value.inputStaging.some((input) => input.netdriveInput) &&
      !this.supportsFederationNetdriveInputLease(agentId)
    )
      return false;
    if (
      message.payload.value.federationExecution &&
      message.payload.value.dataDeliveries.length > 0 &&
      !this.supportsFederationDataPreparationLease(agentId)
    )
      return false;
    if (
      message.payload.value.federationExecution &&
      message.payload.value.sandboxExecution &&
      !this.supportsFederationSandboxSignatureRenewal(agentId)
    )
      return false;
    if (
      message.payload.value.federationExecution &&
      message.payload.value.sandboxExecution &&
      message.payload.value.inputStaging.length > 0 &&
      !this.supportsFederationSandboxInputLease(agentId)
    )
      return false;
    if (
      message.payload.value.spackExecution?.pin &&
      (message.payload.value.command !== SPACK_PINNED_EXECUTION_PLACEHOLDER ||
        !this.supportsPinnedSpack(agentId))
    )
      return false;
    return this.pushToAgent(agentId, message);
  }

  supportsFederationExecution(agentId: string): boolean {
    const channel = this.getChannel(agentId);
    return (
      channel?.federationExecutionV1 === true &&
      channel.federationComputeLeaseV1 === true &&
      !!channel.verifiedCertFingerprint
    );
  }

  supportsFederationSandboxSignatureRenewal(agentId: string): boolean {
    return (
      this.supportsFederationExecution(agentId) &&
      this.getChannel(agentId)?.federationSandboxSignatureRenewalV1 === true
    );
  }

  supportsFederationSandboxInputLease(agentId: string): boolean {
    return (
      this.supportsFederationSandboxSignatureRenewal(agentId) &&
      this.getChannel(agentId)?.federationSandboxInputLeaseV1 === true
    );
  }

  supportsFederationSandboxLocalInput(agentId: string): boolean {
    return (
      this.supportsFederationSandboxInputLease(agentId) &&
      this.getChannel(agentId)?.federationSandboxLocalInputV1 === true
    );
  }

  supportsFederationNetdriveInputLease(agentId: string): boolean {
    return (
      this.supportsFederationExecution(agentId) &&
      this.getChannel(agentId)?.federationNetdriveInputLeaseV1 === true
    );
  }

  supportsFederationDataPreparationLease(agentId: string): boolean {
    return (
      this.supportsFederationExecution(agentId) &&
      this.getChannel(agentId)?.federationDataPreparationLeaseV1 === true
    );
  }

  supportsFederationInstallation(agentId: string): boolean {
    return (
      this.getChannel(agentId)?.federationInstallationV1 === true &&
      this.getChannel(agentId)?.federationInstallationLeaseV1 === true &&
      this.getChannel(agentId)?.federationInstallationMaterialLeaseV1 === true &&
      this.supportsSoftwareOperationReplay(agentId)
    );
  }

  supportsSoftwareOperationReplay(agentId: string): boolean {
    const channel = this.getChannel(agentId);
    return (
      channel?.softwareOperationReplayV1 === true &&
      channel.spackMaterialDeliveryV1 === true &&
      !!channel.verifiedCertFingerprint
    );
  }

  moduleScanCapability(agentId: string): "available" | "upgrade" | "offline" {
    const channel = this.getChannel(agentId);
    if (!channel) return "offline";
    return channel.moduleScanV1 && channel.verifiedCertFingerprint ? "available" : "upgrade";
  }
  supportsPinnedSpack(agentId: string): boolean {
    const channel = this.getChannel(agentId);
    return channel?.spackPinnedExecutionV1 === true && !!channel.verifiedCertFingerprint;
  }

  buildDispatchJob(
    jobId: string,
    job: Omit<JobSubmit, "inputStaging"> & {
      jobIdInternal: string;
      dispatchEpoch?: number;
      queueName?: string;
      queueTargetMode?: QueueTargetMode;
      queueValidationMode?: QueueValidationMode;
      qos?: string | null;
      sandboxExecution?: SandboxSignedManifest;
      spackExecution?: SpackExecution;
      forEachGroup?: string;
      licensedMaterialMounts?: Array<{
        selector: string;
        mappingId?: string;
        assetId?: string;
        licenseSubject?: string;
        targetPath: string;
        expectedFingerprint: string;
        requiredElements: string[];
      }>;
      restrictedNoEgress?: boolean;
      inputStaging?: Array<{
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
      }>;
      dataDeliveries?: ResolvedDataDelivery[];
      federationExecution?: boolean;
    },
  ): ServerMessage {
    if (job.spackExecution?.pin && job.command !== SPACK_PINNED_EXECUTION_PLACEHOLDER)
      throw new Error("Pinned Spack execution requires its fail-closed command placeholder");
    return create(ServerMessageSchema, {
      payload: {
        case: "dispatchJob",
        value: create(DispatchJobSchema, {
          jobId,
          name: job.name,
          forEachGroup: job.forEachGroup,
          command: job.command,
          cpus: job.resources.cpus,
          memoryMb: BigInt(job.resources.memoryMb),
          gpus: job.resources.gpus ?? 0,
          wallTimeSec: BigInt(job.resources.wallTimeSec ?? 0),
          schedulerLimits: job.resources.schedulerLimits && {
            ...job.resources.schedulerLimits,
            stopTime:
              job.resources.schedulerLimits.stopTime === undefined
                ? undefined
                : BigInt(job.resources.schedulerLimits.stopTime),
          },
          workingDir: job.workingDir ?? "",
          envVars: job.envVars ?? {},
          inputStaging: (job.inputStaging ?? []).map((input) =>
            create(InputStagingSchema, {
              fileMetadataId: input.fileMetadataId,
              stagePath: input.stagePath,
              sourceUrl: input.sourceUrl ?? "",
              deliveryLeaseId: input.deliveryLeaseId ?? "",
              deliveryLeaseExpiresAtUnixMs: BigInt(input.deliveryLeaseExpiresAtUnixMs ?? 0),
              expectedSha256: input.expectedSha256 ?? "",
              totalBytes: BigInt(input.totalBytes ?? input.expectedSizeBytes ?? 0),
              netdriveInput: input.netdriveInput ?? false,
              localDataSource: input.localDataSource,
            }),
          ),
          expectedOutputs: (job.expectedOutputs ?? []).map((output) => ({
            ...output,
            pathsOnly: output.pathsOnly ?? false,
          })),
          fileOutputDescriptors: job.fileOutputDescriptors ?? [],
          queueName: job.queueName ?? "",
          queueTargetMode: queueTargetModeToProto(job.queueTargetMode),
          queueValidationMode: queueValidationModeToProto(job.queueValidationMode),
          qos: job.qos ?? "",
          stdinText: job.stdinText ?? "",
          sandboxExecution: job.sandboxExecution
            ? sandboxExecutionToProto(job.sandboxExecution)
            : undefined,
          spackExecution: job.spackExecution
            ? create(SpackJobExecutionSchema, job.spackExecution)
            : undefined,
          licensedMaterialMounts: (job.licensedMaterialMounts ?? []).map((mount) =>
            create(LicensedMaterialMountSchema, mount),
          ),
          restrictedNoEgress: job.restrictedNoEgress ?? false,
          dataDeliveries: (job.dataDeliveries ?? []).map(dataDeliveryToProto),
          dispatchEpoch: BigInt(job.dispatchEpoch ?? 0),
          federationExecution: job.federationExecution ?? false,
        }),
      },
    });
  }

  /**
   * Push a CancelJob message to the given agent. Returns true if queued,
   * false if the agent is not currently connected.
   */
  pushCancelJob(agentId: string, jobId: string, revokedEpoch = 0): boolean {
    const msg = create(ServerMessageSchema, {
      payload: {
        case: "cancelJob",
        value: create(CancelJobSchema, { jobId, revokedEpoch: BigInt(revokedEpoch) }),
      },
    });
    return this.pushToAgent(agentId, msg);
  }

  pushDataDeliveryRevoke(
    agentId: string,
    jobId: string,
    reasonCode: string,
    destroyRestrictedWorkRoot: boolean,
    revokedEpoch = 0,
  ): boolean {
    return this.pushToAgent(
      agentId,
      create(ServerMessageSchema, {
        payload: {
          case: "dataDeliveryRevoke",
          value: create(DataDeliveryRevokeSchema, {
            jobId,
            reasonCode,
            destroyRestrictedWorkRoot,
            revokedEpoch: BigInt(revokedEpoch),
          }),
        },
      }),
    );
  }

  replicaChannel(agentId: string, range = false) {
    const channel = this.channels.get(agentId);
    return channel?.dataReplicaCopy && (!range || channel.replicaRangeTransfer)
      ? channel.verifiedCertFingerprint
      : undefined;
  }

  pushReplica(agentId: string, fingerprint: string, command: DataReplicaCommand) {
    if (this.replicaChannel(agentId) !== fingerprint) return false;
    return this.pushToAgent(
      agentId,
      create(ServerMessageSchema, { payload: { case: "dataReplicaCommand", value: command } }),
    );
  }

  replicaRangePeer(agentId: string) {
    const channel = this.interactionChannel(agentId);
    return channel?.replicaRangeTransfer ? channel.verifiedCertFingerprint : undefined;
  }

  pushReplicaRange(
    agentId: string,
    fingerprint: string,
    payload: Extract<ServerMessage["payload"], { case: "replicaRangeRead" | "replicaRangeResult" }>,
  ) {
    if (this.replicaRangePeer(agentId) !== fingerprint) return false;
    return this.pushInteraction(agentId, create(ServerMessageSchema, { payload }));
  }

  pushDataScanRequest(
    agentId: string,
    request: {
      requestId: string;
      importId: string;
      assetId: string;
      versionId: string;
      managedRootId: string;
      relativePath: string;
      providerOrgId: string;
    },
  ): boolean {
    return this.pushToAgent(
      agentId,
      create(ServerMessageSchema, {
        payload: {
          case: "dataScanRequest",
          value: create(DataScanRequestSchema, request),
        },
      }),
    );
  }

  pushSandboxArtifactRelease(
    agentId: string,
    requestId: string,
    items: Array<{ replicaId: string; storageRef: string }>,
  ): boolean {
    return this.pushToAgent(
      agentId,
      create(ServerMessageSchema, {
        payload: {
          case: "sandboxArtifactRelease",
          value: create(SandboxArtifactReleaseSchema, {
            requestId,
            items: items.map((item) => create(SandboxArtifactReleaseItemSchema, item)),
          }),
        },
      }),
    );
  }

  pushShellExec(agentId: string, requestId: string, input: string, timeoutSec: number): boolean {
    const msg = create(ServerMessageSchema, {
      payload: {
        case: "shellExecRequest",
        value: create(ShellExecRequestSchema, { requestId, input, timeoutSec }),
      },
    });
    return this.pushInteraction(agentId, msg);
  }

  pushFederationAccounting(agentId: string, request: FederationAccountingRequest): boolean {
    if (this.getChannel(agentId) && !this.getChannel(agentId)?.federationAccountingV1) return false;
    return this.pushInteraction(
      agentId,
      create(ServerMessageSchema, {
        payload: {
          case: "federationAccountingRequest",
          value: create(FederationAccountingRequestSchema, {
            requestJson: JSON.stringify(request),
          }),
        },
      }),
    );
  }

  pushJobLogsRequest(
    agentId: string,
    requestId: string,
    schedulerJobId: string,
    lines: number,
    jobId: string,
    restrictedNoEgress: boolean,
  ): boolean {
    const msg = create(ServerMessageSchema, {
      payload: {
        case: "jobLogsRequest",
        value: create(JobLogsRequestSchema, {
          requestId,
          schedulerJobId,
          lines,
          jobId,
          restrictedNoEgress,
        }),
      },
    });
    return this.pushInteraction(agentId, msg);
  }

  pushFileTransfer(
    agentId: string,
    requestId: string,
    payload: {
      direction: "cloud_to_cluster" | "cluster_to_cloud";
      sourceUrl?: string;
      sourcePath?: string;
      targetUrl?: string;
      targetPath?: string;
      totalBytes: number;
      expectedSha256?: string;
      workflowInput?: boolean;
      transferId?: string;
      /** Multipart cluster_to_cloud: the Server-pre-initiated upload id. */
      uploadId?: string;
      /** Multipart cluster_to_cloud: the Server-signed multipart commit token. */
      commitToken?: string;
      /** Multipart cluster_to_cloud: part size in bytes (converted to bigint on the wire). */
      partSize?: number;
    },
  ): boolean {
    const msg = create(ServerMessageSchema, {
      payload: {
        case: "fileTransferRequest",
        value: create(FileTransferRequestSchema, {
          requestId,
          direction: payload.direction,
          sourceUrl: payload.sourceUrl ?? "",
          sourcePath: payload.sourcePath ?? "",
          targetUrl: payload.targetUrl ?? "",
          targetPath: payload.targetPath ?? "",
          totalBytes: BigInt(payload.totalBytes),
          expectedSha256: payload.expectedSha256 ?? "",
          transferId: payload.transferId ?? requestId,
          workflowInput: payload.workflowInput ?? false,
          uploadId: payload.uploadId ?? "",
          commitToken: payload.commitToken ?? "",
          partSize: BigInt(payload.partSize ?? 0),
        }),
      },
    });
    return this.pushInteraction(agentId, msg);
  }

  pushFileTransferCancel(agentId: string, requestId: string): boolean {
    const msg = create(ServerMessageSchema, {
      payload: {
        case: "fileTransferCancel",
        value: create(FileTransferCancelSchema, { requestId, discardDownloadPartial: true }),
      },
    });
    return this.pushInteraction(agentId, msg);
  }

  pushReleaseSandboxPvc(agentId: string, jobId: string): boolean {
    return this.pushToAgent(
      agentId,
      create(ServerMessageSchema, {
        payload: {
          case: "releaseSandboxPvc",
          value: create(ReleaseJobWorkRootSchema, { jobId }),
        },
      }),
    );
  }
  pushReleaseJobWorkRoot(agentId: string, jobId: string): boolean {
    return this.pushToAgent(
      agentId,
      create(ServerMessageSchema, {
        payload: {
          case: "releaseJobWorkRoot",
          value: create(ReleaseJobWorkRootSchema, { jobId }),
        },
      }),
    );
  }

  /**
   * Push the presigned multipart part URLs the agent requested back to it,
   * correlated by `requestId`. Returns true if queued, false if the agent
   * is not currently connected.
   */
  pushPartUrlsResponse(
    agentId: string,
    requestId: string,
    urls: { partNumber: number; url: string }[],
    correlationId = "",
    uploadId = "",
  ): boolean {
    const msg = create(ServerMessageSchema, {
      payload: {
        case: "partUrlsResponse",
        value: create(PartUrlsResponseSchema, {
          requestId,
          correlationId,
          uploadId,
          urls: urls.map((u) => create(PartUrlSchema, { partNumber: u.partNumber, url: u.url })),
        }),
      },
    });
    return this.pushToAgent(agentId, msg);
  }

  pushSoftwareOperation(
    agentId: string,
    payload: {
      operationId: string;
      action: SoftwareOperationAction;
      spec: string;
      requestedBy: string;
      spackMaterialTicket?: string;
      spackManifestDigest?: string;
      durableReplay?: boolean;
      federationJobId?: string;
    },
  ): boolean {
    if (payload.durableReplay && !this.supportsSoftwareOperationReplay(agentId)) return false;
    if (payload.federationJobId && !this.supportsFederationInstallation(agentId)) return false;
    if (payload.spackMaterialTicket) {
      const channel = this.channels.get(agentId);
      if (!channel?.spackMaterialDeliveryV1 || !channel.verifiedCertFingerprint) return false;
    }
    const msg = create(ServerMessageSchema, {
      payload: {
        case: "softwareOperationRequest",
        value: create(SoftwareOperationRequestSchema, payload),
      },
    });
    return this.pushToAgent(agentId, msg);
  }
}

interface CancellationWaiter {
  revokedEpoch: number;
  resolve: () => void;
}

/**
 * Durable Server→Agent cancellation delivery. The pending record is independent
 * of an Agent stream, so a disconnected Agent receives the same cancellation
 * after it registers again.
 */
export class JobCancellationOutbox {
  private readonly waiters = new Map<string, Set<CancellationWaiter>>();
  private timer?: ReturnType<typeof setInterval>;
  private delivering?: Promise<void>;

  constructor(
    private readonly db: PgDb,
    private readonly dispatcher: Pick<AgentDispatcher, "pushCancelJob">,
  ) {}

  async enqueue(agentId: string, jobId: string, revokedEpoch: number): Promise<void> {
    await enqueueJobCancellation(this.db, { agentId, jobId, revokedEpoch });
  }

  start() {
    if (this.timer) return;
    const tick = () => {
      if (this.delivering) return;
      this.delivering = this.redeliver()
        .then(() => {})
        .catch(() => {
          logger.warn("Job cancellation delivery failed; durable intents remain pending");
        })
        .finally(() => {
          this.delivering = undefined;
        });
    };
    this.timer = setInterval(tick, 10000);
    this.timer.unref();
    tick();
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.delivering;
  }

  async deliverJob(jobId: string): Promise<number> {
    const rows = await this.db
      .select()
      .from(jobCancellations)
      .where(eq(jobCancellations.jobId, jobId));
    for (const row of rows)
      if (!row.acknowledgedAt)
        this.dispatcher.pushCancelJob(row.agentId, row.jobId, row.revokedEpoch);
    return rows.length;
  }

  async redeliver(agentId?: string): Promise<number> {
    const rows = await this.db
      .select({
        agentId: jobCancellations.agentId,
        jobId: jobCancellations.jobId,
        revokedEpoch: jobCancellations.revokedEpoch,
      })
      .from(jobCancellations)
      .where(
        and(
          agentId ? eq(jobCancellations.agentId, agentId) : undefined,
          isNull(jobCancellations.acknowledgedAt),
        ),
      )
      .orderBy(asc(jobCancellations.createdAt), asc(jobCancellations.id));
    for (const row of rows) {
      this.dispatcher.pushCancelJob(row.agentId, row.jobId, row.revokedEpoch);
    }
    return rows.length;
  }

  async acknowledge(
    agentId: string,
    jobId: string,
    revokedEpoch: number,
    installationsStopped = false,
  ): Promise<boolean> {
    assertCancellationEpoch(revokedEpoch);
    const [updated] = await this.db
      .update(jobCancellations)
      .set({ acknowledgedAt: new Date() })
      .where(
        and(
          eq(jobCancellations.agentId, agentId),
          eq(jobCancellations.jobId, jobId),
          eq(jobCancellations.revokedEpoch, revokedEpoch),
          installationsStopped ? undefined : eq(jobCancellations.requiresInstallationStop, false),
          isNull(jobCancellations.acknowledgedAt),
        ),
      )
      .returning({ revokedEpoch: jobCancellations.revokedEpoch });
    if (updated) {
      this.resolveWaiters(jobId, updated.revokedEpoch);
      return true;
    }

    const [existing] = await this.db
      .select({ revokedEpoch: jobCancellations.revokedEpoch })
      .from(jobCancellations)
      .where(
        and(
          eq(jobCancellations.agentId, agentId),
          eq(jobCancellations.jobId, jobId),
          eq(jobCancellations.revokedEpoch, revokedEpoch),
          installationsStopped ? undefined : eq(jobCancellations.requiresInstallationStop, false),
          isNotNull(jobCancellations.acknowledgedAt),
        ),
      )
      .limit(1);
    if (!existing) return false;
    this.resolveWaiters(jobId, existing.revokedEpoch);
    return true;
  }

  async waitForAcknowledgement(jobId: string, revokedEpoch: number): Promise<void> {
    assertCancellationEpoch(revokedEpoch);
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const waiter = this.addWaiter(jobId, revokedEpoch);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const rows = await this.db
          .select()
          .from(jobCancellations)
          .where(eq(jobCancellations.jobId, jobId));
        if (
          rows.length &&
          rows.every((row) => row.revokedEpoch >= revokedEpoch && row.acknowledgedAt)
        )
          return;
        // Another Server can receive the ACK; re-read durable state instead of waiting only in memory.
        await Promise.race([
          waiter.promise,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, 1000);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
        this.removeWaiter(jobId, waiter.entry);
      }
    }
    throw new Error("Job cancellation acknowledgement pending; recovery must retry");
  }

  private addWaiter(
    jobId: string,
    revokedEpoch: number,
  ): { entry: CancellationWaiter; promise: Promise<void> } {
    let resolve!: () => void;
    const promise = new Promise<void>((settle) => {
      resolve = settle;
    });
    const entry = { revokedEpoch, resolve };
    const waiters = this.waiters.get(jobId) ?? new Set<CancellationWaiter>();
    waiters.add(entry);
    this.waiters.set(jobId, waiters);
    return { entry, promise };
  }

  private removeWaiter(jobId: string, entry: CancellationWaiter): void {
    const waiters = this.waiters.get(jobId);
    if (!waiters) return;
    waiters.delete(entry);
    if (waiters.size === 0) this.waiters.delete(jobId);
  }

  private resolveWaiters(jobId: string, revokedEpoch: number): void {
    const waiters = this.waiters.get(jobId);
    if (!waiters) return;
    for (const waiter of [...waiters]) {
      if (waiter.revokedEpoch <= revokedEpoch) {
        waiters.delete(waiter);
        waiter.resolve();
      }
    }
    if (waiters.size === 0) this.waiters.delete(jobId);
  }
}

export class JobWorkRootReleaseOutbox {
  constructor(
    private readonly db: PgDb,
    private readonly dispatcher: Pick<AgentDispatcher, "pushReleaseJobWorkRoot"> &
      Partial<Pick<AgentDispatcher, "pushReleaseSandboxPvc">>,
  ) {}

  async enqueuePvc(agentId: string, jobId: string) {
    await this.db.transaction(async (tx) => {
      const [job] = await tx
        .select({ id: jobs.id, agentId: jobs.agentId, sandboxExecution: jobs.sandboxExecution })
        .from(jobs)
        .where(
          and(
            eq(jobs.id, jobId),
            eq(jobs.agentId, agentId),
            inArray(jobs.status, ["completed", "failed", "cancelled"]),
          ),
        )
        .for("share");
      if (job) await enqueueTerminalSandboxPvc(tx, job);
    });
    await this.redeliverPvc(agentId);
  }
  async redeliverPvc(agentId: string) {
    if (!this.dispatcher.pushReleaseSandboxPvc) return;
    const due = this.db
      .select({ jobId: sandboxPvcReleases.jobId })
      .from(sandboxPvcReleases)
      .where(
        and(eq(sandboxPvcReleases.agentId, agentId), isNull(sandboxPvcReleases.acknowledgedAt)),
      )
      .orderBy(
        sql`${sandboxPvcReleases.lastAttemptAt} nulls first`,
        asc(sandboxPvcReleases.createdAt),
        asc(sandboxPvcReleases.jobId),
      )
      .limit(128)
      .for("update", { skipLocked: true });
    const rows = await this.db
      .update(sandboxPvcReleases)
      .set({ lastAttemptAt: new Date() })
      .where(inArray(sandboxPvcReleases.jobId, due))
      .returning({ jobId: sandboxPvcReleases.jobId });
    for (const row of rows) this.dispatcher.pushReleaseSandboxPvc(agentId, row.jobId);
  }
  async acknowledgePvc(agentId: string, jobId: string) {
    await this.db
      .update(sandboxPvcReleases)
      .set({ acknowledgedAt: new Date() })
      .where(
        and(
          eq(sandboxPvcReleases.agentId, agentId),
          eq(sandboxPvcReleases.jobId, jobId),
          isNull(sandboxPvcReleases.acknowledgedAt),
        ),
      );
  }

  async enqueue(agentId: string, jobId: string): Promise<void> {
    await this.db
      .insert(jobWorkRootReleases)
      .values({ agentId, jobId })
      .onConflictDoNothing({ target: jobWorkRootReleases.jobId });
  }

  async redeliver(agentId: string): Promise<number> {
    const rows = await this.db
      .select({ jobId: jobWorkRootReleases.jobId })
      .from(jobWorkRootReleases)
      .where(
        and(eq(jobWorkRootReleases.agentId, agentId), isNull(jobWorkRootReleases.acknowledgedAt)),
      )
      .orderBy(asc(jobWorkRootReleases.createdAt), asc(jobWorkRootReleases.jobId));
    for (const row of rows) {
      this.dispatcher.pushReleaseJobWorkRoot(agentId, row.jobId);
    }
    return rows.length;
  }

  async acknowledge(agentId: string, jobId: string): Promise<boolean> {
    const [updated] = await this.db
      .update(jobWorkRootReleases)
      .set({ acknowledgedAt: new Date() })
      .where(
        and(
          eq(jobWorkRootReleases.agentId, agentId),
          eq(jobWorkRootReleases.jobId, jobId),
          isNull(jobWorkRootReleases.acknowledgedAt),
        ),
      )
      .returning({ jobId: jobWorkRootReleases.jobId });
    if (updated) return true;

    const [existing] = await this.db
      .select({ jobId: jobWorkRootReleases.jobId })
      .from(jobWorkRootReleases)
      .where(
        and(
          eq(jobWorkRootReleases.agentId, agentId),
          eq(jobWorkRootReleases.jobId, jobId),
          isNotNull(jobWorkRootReleases.acknowledgedAt),
        ),
      )
      .limit(1);
    return existing !== undefined;
  }
}

function assertCancellationEpoch(revokedEpoch: number): void {
  if (!Number.isSafeInteger(revokedEpoch) || revokedEpoch < 0) {
    throw new Error("Cancellation revoked epoch must be a non-negative safe integer");
  }
}

function dataDeliveryMethodToProto(method: ResolvedDataDelivery["method"]): DataDeliveryMethod {
  switch (method) {
    case "object-download":
      return DataDeliveryMethod.OBJECT_DOWNLOAD;
    case "stage-copy":
      return DataDeliveryMethod.STAGE_COPY;
    case "readonly-mount":
      return DataDeliveryMethod.READONLY_MOUNT;
  }
}

export function dataDeliveryToProto(delivery: ResolvedDataDelivery) {
  return create(DataDeliveryBindingSchema, {
    bindingId: delivery.bindingId,
    locationId: delivery.locationId,
    assetId: delivery.assetId,
    versionId: delivery.versionId,
    manifestDigest: delivery.manifestDigest,
    selectedEntries: delivery.selectedEntries.map((entry) =>
      create(DataDeliveryEntrySchema, {
        path: entry.path,
        sha256: entry.sha256,
        sizeBytes: BigInt(entry.sizeBytes),
        objectDownloadUrl: entry.objectDownloadUrl ?? "",
      }),
    ),
    stagePath: delivery.stagePath,
    method: dataDeliveryMethodToProto(delivery.method),
    managedRootId: delivery.managedRootId ?? "",
    relativePath: delivery.relativePath ?? "",
    restricted: delivery.restricted,
    leaseId: delivery.leaseId,
    leaseExpiresAtUnixMs: BigInt(delivery.leaseExpiresAtUnixMs),
  });
}
