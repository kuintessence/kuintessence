import { readFile } from "node:fs/promises";
import { createSecureServer, createServer } from "node:http2";
import {
  agentCerts,
  createPgDb,
  meteringCronPeriods,
  type PgDb,
  SpackMaterialReferences,
  userOrgMemberships,
  users,
  workflowTemplates,
} from "@kuintessence/db";
import {
  AppError,
  createLogger,
  decideSpackPolicy,
  ErrorCode,
  type RoleName,
  usecase,
  WorkflowExecutionInterrupted,
  type WorkflowPlacementConfig,
  WorkflowPlacementConfigSchema,
} from "@kuintessence/shared";
import { MediaAge } from "@kuintessence/shared/federation/media-age";
import { and, eq, gt } from "drizzle-orm";
import { Hono } from "hono";
import { upgradeWebSocket, websocket } from "hono/bun";
import { cors } from "hono/cors";
import nodemailer from "nodemailer";
import { ensureCa } from "./auth/ca";
import { createCertIssuanceService } from "./auth/cert-service";
import { createAgentProviderOrgResolver } from "./auth/ownership";
import { createPgAgentCertLookup, createPgCertStore } from "./auth/pg-cert-store";
import { makePgSshRowLoader } from "./auth/ssh-credential-store";
import { makeVaultResolver } from "./auth/ssh-credential-vault";
import { insertRecordingRow, sweepOldRecordings } from "./auth/ssh-recording-store";
import { bootstrapSsoConfig } from "./auth/sso-bootstrap";
import {
  parseTrustedProxyCidrs,
  RESOLVED_CLIENT_IP_HEADER,
  resolveHttpClientIp,
} from "./auth/trusted-proxy";
import {
  jobProviderTuple,
  jobSubmissionTuples,
  sshSessionAgentTuple,
  sshSessionOpenerTuple,
  sshSessionPlatformTuple,
} from "./authz/projection";
import { AuthzService, type AuthzTuple } from "./authz/service";
import { loadServerConfig } from "./config";
import { createPgEventBus } from "./events/pg-event-bus";
import { FederationAccountingCollection } from "./federation/accounting-collection";
import { FederationAdjustmentService } from "./federation/adjustment";
import { FederationAgreementExchange } from "./federation/agreement-exchange";
import { FederationAgreementService } from "./federation/agreements";
import { FederationArbitrationContextService } from "./federation/arbitration-context";
import { FederationArbitrationDecisionService } from "./federation/arbitration-decision";
import { FederationArbitrationDecisionDelivery } from "./federation/arbitration-decision-delivery";
import { FederationArbitrationExecutionExchange } from "./federation/arbitration-execution";
import { FederationArbitrationPolicyService } from "./federation/arbitration-policy";
import { FederationArbitrationResolutionService } from "./federation/arbitration-resolution";
import { FederationArbitrationReviewService } from "./federation/arbitration-review";
import { FederationArbitrationRevocationDelivery } from "./federation/arbitration-revocations";
import { FederationAssetService } from "./federation/assets";
import { FederationAttestationService } from "./federation/attestation";
import { UnixAttestationClient } from "./federation/attestation-client";
import { FederationAttestationWorker } from "./federation/attestation-worker";
import { FederationBillingService } from "./federation/billing";
import { FederationCancellationMonitor } from "./federation/cancellation-monitor";
import { FederationCaseArbitrationDecisionService } from "./federation/case-arbitration-decisions";
import { UnixCaseClient } from "./federation/case-client";
import { FederationCaseRevocationDelivery } from "./federation/case-revocations";
import { FederationCaseSubmissionService } from "./federation/case-submissions";
import { FederationClosingAutomation } from "./federation/closing-automation";
import { FederationClosingPolicyService } from "./federation/closing-policy";
import { FederationClusterQueueService } from "./federation/cluster-queues";
import { FederationCommercialAgreementService } from "./federation/commercial-agreements";
import { FederationCommercialApprovalExchange } from "./federation/commercial-approval-exchange";
import { UnixCommercialClient } from "./federation/commercial-client";
import { FederationCommercialExecutionService } from "./federation/commercial-execution";
import { FederationCommercialSubmissionService } from "./federation/commercial-submissions";
import { FederationCommercialWorker } from "./federation/commercial-worker";
import { FederationCompletionCapacity } from "./federation/completion-capacity";
import { FederationDataDispatch } from "./federation/data-dispatch";
import { createFederationDatasetPreflight } from "./federation/dataset-preflight";
import { FederationDatasetPublicationService } from "./federation/dataset-publication";
import { FederationDatasetUseClient } from "./federation/dataset-use-client";
import { FederationDatasetUseResponder } from "./federation/dataset-use-exchange";
import { FederationDatasetUsePolicies } from "./federation/dataset-use-policies";
import { FederationDatasetUseWorker } from "./federation/dataset-use-worker";
import { FederationDisclosureService } from "./federation/disclosure";
import { FederationEvidenceService } from "./federation/disclosure-delivery";
import { FederationDisclosurePolicyService } from "./federation/disclosure-policy";
import { FederationDispatchAuthorization } from "./federation/dispatch-authorization";
import { FederationDisputeDelivery } from "./federation/dispute-delivery";
import { FederationDisputeFreezeExchange } from "./federation/dispute-freeze-exchange";
import { FederationDisputeResolutionService } from "./federation/dispute-resolution";
import { FederationDisputeService } from "./federation/disputes";
import { FederationExecutionAutomation } from "./federation/execution-automation";
import {
  FederationExecutionBindingService,
  loadFederationWorkflowBinding,
  queueFederationWorkflow,
} from "./federation/execution-binding";
import { FederationExecutionConfirmationService } from "./federation/execution-confirmation";
import { FederationExecutionMonitor } from "./federation/execution-monitor";
import { FederationExecutionStopService } from "./federation/execution-stop";
import { FederationExecutionTerminalService } from "./federation/execution-terminal";
import { FederationTerminalExchange } from "./federation/execution-terminal-exchange";
import { FederationCommercialHistoryService } from "./federation/history-recovery";
import { FederationInputImports } from "./federation/input-imports";
import { FederationInputPublication } from "./federation/input-publication";
import { FederationInputReader } from "./federation/input-reader";
import {
  FederationInputStorage,
  type FederationInputStorageBackend,
} from "./federation/input-storage";
import { FederationInputTransfers } from "./federation/input-transfers";
import { FederationInputTransport } from "./federation/input-transport";
import { FederationInputWorker } from "./federation/input-worker";
import { FederationJobService } from "./federation/jobs";
import { FederationMarketService } from "./federation/market";
import { UnixMarketClient } from "./federation/market-client";
import { FederationMarketRequestService } from "./federation/market-requests";
import { FederationMaterialExchange } from "./federation/material-exchange";
import { FederationMediaExportOperations } from "./federation/media-export-operations";
import { FederationMediaExportTransport } from "./federation/media-export-transport";
import { FederationMediaExportService } from "./federation/media-exports";
import { FederationMediaImportOperations } from "./federation/media-import-operations";
import { FederationMediaImportTransport } from "./federation/media-import-transport";
import {
  FederationMediaKeyRequester,
  FederationMediaKeyResponder,
} from "./federation/media-key-exchange";
import { FederationMediaLogistics } from "./federation/media-logistics";
import { FederationMediaPackageService } from "./federation/media-packages";
import {
  FederationMediaReceiptReceiver,
  FederationMediaReceiptSender,
} from "./federation/media-receipts";
import { FederationMediaUploadTransport } from "./federation/media-upload-transport";
import { FederationOutboundService, FederationOutboundWorker } from "./federation/outbound";
import { createFederationPackageResolver } from "./federation/package-resolver";
import { FederationPaymentService } from "./federation/payment";
import {
  configureFederationLabDefaults,
  FederationPermissionService,
} from "./federation/permissions";
import { FederationPreparationService } from "./federation/preparation";
import { FederationPreparationWorker } from "./federation/preparation-worker";
import { FederationRefundService } from "./federation/refund";
import { FederationReservationPolicyService } from "./federation/reservation-policy";
import { FederationReservationProposalService } from "./federation/reservation-proposals";
import { FederationResultStorage } from "./federation/result-storage";
import { FederationResultTransport } from "./federation/result-transport";
import { FederationResultWorker } from "./federation/result-worker";
import { FederationResultResponder } from "./federation/results";
import {
  loadFederationCasePublications,
  loadFederationSender,
  loadFederationSigningKey,
  loadFederationStorageGuard,
  startFederationIngress,
} from "./federation/runtime";
import { FederationSettlementService } from "./federation/settlement";
import { FederationTaskMediaSources } from "./federation/task-media-source";
import { FederationTaskMediaTargets } from "./federation/task-media-target";
import { FederationTerminalAutomation } from "./federation/terminal-automation";
import { FederationTerminalPolicyService } from "./federation/terminal-policy";
import { FederationTrustRegistry } from "./federation/trust-registry";
import { FederationUsageService } from "./federation/usage";
import { FederationUsageExchange } from "./federation/usage-exchange";
import { FederationWorkflowExecutor } from "./federation/workflow-executor";
import { AgentSessions } from "./grpc/agent-sessions";
import {
  AgentDispatcher,
  JobCancellationOutbox,
  JobWorkRootReleaseOutbox,
} from "./grpc/dispatcher";
import { receiveInteraction } from "./grpc/interaction-receiver";
import { InteractionRelay, relayPath } from "./grpc/interaction-relay";
import { JobDispatchOutbox } from "./grpc/job-dispatch-outbox";
import { createGrpcConnectNodeHandler } from "./grpc/server";
import { attachGrpcTransportErrorHandlers } from "./grpc/transport-errors";
import { authMiddleware } from "./middleware/auth";
import { automationScopeMiddleware } from "./middleware/automation-scope";
import { createErrorHandler, createNotFoundHandler } from "./middleware/error-handler";
import { federationOrganizationContext } from "./middleware/federation-organization";
import { principalBinder } from "./middleware/principal-binder";
import { securityHeaders } from "./middleware/security-headers";
import { PreferenceService } from "./preferences/preference-service";
import { createActiveOrganizationRoutes } from "./routes/active-organization";
import { createAdminAgentRoutes } from "./routes/admin-agents";
import { createAdminAuthzRoutes } from "./routes/admin-authz";
import { createAdminBrandingRoutes } from "./routes/admin-branding";
import { createAdminDataMarketRoutes } from "./routes/admin-data-market";
import { createAdminDesensitizeRoutes } from "./routes/admin-desensitize";
import { createAdminFederationRoutes } from "./routes/admin-federation";
import { createAdminFederationClusterRoutes } from "./routes/admin-federation-clusters";
import { createAdminFederationPermissionRoutes } from "./routes/admin-federation-permissions";
import { createAdminFederationStorageRoutes } from "./routes/admin-federation-storage";
import { createAdminFileTransferAuditConfigRoutes } from "./routes/admin-file-transfer-audit-config";
import { createAdminSshCredentialRoutes } from "./routes/admin-ssh-credentials";
import { createAdminSshRecordingRoutes } from "./routes/admin-ssh-recordings";
import { createAdminSshSessionRoutes } from "./routes/admin-ssh-sessions";
import { createAdminSsoRoutes } from "./routes/admin-sso";
import { createAgentBinaryRoutes } from "./routes/agent-binaries";
import { createAgentPkiRoutes } from "./routes/agent-pki";
import { createAgentRegistrationRoutes } from "./routes/agent-registration";
import { createAgentSpackMaterialRoutes } from "./routes/agent-spack-materials";
import { createAgentRoutes } from "./routes/agents";
import { createAuditLogRoutes } from "./routes/audit-log";
import { createAuthRoutes } from "./routes/auth";
import { createAutomationCredentialRoutes } from "./routes/automation-credentials";
import { createComputeProviderRoutes } from "./routes/compute-providers";
import { buildCpRouter } from "./routes/cp";
import { createDataMarketRoutes } from "./routes/data-market";
import { dslRoutes } from "./routes/dsl";
import { createFederationAgreementRoutes } from "./routes/federation-agreements";
import { createFederationAssetRoutes } from "./routes/federation-assets";
import { createFederationCasePublicationRoutes } from "./routes/federation-case-publications";
import { createFederationCommercialRoutes } from "./routes/federation-commercial";
import { createFederationEvidenceRoutes } from "./routes/federation-evidence";
import { createFederationMarketRoutes } from "./routes/federation-market";
import { createFederationMediaRoutes } from "./routes/federation-media";
import { createFederationOutboundRoutes } from "./routes/federation-outbound";
import { createFileRoutes } from "./routes/files";
import { healthRoutes } from "./routes/health";
import { createInterconnectRoutes } from "./routes/interconnect";
import {
  assertUsecaseLicenseRequirements,
  createJobRoutes,
  requireCanonicalJobActor,
  submitJobSpec,
} from "./routes/jobs";
import { createMeCapabilityRoutes } from "./routes/me-capabilities";
import { buildMeteringRouter, DrizzleWebhookRepository } from "./routes/metering";
import { createMetricsRoutes, recordRequest } from "./routes/metrics";
import { createNetDriveRoutes } from "./routes/netdrive";
import { createNotificationRoutes } from "./routes/notifications";
import { createPlatformUserRoutes } from "./routes/platform-users";
import { createPreferenceRoutes } from "./routes/preferences";
import { createQueueRoutes } from "./routes/queues";
import { createRegistryTokenRoutes } from "./routes/registry-token";
import { createSandboxAccountRoutes } from "./routes/sandbox-accounts";
import { createSandboxPolicyRoutes } from "./routes/sandbox-policy";
import { createSandboxScriptRoutes } from "./routes/sandbox-scripts";
import { createSchedulerRoutes } from "./routes/scheduler";
import { siteDiagnosticsRoutes } from "./routes/site-diagnostics";
import { createSiteReleaseRoutes } from "./routes/site-releases";
import { createSoftwareRoutes } from "./routes/software";
import { createSshRoutes } from "./routes/ssh";
import { createStorageRoutes } from "./routes/storage";
import { createTerminalRoutes } from "./routes/terminal";
import { createWorkflowRoutes } from "./routes/workflows";
import { createWsRoutes } from "./routes/ws";
import { QueueWaitAggregator } from "./scheduler/queue-wait-aggregator";
import { reconcileStaleAgentHeartbeats } from "./services/agent-heartbeat-sweeper";
import { AgentManager } from "./services/agent-manager";
import { AgentRegistrationService } from "./services/agent-registration";
import { AgentUpdateService } from "./services/agent-update";
import { writeAudit } from "./services/audit-log-writer";
import { ClusterFileRootService } from "./services/cluster-file-root";
import { ComputeProviderService } from "./services/compute-providers";
import { buildCpBindings } from "./services/cp-bindings";
import { CpConsoleService } from "./services/cp-console";
import {
  DataDeliveryResolver,
  RestrictedSandboxDeliveryBinder,
  revokeDataDeliveryJobs,
} from "./services/data-delivery";
import {
  DataDeliveryRevocationOutbox,
  DataGrantRevocationCoordinator,
} from "./services/data-delivery-revocations";
import { DataDisclosurePolicyService } from "./services/data-disclosure-policies";
import { PgDataImportCoordinator } from "./services/data-import-coordinator-drizzle";
import { DataMarketService, type DataUploadPort } from "./services/data-market";
import { PgDataMarketRepository } from "./services/data-market-repository-drizzle";
import {
  DataMarketObjectUploadService,
  PgDataMarketObjectUploadRepository,
  UnavailableDataMarketUploadPort,
} from "./services/data-market-upload";
import {
  DataPrerequisitePlacementGate,
  DataPrerequisitePlanner,
} from "./services/data-prerequisite";
import { PgDataPrerequisiteRepository } from "./services/data-prerequisite-repository-drizzle";
import { DataReplicaCoordinator } from "./services/data-replica";
import { DataScanCoordinator, PgDataScanCertificateLookup } from "./services/data-scan-coordinator";
import { createPgDataSelectionValidator } from "./services/data-selection-validation";
import { FileService } from "./services/file-service";
import { InterconnectService } from "./services/interconnect";
import { JobLogAccessAuditor } from "./services/job-log-access-auditor";
import { JobLogsService } from "./services/job-logs-service";
import { JobService } from "./services/job-service";
import {
  LicenseRuntimeGovernanceService,
  PgGovernanceRepository,
} from "./services/license-runtime-governance";
import { MeteringService } from "./services/metering";
import { MeteringAggregator } from "./services/metering-aggregator";
import { createMeteringBundle } from "./services/metering-binding";
import { MeteringCron } from "./services/metering-cron";
import { runDueMeteringPeriods } from "./services/metering-cron-period";
import { DrizzleMeteringRepository } from "./services/metering-repository-drizzle";
import { WebhookDispatcher } from "./services/metering-webhook";
import { MeteringWebhookEmitter } from "./services/metering-webhook-emitter";
import { MeteringWorkflowAttributionService } from "./services/metering-workflow-attribution";
import { ModuleInventoryService } from "./services/module-inventory";
import { ModuleScanService } from "./services/module-scan";
import { NetDriveService } from "./services/netdrive";
import { createAuthorizedNetDriveDownloadMint } from "./services/netdrive-download-authorizer";
import { enqueueNotification, NotificationService } from "./services/notifications";
import { PgFileTransferStore } from "./services/pg-file-transfer-store";
import { PlacementOrchestrator } from "./services/placement-orchestrator";
import { PgPlacementPlanStore, PlacementPlanService } from "./services/placement-plan";
import { QueueInventoryService } from "./services/queue-inventory";
import { QueueObservabilityService } from "./services/queue-observability";
import { QueueRegistryService } from "./services/queue-registry";
import { SandboxArtifactReleaseService } from "./services/sandbox-artifact-release";
import { SandboxExecutionResolver } from "./services/sandbox-execution-resolver";
import { SandboxExecutionStatsService } from "./services/sandbox-execution-stats";
import { SandboxManifestSigner } from "./services/sandbox-manifest-signer";
import { SandboxNodeExecutor } from "./services/sandbox-node-executor";
import { SandboxPolicyService } from "./services/sandbox-policy";
import { ShellExecRegistry } from "./services/shell-exec-registry";
import { authorizeRejection, maintenanceEvidence } from "./services/site-blockers";
import { createSiteDiagnosticsService } from "./services/site-diagnostics";
import { SoftwareAvailabilityService } from "./services/software-availability";
import { SshGateway } from "./services/ssh-gateway";
import { makeObjectStoreRecordingSink } from "./services/ssh-recording";
import { SshSessionDirectory } from "./services/ssh-session-directory";
import { captureDailyStorage } from "./services/storage-metering";
import { StorageQuotaService } from "./services/storage-quota";
import { TerminalService } from "./services/terminal-service";
import { TransferRegistry } from "./services/transfer-registry";
import { TransferRunner } from "./services/transfer-runner";
import { PgTransferSessionStore } from "./services/transfer-session-store";
import { assertUsecasePackageExecutionAccess } from "./services/usecase-execution-authorizer";
import { PgArtifactStore, WorkflowArtifactService } from "./services/workflow-artifact";
import {
  publishSandboxArtifactFile,
  WorkflowArtifactFiles,
} from "./services/workflow-artifact-files";
import { registerWorkflowAuthorization } from "./services/workflow-authorization";
import { createWorkflowPlacementBuilder } from "./services/workflow-placement-builder";
import {
  InstalledRegistry,
  PgAgentMetricsRecorder,
  PolicyPusher,
  PolicyStore,
  SoftwareOperationService,
} from "./software-governance";
import { SoftwareMirrorWorker } from "./software-governance/mirror-worker";
import { resolveEffectiveSpackPolicy } from "./software-governance/operation-service";
import { SourceAuditProofs } from "./software-governance/source-audit-proofs";
import {
  canOperateSpackAgent,
  createSpackDeliveryAccess,
} from "./software-governance/spack-delivery-access";
import { SpackMaterialDelivery } from "./software-governance/spack-material-delivery";
import { createRealMinioBackend, loadMinioConfigFromEnv } from "./storage/minio-client";
import { WorkflowAsyncRunner } from "./workflow/async-runner";
import { cancelWorkflowJobs } from "./workflow/cancel-jobs";
import { createDatasetPreflight, type DatasetPreflightDeps } from "./workflow/dataset-preflight";
import { createDbPackageStore } from "./workflow/db-package-store";
import { WorkflowDraftService } from "./workflow/draft-service";
import { readWorkflowPublishedFiles, saveWorkflowPublishedFiles } from "./workflow/execution-jobs";
import {
  type LeasedWorkflowJournal,
  WorkflowExecutionJournalStore,
} from "./workflow/execution-journal";
import { createFileStager } from "./workflow/file-stager";
import { publishGeneratedFiles } from "./workflow/generated-files";
import { completionFromJob, JobCompletionRegistry } from "./workflow/job-completion-registry";
import { createJobSubmitter } from "./workflow/job-submitter";
import {
  PgWorkflowNamedReferenceRepository,
  WorkflowNamedReferenceResolver,
} from "./workflow/named-reference-resolver";
import {
  PgPublicationStore,
  type PublicationFile,
  type PublicationInput,
  publicationRunAllowsDelivery,
  WorkflowOutputPublisher,
} from "./workflow/output-publication";
import {
  PgPublicationIntentStore,
  WorkflowPublicationIntentRecovery,
} from "./workflow/output-publication-intent";
import { type OutputTransferInput, waitForOutputTransfer } from "./workflow/output-transfer";
import { createPackageResolver } from "./workflow/package-resolver";
import { parseWorkflowYaml } from "./workflow/parser";
import { pgOutputTransferStore } from "./workflow/pg-output-transfer-store";
import { constrainWorkflowResources } from "./workflow/resource-limits";
import { WorkflowRunRegistry } from "./workflow/run-registry";
import { createWorkflowRunner } from "./workflow/runner";
import { stageWorkflowInputs } from "./workflow/stage-inputs";
import { submitWorkflowJob } from "./workflow/submit-job";

const config = loadServerConfig();
const logger = createLogger("server", config.LOG_LEVEL);
const runtimeGlobal = globalThis as typeof globalThis & { __kuintessenceServerDb?: PgDb };
const db =
  config.NODE_ENV === "development" && runtimeGlobal.__kuintessenceServerDb
    ? runtimeGlobal.__kuintessenceServerDb
    : createPgDb(config.DATABASE_URL, {
        max: config.DB_MAX_CONNECTIONS,
        idle_timeout: config.DB_IDLE_TIMEOUT_SEC,
      });
if (config.NODE_ENV === "development") runtimeGlobal.__kuintessenceServerDb = db;

const jobLogAccessAuditor = new JobLogAccessAuditor(async (event) => {
  await writeAudit(db, {
    actor: event.actorUserId,
    action: "job.logs.read",
    target: `job:${event.jobId}`,
    diff: { after: { access: event.access, scope: event.scope } },
  });
});

async function resolveRecordingActorUserId(actor: string): Promise<string | null> {
  const [byEmail] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, actor))
    .limit(1);
  if (byEmail) return byEmail.id;
  const [byId] = await db.select({ id: users.id }).from(users).where(eq(users.id, actor)).limit(1);
  return byId?.id ?? null;
}

// PostgreSQL distributes committed status events to each Server.
const { bus: eventBus, close: closeEventBus } = await createPgEventBus(db.$client);

const sessionDb = createPgDb(config.DATABASE_URL, {
  max: config.DB_MAX_CONNECTIONS,
  idle_timeout: config.DB_IDLE_TIMEOUT_SEC,
});
const agentSessions = new AgentSessions(
  sessionDb,
  config.AGENT_HEARTBEAT_TIMEOUT_SEC,
  config.AGENT_RELAY_ORIGIN,
);
const preferenceService = new PreferenceService(db);
const dispatcher = new AgentDispatcher();
const agentUpdates = new AgentUpdateService(db, dispatcher);
const jobCancellationOutbox = new JobCancellationOutbox(db, dispatcher);
let federationDispatchAuthorization: FederationDispatchAuthorization | undefined;
let federationDataDispatch = new FederationDataDispatch(db);
const jobDispatchOutbox = new JobDispatchOutbox(
  db,
  dispatcher,
  async (runId, target) => {
    if (!federationDispatchAuthorization)
      throw new WorkflowExecutionInterrupted("Federation dispatch authorization is unavailable", {
        retryable: false,
      });
    return federationDispatchAuthorization.prepare(runId, target);
  },
  async (agentId, message) => {
    return federationDataDispatch.prepare(agentId, message);
  },
  (manifest) => {
    if (!sandboxManifestSigner)
      throw new WorkflowExecutionInterrupted("Sandbox signature renewal is unavailable");
    return sandboxManifestSigner.sign(manifest);
  },
);
const jobWorkRootReleaseOutbox = new JobWorkRootReleaseOutbox(db, dispatcher);
const dataScanCoordinator = new DataScanCoordinator(
  new PgDataImportCoordinator(db),
  dispatcher,
  new PgDataScanCertificateLookup(db),
);
await dataScanCoordinator.recoverPending();
const terminalService = new TerminalService(db, config.JWT_SECRET, config.TERMINAL_RETENTION_DAYS);
const sweepTerminals = () =>
  terminalService.cleanup().catch(() => logger.warn("Terminal session expiry sweep failed"));
await sweepTerminals();
const terminalExpiryTimer = setInterval(sweepTerminals, 3600000);
const shellExecRegistry = new ShellExecRegistry();
const moduleScan = new ModuleScanService(db, dispatcher, shellExecRegistry);
let scanning = false;
const moduleScanTimer = setInterval(async () => {
  if (scanning) return;
  scanning = true;
  try {
    await moduleScan.tick();
  } catch (err) {
    logger.warn({ err }, "Module scan scheduler failed");
  } finally {
    scanning = false;
  }
}, 15_000);
moduleScanTimer.unref();

const transferRegistry = new TransferRegistry();
const jobLogsService = new JobLogsService(dispatcher);
const fileTransferStore = new PgFileTransferStore(db, agentSessions.serverId);
const fileService = new FileService(fileTransferStore);
fileService.attachShell(dispatcher, shellExecRegistry);

const authzService = new AuthzService({
  mode: config.AUTHZ_MODE,
  endpoint: config.AUTHZ_SPICEDB_ENDPOINT,
  token: config.AUTHZ_SPICEDB_TOKEN,
  schemaPath: config.AUTHZ_SCHEMA_PATH,
  db,
  logger,
  platformAdminDegrade: config.AUTHZ_PLATFORM_ADMIN_DEGRADE,
});
const agentManager = new AgentManager(db, authzService, {
  computeHealthMaxAgeSec: config.COMPUTE_HEALTH_MAX_AGE_SEC,
  computeHealthMaxFutureSkewSec: config.COMPUTE_HEALTH_MAX_FUTURE_SKEW_SEC,
});
await reconcileStaleAgentHeartbeats(agentManager, config.AGENT_HEARTBEAT_TIMEOUT_SEC, logger);
if (config.AGENT_HEARTBEAT_SWEEP_INTERVAL_SEC > 0) {
  setInterval(() => {
    reconcileStaleAgentHeartbeats(agentManager, config.AGENT_HEARTBEAT_TIMEOUT_SEC, logger).catch(
      (err) => logger.error({ err }, "Agent heartbeat reconciliation failed"),
    );
  }, config.AGENT_HEARTBEAT_SWEEP_INTERVAL_SEC * 1_000).unref?.();
}
const queueInventory = new QueueInventoryService(db, {
  maxAgeSec: config.QUEUE_INVENTORY_MAX_AGE_SEC,
  maxFutureSkewSec: config.QUEUE_INVENTORY_MAX_FUTURE_SKEW_SEC,
});
const queueRegistry = new QueueRegistryService(db, authzService, {
  inventory: queueInventory,
  validationMode: config.QUEUE_VALIDATION_MODE,
});
const clusterFileRootService = new ClusterFileRootService(db, authzService);
const storageQuotaService = new StorageQuotaService(db);
if (config.AUTHZ_MODE !== "off") {
  try {
    await authzService.writeSchemaFromDisk();
    logger.info(
      { endpoint: config.AUTHZ_SPICEDB_ENDPOINT, mode: config.AUTHZ_MODE },
      "SpiceDB authorization schema loaded",
    );
    const recovered = await authzService.processOutbox(config.AUTHZ_OUTBOX_BATCH_SIZE);
    if (recovered.processed > 0 || recovered.dead > 0) {
      logger.info(recovered, "Processed SpiceDB authorization outbox after schema recovery");
    }
  } catch (err) {
    if (config.AUTHZ_MODE === "enforce") {
      throw err;
    }
    logger.warn({ err }, "SpiceDB authorization schema load failed in shadow mode");
  }
  if (config.AUTHZ_OUTBOX_INTERVAL_SEC > 0) {
    setInterval(() => {
      authzService
        .processOutbox(config.AUTHZ_OUTBOX_BATCH_SIZE)
        .then((result) => {
          if (result.processed > 0 || result.dead > 0) {
            logger.info(result, "Processed SpiceDB authorization outbox");
          }
        })
        .catch((err) => logger.warn({ err }, "SpiceDB authorization outbox failed"));
    }, config.AUTHZ_OUTBOX_INTERVAL_SEC * 1000).unref?.();
  }
}

// Metering subsystem (PRD F23). The composition-root factory
// returns the Drizzle-backed repository when a live DB is provided, so the
// production Server uses real Postgres while tests can still drop in the
// in-memory variant by calling `createMeteringBundle()` with no `db`.
const meteringBundle = createMeteringBundle({ db });
// Surface the wired service / aggregator so the route + cron wiring below
// (and any future CLI/admin tooling) can reuse the same instances.
export const meteringService = meteringBundle.service;
export const meteringAggregator = meteringBundle.aggregator;
const meteringWorkflowAttribution = new MeteringWorkflowAttributionService(db);

// JobService is constructed after the metering bundle so it can record compute
// usage on every terminal job transition (the metering producer). MeteringService
// structurally satisfies JobMeteringRecorder.
configureFederationLabDefaults(config.FEDERATION_PERMISSION_PRESET === "lab");
const jobService = new JobService(
  db,
  eventBus,
  meteringService,
  config.ECOSYSTEM_RELEASE_TRUSTED_KEYS,
);
const backfilledJobProviders = await jobService.backfillProviderSnapshots();
if (backfilledJobProviders > 0) {
  logger.info({ jobs: backfilledJobProviders }, "Backfilled job provider snapshots");
}

// Metering rollup cron. Ticks hourly with daily/monthly
// boundary detection. Started after the rest of bootstrap below so a
// startup failure during route mounting doesn't leave a dangling timer.
const webhookRepo = new DrizzleWebhookRepository(db);
const meteringCron = new MeteringCron({
  captureStorage: () => captureDailyStorage(db),
  summariesEnabled: config.METERING_WEBHOOK_ENABLED,
  runPeriod: (stage, start, work) =>
    runDueMeteringPeriods(db, stage, start, async (tx, end) => {
      const repo = new DrizzleMeteringRepository(db, tx);
      const [dailyCursor] =
        stage === "monthly" && config.METERING_WEBHOOK_ENABLED
          ? await tx
              .select({ end: meteringCronPeriods.periodStart })
              .from(meteringCronPeriods)
              .where(eq(meteringCronPeriods.stage, "daily-summary"))
          : [];
      await work(
        {
          aggregator: new MeteringAggregator({ repo, preserveDailyFrom: dailyCursor?.end }),
          webhookEmitter: new MeteringWebhookEmitter({
            query: new MeteringService({ repo }),
            repo: new DrizzleWebhookRepository(tx),
            dispatcher: new WebhookDispatcher(),
          }),
        },
        end,
      );
    }),
});

// software governance + extended metrics ingest.
const installedRegistry = new InstalledRegistry(db);
const policyStore = new PolicyStore(db);
const policyPusher = new PolicyPusher(dispatcher);
const spackDeliveryAccess = createSpackDeliveryAccess(db, authzService);
const sourceAuditProofs = new SourceAuditProofs(
  db,
  dispatcher,
  spackDeliveryAccess,
  async (input) => {
    if (!(await canOperateSpackAgent(db, authzService, input))) return false;
    const policy = await resolveEffectiveSpackPolicy(db, input.agentId);
    return decideSpackPolicy(input.spec, policy) === "allow";
  },
);
const spackMaterialDelivery =
  config.SPACK_MATERIAL_DELIVERY_ENABLED &&
  config.SPACK_REGISTRY_URL &&
  config.SPACK_REGISTRY_JWT_SECRET &&
  config.SPACK_MATERIAL_TICKET_SECRET
    ? new SpackMaterialDelivery({
        registryUrl: config.SPACK_REGISTRY_URL,
        allowInsecureRegistryHttp: config.SPACK_REGISTRY_ALLOW_INSECURE_HTTP,
        registryJwtSecret: config.SPACK_REGISTRY_JWT_SECRET,
        registryJwtIssuer: config.SPACK_REGISTRY_JWT_ISSUER,
        registryJwtAudience: config.SPACK_REGISTRY_JWT_AUDIENCE,
        ticketSecret: config.SPACK_MATERIAL_TICKET_SECRET,
        ticketLifetimeSec: config.SPACK_MATERIAL_TICKET_TTL_SEC,
        bindings: config.SPACK_MATERIAL_RELEASES,
        references: new SpackMaterialReferences(db, config.SPACK_MATERIAL_EPOCH),
        access: spackDeliveryAccess,
        onPrepared: (input) => sourceAuditProofs.dispatched(input),
        dispatcher,
      })
    : undefined;
await spackMaterialDelivery?.initialize();
const softwareOperations = new SoftwareOperationService(
  db,
  dispatcher,
  installedRegistry,
  async (input) => {
    if (!spackMaterialDelivery) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        "Server Spack material delivery is not configured; unmanaged installation is disabled",
        422,
      );
    }
    return spackMaterialDelivery.prepareOperation(input);
  },
  async (input) => {
    if (!(await canOperateSpackAgent(db, authzService, input))) {
      throw new AppError(ErrorCode.FORBIDDEN, "Agent operation permission denied", 403);
    }
  },
  async (runId, target) => {
    if (!federationDispatchAuthorization)
      throw new WorkflowExecutionInterrupted(
        "Federation installation authorization is unavailable",
        {
          retryable: false,
        },
      );
    return federationDispatchAuthorization.prepare(runId, target);
  },
  sourceAuditProofs,
);
if (Boolean(config.NOTIFICATION_SMTP_URL) !== Boolean(config.NOTIFICATION_MAIL_FROM))
  throw new Error(
    "Configure both NOTIFICATION_SMTP_URL and NOTIFICATION_MAIL_FROM for notification email",
  );
const notificationMail = config.NOTIFICATION_SMTP_URL
  ? nodemailer.createTransport(config.NOTIFICATION_SMTP_URL, {
      disableFileAccess: true,
      disableUrlAccess: true,
    })
  : null;
const notificationService = new NotificationService(
  db,
  new WebhookDispatcher({ maxAttempts: 1, maxRedirects: 0 }),
  notificationMail
    ? async (to, notice) => {
        await notificationMail.sendMail({
          from: config.NOTIFICATION_MAIL_FROM,
          to: { name: "", address: to },
          subject: `KQ: ${notice.kind}`,
          text: notice.message,
          messageId: `<${notice.id}@notifications.kq>`,
        });
      }
    : undefined,
);
let deliveringNotifications = false;
async function deliverNotifications() {
  if (deliveringNotifications) return;
  deliveringNotifications = true;
  try {
    await notificationService.deliverDue();
  } catch (err) {
    logger.error({ err }, "Notification delivery sweep failed");
  } finally {
    deliveringNotifications = false;
  }
}
void deliverNotifications();
setInterval(deliverNotifications, 30_000).unref();
const metricsRecorder = new PgAgentMetricsRecorder(db);
const pruneAgentMetrics = () =>
  metricsRecorder.prune().catch((err) => logger.error({ err }, "Agent metrics retention failed"));
void pruneAgentMetrics();
setInterval(pruneAgentMetrics, 60 * 60_000).unref();
const queueObservability = new QueueObservabilityService(db, queueInventory);
const licenseRuntimeGovernance = new LicenseRuntimeGovernanceService(
  new PgGovernanceRepository(db),
);
const softwareAvailability = new SoftwareAvailabilityService(
  db,
  {
    onlineAgentIds: () => dispatcher.onlineAgentIds(),
    governance: licenseRuntimeGovernance,
    sourceAuditAvailable: (agentId, spec) => sourceAuditProofs.available(agentId, spec),
    trustedReleaseKeys: config.ECOSYSTEM_RELEASE_TRUSTED_KEYS,
  },
  authzService,
);
const dataPrerequisiteRepository = new PgDataPrerequisiteRepository(db);
const dataDeliveryRevocationOutbox = new DataDeliveryRevocationOutbox(db, dispatcher);
const dataGrantRevocationCoordinator = new DataGrantRevocationCoordinator(
  db,
  dataDeliveryRevocationOutbox,
);
const dataPrerequisites = new DataPrerequisitePlacementGate(
  new DataPrerequisitePlanner(dataPrerequisiteRepository),
);

// Orchestrator combines the placement pipeline + gRPC dispatcher.
// Called after every job submit to route the job to an online agent.
const orchestrator = new PlacementOrchestrator({
  sessions: agentSessions,
  agentManager,
  jobService,
  preferenceService,
  dispatcher,
  jobCancellations: jobCancellationOutbox,
  dispatchOutbox: jobDispatchOutbox,
  queueRegistry,
  computeHealth: {
    enforce: config.COMPUTE_HEALTH_ENFORCE,
    maxAgeSec: config.COMPUTE_HEALTH_MAX_AGE_SEC,
    maxFutureSkewSec: config.COMPUTE_HEALTH_MAX_FUTURE_SKEW_SEC,
  },
  db,
  softwareAvailability,
  softwareOperations,
  softwareInstallTimeoutMs: config.SERVER_JOB_COMPLETION_TIMEOUT_SEC * 1000,
  dataPrerequisites,
  loadPersistedDataPrerequisites: (jobId) => jobService.listDataPrerequisites(jobId),
  resolveLicensedMaterials: (input) =>
    licenseRuntimeGovernance.resolveLicensedMaterialMounts(input),
});

// Workflow run persistence and list/detail queries.
const workflowRegistry = new WorkflowRunRegistry(db);
const workflowDraftService = new WorkflowDraftService(db);
const placementPlanService = new PlacementPlanService(
  new PgPlacementPlanStore(db),
  createWorkflowPlacementBuilder(db),
);
let netdriveServiceForWorkflowOutputs: NetDriveService | undefined;
let dataMarketObjectStore: ConstructorParameters<typeof PgDataMarketRepository>[1];
let dataMarketUploadPort: DataUploadPort = new UnavailableDataMarketUploadPort();
const transferSessions = new PgTransferSessionStore(db, fileTransferStore.serverId);
let transferRunner: TransferRunner | undefined;
const workflowOutputTransferStore = pgOutputTransferStore(db, fileTransferStore);
const sandboxArtifactReleaseService = new SandboxArtifactReleaseService(dispatcher);
const workflowArtifactFiles = new WorkflowArtifactFiles(db, async (input) => {
  if (!transferRunner || !netdriveServiceForWorkflowOutputs)
    throw new Error("NetDrive is unavailable for Sandbox artifacts");
  return publishSandboxArtifactFile(
    input,
    waitForWorkflowOutputTransfer,
    netdriveServiceForWorkflowOutputs,
  );
});
const workflowArtifactService = new WorkflowArtifactService(
  new PgArtifactStore(db),
  workflowArtifactFiles,
  (replica) => sandboxArtifactReleaseService.release(replica),
);

const artifactGcStop = new AbortController();
let artifactGcSweep: Promise<void> | undefined;
let artifactGcTimer: ReturnType<typeof setInterval> | undefined;
if (config.SANDBOX_ARTIFACT_GC_INTERVAL_SEC > 0) {
  artifactGcTimer = setInterval(() => {
    artifactGcSweep ??= workflowArtifactService
      .collectGarbage(new Date(), artifactGcStop.signal)
      .then((removed) => {
        if (removed > 0) logger.info({ removed }, "Released expired Sandbox artifact replicas");
      })
      .catch((err) => logger.warn({ err }, "Sandbox artifact GC sweep failed"))
      .finally(() => {
        artifactGcSweep = undefined;
      });
  }, config.SANDBOX_ARTIFACT_GC_INTERVAL_SEC * 1_000);
  artifactGcTimer.unref();
}
const sandboxExecutionResolver = new SandboxExecutionResolver(db);
const sandboxExecutionStats = new SandboxExecutionStatsService(db);
const sandboxPolicyService = new SandboxPolicyService(db, {
  sandboxEnabled: config.SANDBOX_ENABLED,
  impersonationEnabled: config.SANDBOX_IMPERSONATION_ENABLED,
  selfAccountEnabled: config.SANDBOX_SELF_ACCOUNT_ENABLED,
  degradedImpersonationAllowed: config.SANDBOX_DEGRADED_IMPERSONATION_ALLOWED,
  sharedServiceAllowed: config.SANDBOX_SHARED_SERVICE_ALLOWED,
  runtimePrecacheRequired: true,
  limits: {
    maxCpuCores: config.SANDBOX_MAX_CPU_CORES,
    maxMemoryMb: config.SANDBOX_MAX_MEMORY_MB,
    maxWallTimeSec: config.SANDBOX_MAX_WALL_TIME_SEC,
    maxPids: config.SANDBOX_MAX_PIDS,
    maxOutputBytes: config.SANDBOX_MAX_OUTPUT_BYTES,
    maxLogBytes: config.SANDBOX_MAX_LOG_BYTES,
  },
  disabledRuntimeProfileIds: [],
});
const sandboxManifestSigner = config.SANDBOX_ENABLED
  ? new SandboxManifestSigner({
      keyId: config.SANDBOX_SIGNING_KEY_ID,
      privateKeyPem:
        config.SANDBOX_SIGNING_PRIVATE_KEY_PEM ??
        (() => {
          throw new Error("SANDBOX_SIGNING_PRIVATE_KEY_PEM is required when SANDBOX_ENABLED=true");
        })(),
    })
  : undefined;

// Managed local datasets do not require an object storage service.
const localDataDeliveryResolver = new DataDeliveryResolver(db, undefined, {
  verifyAccess: (input) => dataPrerequisiteRepository.verifyAccess(input),
});
orchestrator.setDataDeliveryResolver((input) =>
  localDataDeliveryResolver.resolveForDispatch(input),
);
if (sandboxManifestSigner) {
  const restrictedSandboxDeliveryBinder = new RestrictedSandboxDeliveryBinder(
    sandboxManifestSigner,
  );
  orchestrator.setRestrictedSandboxDeliveryBinder((manifest, deliveries) =>
    restrictedSandboxDeliveryBinder.bind(manifest, deliveries),
  );
}

const app = new Hono();
const relay = config.AGENT_RELAY_SECRET
  ? new InteractionRelay({
      sessions: agentSessions,
      secret: config.AGENT_RELAY_SECRET,
      origins: config.AGENT_RELAY_PEERS,
      local: (id) => dispatcher.getChannel(id),
      receive: (agent, message, send) => receiveInteraction(grpcDeps, agent, message, send),
    })
  : undefined;
if (relay) {
  dispatcher.interactionRelay = relay;
  app.get(relayPath, async (c, next) => {
    const binding = relay.authorize(c.req.header("Authorization"));
    if (!binding) return c.body(null, 403);
    let flow: ReturnType<InteractionRelay["accept"]>;
    return upgradeWebSocket(() => ({
      onOpen: (_, ws) => {
        flow = relay.accept(binding, {
          send: (bytes) => {
            if (!ws.raw?.send(bytes)) throw new Error("Relay socket closed");
          },
          close: () => ws.close(),
          get bufferedAmount() {
            return ws.raw?.getBufferedAmount() ?? 0;
          },
        });
      },
      onMessage: (event) => flow?.command(event.data),
      onClose: () => flow?.finish(),
      onError: () => flow?.finish(),
    }))(c, next);
  });
}

app.onError(createErrorHandler(logger));
app.notFound(createNotFoundHandler());
app.use("*", cors());
app.use("*", securityHeaders({ contentSecurityPolicy: config.WEB_CSP }));

// Request counter middleware (before any route so all requests are counted)
app.use("*", async (_c, next) => {
  recordRequest();
  await next();
});

// Prometheus metrics — public, no auth (Prometheus scrapes this without credentials)
app.route("/", createMetricsRoutes({ queueObservability }));

// Public routes
app.route("/api", healthRoutes);
app.route("/api", createAgentBinaryRoutes(config.AGENT_BINARIES_DIR));
if (config.SITE_RELEASES_DIR) app.route("/api", createSiteReleaseRoutes(config.SITE_RELEASES_DIR));
if (spackMaterialDelivery) {
  // Dedicated operation credentials, not browser sessions. Never proxy to an external URL.
  app.route("/api", createAgentSpackMaterialRoutes(spackMaterialDelivery));
}
// Public DSL JSON Schema endpoint. Mounted on the public app
// (NO auth) so external editors and CI lint tools can pin the schema
// without a Server credential. Must stay BEFORE app.route("/api", protectedApi)
// to avoid being shadowed by the auth middleware.
app.route("/api", dslRoutes);
// auth routes now include OIDC login/callback/config-public.
// SSO_SECRET_KEY (when set) is the wrapping key for the sso_config secret;
// JWT_SECRET is the fallback so single-binary dev deployments still work.
const ssoSecretWrappingKey = config.SSO_SECRET_KEY ?? config.JWT_SECRET;
await bootstrapSsoConfig(db, {
  enabled: config.SSO_BOOTSTRAP_ENABLED,
  providerType: config.SSO_BOOTSTRAP_PROVIDER_TYPE,
  force: config.SSO_BOOTSTRAP_FORCE,
  issuerUrl: config.SSO_BOOTSTRAP_ISSUER_URL,
  clientId: config.SSO_BOOTSTRAP_CLIENT_ID,
  clientSecret: config.SSO_BOOTSTRAP_CLIENT_SECRET,
  redirectUri: config.SSO_BOOTSTRAP_REDIRECT_URI,
  groupMappingJson: config.SSO_BOOTSTRAP_GROUP_MAPPING,
  autoCreateUsers: config.SSO_BOOTSTRAP_AUTO_CREATE_USERS,
  secretWrappingKey: ssoSecretWrappingKey,
  logger,
});
app.route(
  "/api",
  createAuthRoutes(config.JWT_SECRET, db, {
    ssoSecretWrappingKey,
    webBaseUrl: config.WEB_BASE_URL,
    allowInsecureIssuer: config.NODE_ENV !== "production",
    devLoginEnabled: config.NODE_ENV !== "production",
    logger,
    authz: authzService,
    accessTokenTtlSec: config.AUTH_ACCESS_TOKEN_TTL_SEC,
    refreshTokenTtlSec: config.AUTH_REFRESH_TOKEN_TTL_SEC,
  }),
);

// WebSocket routes. Auth is handled INSIDE the route (browsers
// can't pass Authorization headers on `new WebSocket()`, so we accept JWT
// via Sec-WebSocket-Protocol or ?token query). Therefore this is mounted
// OUTSIDE the bearer-header authMiddleware to avoid double-rejection.
app.route(
  "/ws",
  createWsRoutes({
    db,
    jwtSecret: config.JWT_SECRET,
    bus: eventBus,
    authz: authzService,
    upgrade: upgradeWebSocket,
  }),
);

// SSH gateway WebSocket route. Same auth-inside-route reasoning
// as the other WS routes. The gateway pushes SshOpen/SshData/SshClose to
// the Agent's connectRPC stream and forwards SshOutput/SshClosed back.
const sshGateway = new SshGateway({
  dispatcher,
  idleTimeoutMs: config.SSH_IDLE_TIMEOUT_SEC * 1000,
  maxSessionMs: config.SSH_MAX_SESSION_SEC * 1000,
  onSessionClosed: async (event) => {
    const tuples: AuthzTuple[] = [
      {
        ...sshSessionAgentTuple({ sessionId: event.sessionId, agentId: event.agentId }),
        operation: "delete",
      },
      { ...sshSessionPlatformTuple(event.sessionId), operation: "delete" },
    ];
    if (event.actorUserId) {
      tuples.push({
        ...sshSessionOpenerTuple({ sessionId: event.sessionId, userId: event.actorUserId }),
        operation: "delete",
      });
    }
    await authzService.enqueueMany(tuples);
  },
});
const sshDirectory = relay
  ? new SshSessionDirectory(db, agentSessions.serverId, sshGateway)
  : undefined;
// periodic sweep enforcing idle timeout and/or absolute max-duration
// when either is configured. Cadence tracks the tighter of the two bounds.
if (config.SSH_IDLE_TIMEOUT_SEC > 0 || config.SSH_MAX_SESSION_SEC > 0) {
  const bounds = [config.SSH_IDLE_TIMEOUT_SEC, config.SSH_MAX_SESSION_SEC].filter((s) => s > 0);
  const sweepMs = Math.min(Math.min(...bounds) * 1000, 30_000);
  setInterval(() => {
    const idleClosed = config.SSH_IDLE_TIMEOUT_SEC > 0 ? sshGateway.sweepIdleSessions() : 0;
    const agedClosed = config.SSH_MAX_SESSION_SEC > 0 ? sshGateway.sweepAgedSessions() : 0;
    if (idleClosed + agedClosed > 0) {
      logger.info({ idleClosed, agedClosed }, "Force-closed expired SSH sessions");
    }
  }, sweepMs).unref?.();
  logger.info(
    {
      idleTimeoutSec: config.SSH_IDLE_TIMEOUT_SEC || null,
      maxSessionSec: config.SSH_MAX_SESSION_SEC || null,
    },
    "SSH session expiry sweep enabled",
  );
}
// F8.1 — periodically recompute per-agent historical P95 queue-wait from `jobs`
// history into agents.historical_p95_wait_sec, which the queue-wait scorer reads.
// Opt-in: 0 disables it.
if (config.SCHEDULER_QUEUE_WAIT_AGG_SEC > 0) {
  const queueWaitAggregator = new QueueWaitAggregator(db);
  setInterval(() => {
    queueWaitAggregator.recomputeAll().catch((err) => {
      logger.warn({ err }, "Queue-wait aggregation sweep failed");
    });
  }, config.SCHEDULER_QUEUE_WAIT_AGG_SEC * 1000).unref?.();
  logger.info(
    { intervalSec: config.SCHEDULER_QUEUE_WAIT_AGG_SEC },
    "Queue-wait P95 aggregation sweep enabled",
  );
}
const sshResolveCredentials = makeVaultResolver(
  makePgSshRowLoader(db),
  config.SSO_SECRET_KEY ?? config.JWT_SECRET,
);
app.route(
  "/api/ssh",
  createSshRoutes({
    db,
    jwtSecret: config.JWT_SECRET,
    gateway: sshGateway,
    upgrade: upgradeWebSocket,
    resolveCredentials: sshResolveCredentials,
    authz: authzService,
  }),
);

// CP Console aggregation service. Uses the agentManager and
// policyStore wired above plus thin Drizzle adapters for jobs, users,
// audit, and netdrive.
const cpConsoleService = new CpConsoleService(
  buildCpBindings({
    db,
    agentManager,
    policyStore,
    policyPusher,
    onlineAgentIds: () => dispatcher.onlineAgentIds(),
  }),
);

if (config.REGISTRY_PUBLIC_ORIGIN && config.SPACK_REGISTRY_JWT_SECRET) {
  app.route(
    "/api",
    createRegistryTokenRoutes(db, config.JWT_SECRET, {
      publicOrigin: config.REGISTRY_PUBLIC_ORIGIN,
      secret: config.SPACK_REGISTRY_JWT_SECRET,
      issuer: config.SPACK_REGISTRY_JWT_ISSUER,
      audience: config.SPACK_REGISTRY_JWT_AUDIENCE,
      publisherRoles: config.REGISTRY_PUBLISHER_ROLES,
    }),
  );
}

// Protected routes
const protectedApi = new Hono();
protectedApi.use("*", authMiddleware(config.JWT_SECRET, db));
// principalBinder must run AFTER auth so `c.var.user` is populated. It
// looks up the user's orgId from the DB and exposes `principal` for the
// cp-rbac middleware and the metering routes.
protectedApi.use("*", principalBinder(db));
protectedApi.use("*", automationScopeMiddleware(db));
protectedApi.use("/federation/*", federationOrganizationContext);
protectedApi.route("/", createAutomationCredentialRoutes(db));
// Server CA + cert issuance + mTLS for the Agent connectRPC stream.
const ca = {
  ...(await ensureCa(config.SERVER_CA_DIR)),
  distributionOrigin: config.AGENT_PKI_PUBLIC_ORIGIN,
};
app.route(
  "/api/agent-pki",
  createAgentPkiRoutes(ca, () =>
    db
      .select({ certPem: agentCerts.certPem, revokedAt: agentCerts.revokedAt })
      .from(agentCerts)
      .where(gt(agentCerts.expiresAt, new Date())),
  ),
);
const certStore = createPgCertStore(db);
const agentCertLookup = createPgAgentCertLookup(db);
const certService = createCertIssuanceService({ ca, store: certStore });
const agentRegistrationService = new AgentRegistrationService(db, ca, authzService);
app.route("/api", createAgentRegistrationRoutes(agentRegistrationService));
// Control-flow workflow execution. The runner is built per request
// bound to the submitting user; submitJob persists the materialized command,
// dispatches it through the placement orchestrator (carrying input staging),
// and awaits the agent's terminal status (collected outputs) via the
// completion registry, which the gRPC handler feeds.
const jobCompletionRegistry = new JobCompletionRegistry({
  load: async (jobId) => {
    const job = await jobService.getById(jobId);
    return job ? completionFromJob(job) : null;
  },
});
const workflowPackageStore = createDbPackageStore(db, config.ECOSYSTEM_RELEASE_TRUSTED_KEYS);
const workflowDataSelectionValidator = createPgDataSelectionValidator(db);
const namedReferenceResolver = new WorkflowNamedReferenceResolver(
  new PgWorkflowNamedReferenceRepository(db, config.ECOSYSTEM_RELEASE_TRUSTED_KEYS),
  {
    assertUse: (assetId, principal) =>
      softwareAvailability.assertAssetCapability(assetId, principal, "use"),
  },
);
const resolveWorkflowVersion = async (workflowVersionId: string) => {
  const [row] = await db
    .select({ yamlContent: workflowTemplates.yamlContent })
    .from(workflowTemplates)
    .where(eq(workflowTemplates.id, workflowVersionId))
    .limit(1);
  if (!row) {
    return null;
  }
  return parseWorkflowYaml(row.yamlContent);
};

const workflowDatasetPreflightDeps: DatasetPreflightDeps = {
  loadUsecasePackage: async (usecaseVersionId) =>
    (await workflowPackageStore.getById(usecaseVersionId))?.spec ?? null,
  assertUsecaseExecutionAccess: (input) =>
    assertUsecasePackageExecutionAccess(db, input.usecaseVersionId, input.requester),
  resolveWorkflowVersion,
  verifyAccess: (input) => dataPrerequisiteRepository.verifyAccess(input),
  validateUsecase: (input) => workflowDataSelectionValidator.validateUsecase(input),
};
const validateWorkflowDatasetInputs = createDatasetPreflight(workflowDatasetPreflightDeps);

async function assertWorkflowExecutionMembership(input: {
  userId: string;
  orgId: string | null;
}): Promise<void> {
  if (!input.orgId) return;
  const [membership] = await db
    .select({ id: userOrgMemberships.id })
    .from(userOrgMemberships)
    .where(
      and(eq(userOrgMemberships.userId, input.userId), eq(userOrgMemberships.orgId, input.orgId)),
    )
    .limit(1);
  if (!membership) {
    throw new AppError(
      ErrorCode.FORBIDDEN,
      "Workflow submitter is no longer a member of the active organization",
      403,
    );
  }
}

const workflowPublicationStore = new PgPublicationStore(db);
const workflowPublicationIntentRecovery = new WorkflowPublicationIntentRecovery({
  store: new PgPublicationIntentStore(db),
  publications: workflowPublicationStore,
});
const workflowOutputPublisher = new WorkflowOutputPublisher({
  store: workflowPublicationStore,
  authorize: async (input) => {
    const job = await jobService.getById(input.jobId);
    const [owner] = await db.select().from(users).where(eq(users.id, input.ownerId)).limit(1);
    if (
      !owner ||
      owner.suspended ||
      !job ||
      job.submittedBy !== input.ownerId ||
      job.agentId !== input.agentId ||
      job.status !== "completed" ||
      job.restrictedNoEgress
    )
      throw new Error("Workflow output publication principal or completed job unavailable");
    await assertWorkflowExecutionMembership({ userId: input.ownerId, orgId: job.orgId });
    if (input.workflowRunId) {
      const run = await workflowRegistry.getById(input.workflowRunId);
      if (!run || !publicationRunAllowsDelivery(run, input.ownerId))
        throw new Error("Workflow output publication cancelled or interrupted");
    }
    const check = {
      actorUserId: input.ownerId,
      resource: { type: "job", id: input.jobId },
      permission: "view",
      subject: { type: "user", id: input.ownerId },
    };
    if (authzService.mode === "shadow")
      await authzService.shadowCheck({ ...check, localAllowed: true });
    else await authzService.requirePermission(check, false);
  },
  publish: publishWorkflowPublicationFile,
  release: async (input, token) => {
    await workflowPublicationStore.enqueueRelease(input, token);
    await jobWorkRootReleaseOutbox.redeliver(input.agentId);
  },
});

const makeRunner =
  (
    submittedBy: string,
    userRole: RoleName,
    persistRun = true,
    activeRunId?: string,
    rawPlacementConfig?: WorkflowPlacementConfig,
    activeOrgId?: string | null,
    executionLease?: LeasedWorkflowJournal,
  ) =>
  async (yaml: string) => {
    if (executionLease && (executionLease.runId !== activeRunId || activeOrgId === undefined))
      throw new WorkflowExecutionInterrupted(
        "Workflow runner requires its run and organization scope",
        { retryable: false },
      );
    const federationBinding = activeRunId
      ? await loadFederationWorkflowBinding(db, activeRunId)
      : null;
    const federationSnapshot = federationBinding?.snapshot;
    if (
      federationSnapshot &&
      (submittedBy !== federationSnapshot.identity.userId ||
        activeOrgId !== federationSnapshot.identity.orgId ||
        userRole !== "user" ||
        !executionLease)
    )
      throw new WorkflowExecutionInterrupted(
        "Federation workflow requires its original restricted identity and lease",
        { retryable: false },
      );
    const awaitWorkflowJob = async (jobId: string) => {
      try {
        const result = await jobCompletionRegistry.awaitCompletion(
          jobId,
          config.SERVER_JOB_COMPLETION_TIMEOUT_SEC * 1000,
          executionLease?.signal,
        );
        await executionLease?.renew();
        return result;
      } catch (cause) {
        if (cause instanceof WorkflowExecutionInterrupted) throw cause;
        if (executionLease)
          throw new WorkflowExecutionInterrupted("Waiting for the original workflow Job result", {
            cause,
          });
        throw cause;
      }
    };
    const placementConfig = WorkflowPlacementConfigSchema.parse(rawPlacementConfig ?? {});
    const authorizeJobSubmission = async (input: {
      jobId: string;
      orgId: string | null;
      queueId: string | null;
    }): Promise<void> => {
      const authorizationTuples = jobSubmissionTuples({
        ...input,
        userId: submittedBy,
      });
      try {
        if (authzService.mode === "enforce") {
          await authzService.writeRelationships(authorizationTuples);
        }
        await authzService.enqueueMany(authorizationTuples);
      } catch (cause) {
        if (executionLease)
          throw new WorkflowExecutionInterrupted(
            "Workflow Job authorization projection is unavailable",
            { cause },
          );
        throw cause;
      }
    };
    const resolveFileInput = async (value: unknown) => {
      if (!activeRunId) return value;
      await executionLease?.renew();
      const resolved = await workflowArtifactFiles.resolve(
        value,
        { workflowRunId: activeRunId, ownerId: submittedBy },
        workflowArtifactService,
      );
      await executionLease?.renew();
      return resolved;
    };
    const sandboxExecutor =
      sandboxManifestSigner && activeRunId
        ? new SandboxNodeExecutor({
            releasePvc: (agentId, jobId) => jobWorkRootReleaseOutbox.enqueuePvc(agentId, jobId),
            db,
            resolver: sandboxExecutionResolver,
            signer: sandboxManifestSigner,
            jobService,
            orchestrator,
            artifactService: workflowArtifactService,
            resolveFileInput,
            awaitCompletion: awaitWorkflowJob,
            executionLease,
            resourceLimits: federationSnapshot?.request.resources,
            federationTargets: federationSnapshot
              ? (federationSnapshot.executionTargets ?? [])
              : undefined,
            requiredRuntime: federationSnapshot?.environment.sandboxRuntime,
            submittedBy,
            ...(activeOrgId !== undefined ? { orgId: activeOrgId } : {}),
            userRole,
            authorizeJobSubmission,
            workflowRunId: activeRunId,
            defaultExecutionIdentity: placementConfig.defaultExecutionIdentity,
            resolvePolicy: (target) => sandboxPolicyService.effectiveFor(target),
            governance: licenseRuntimeGovernance,
            resolvePlannedAgents: async (nodeId) => {
              const [latest] = await placementPlanService.list(activeRunId);
              const planned = latest?.nodes.find((candidate) => candidate.nodeId === nodeId);
              return planned ? [planned.preferredAgentId, ...planned.fallbackAgentIds] : [];
            },
            recordExecutionStats: (input) => sandboxExecutionStats.record(input),
            limits: {
              pids: config.SANDBOX_MAX_PIDS,
              outputBytes: config.SANDBOX_MAX_OUTPUT_BYTES,
              logBytes: config.SANDBOX_MAX_LOG_BYTES,
            },
          })
        : undefined;
    const canInstallSoftware = async (assetId: string, spec: string) => {
      const availability = await softwareAvailability.resolve(
        {
          assetRef: { id: assetId, kind: "spack-package" },
          rawSpec: spec,
          installable: true,
        },
        {
          sub: submittedBy,
          userId: submittedBy,
          role: userRole,
          email: `${submittedBy}@local`,
          orgId: activeOrgId ?? null,
          orgIds: activeOrgId ? [activeOrgId] : [],
          memberships: [],
          capabilities: [],
        },
      );
      return availability.installableAvailable.length > 0;
    };
    return createWorkflowRunner({
      runId: activeRunId,
      notifyMilestone: async (node, invocation) => {
        if (!executionLease || !activeRunId || !invocation || federationSnapshot)
          throw new Error("Milestone requires a local, durable workflow invocation");
        await executionLease.transaction((tx) =>
          enqueueNotification(
            tx,
            {
              userId: submittedBy,
              orgId: activeOrgId ?? null,
              eventKey: `workflow:${activeRunId}:${invocation.path}`,
              kind: "workflow.milestone",
              message: node.customMessage,
            },
            { requiredWebhook: node.url },
          ),
        );
      },
      executeFederation: async (node, invocation, parameters, files) => {
        if (!executionLease || !activeOrgId || !invocation || federationSnapshot)
          throw new WorkflowExecutionInterrupted(
            "Federation nodes require a source durable run and organization",
            { retryable: false },
          );
        if (!federationWorkflowExecutor)
          throw new WorkflowExecutionInterrupted("Federation execution is unavailable");
        return federationWorkflowExecutor.execute(
          { userId: submittedBy, orgId: activeOrgId },
          executionLease,
          node,
          invocation,
          parameters,
          files,
        );
      },
      publishGeneratedFiles: async (items, invocation, output) => {
        if (federationSnapshot || !executionLease || !netdriveServiceForWorkflowOutputs)
          throw new Error("Generated files require local durable workflow storage");
        return publishGeneratedFiles(
          netdriveServiceForWorkflowOutputs,
          executionLease,
          authzService,
          submittedBy,
          activeOrgId ?? null,
          invocation.path,
          items,
          output,
        );
      },
      readGenerateFile: async (value) => {
        if (federationSnapshot || !netdriveServiceForWorkflowOutputs)
          throw new Error("Workflow input storage is unavailable in this execution scope");
        const ref = await resolveFileInput(value);
        if (
          !ref ||
          typeof ref !== "object" ||
          !("fileMetadataId" in ref) ||
          typeof ref.fileMetadataId !== "string"
        )
          throw new Error("Generate requires a single published file reference");
        return netdriveServiceForWorkflowOutputs.readGenerateFile(submittedBy, ref.fileMetadataId);
      },
      resolveFileInput,
      journal: executionLease,
      deferSpackActivation: true,
      supportsNativeProfiles: true,
      // Persist runs for audit and visibility in `workflow list`.
      ...(persistRun
        ? {
            persistRun: (name, result, graph) =>
              workflowRegistry.recordRun(name, submittedBy, result, graph),
          }
        : {}),
      resolvePackage: federationSnapshot
        ? createFederationPackageResolver(
            federationSnapshot,
            federationAssets,
            workflowPackageStore,
            canInstallSoftware,
          )
        : createPackageResolver(workflowPackageStore, canInstallSoftware),
      resolveWorkflowVersion: federationSnapshot
        ? async (id) => federationSnapshot.workflowVersions[id] ?? null
        : resolveWorkflowVersion,
      ...(sandboxExecutor
        ? {
            executeScript: async (node, ctx, invocation) => {
              if (federationSnapshot && !federationSnapshot.environment.sandboxRuntime)
                throw new WorkflowExecutionInterrupted(
                  "Federation Script lacks a locked sandbox runtime",
                  { retryable: false },
                );
              return sandboxExecutor.execute(node, ctx, invocation);
            },
          }
        : {}),
      submitJob: createJobSubmitter({
        prepare: async (spec) => {
          if (federationSnapshot)
            spec = {
              ...spec,
              resources: constrainWorkflowResources(
                spec.resources,
                federationSnapshot.request.resources,
              ),
            };
          await assertWorkflowExecutionMembership({
            userId: submittedBy,
            orgId: activeOrgId ?? null,
          });
          if (!spec.usecasePackageId) return spec;
          await assertUsecasePackageExecutionAccess(db, spec.usecasePackageId, {
            userId: submittedBy,
            orgId: activeOrgId ?? null,
          });
          const row = await workflowPackageStore.getById(
            spec.usecaseVersionId ?? spec.usecasePackageId,
          );
          if (!row) throw new Error(`usecase package not found: ${spec.usecasePackageId}`);
          const pkg = usecase.UsecasePackageSchema.parse(row.spec);
          if (!("softwareRef" in pkg)) {
            throw new Error(
              "Workflow execution requires a governed usecase package with a software selector",
            );
          }
          if (spec.softwareRequirements?.some((req) => req.siteRuntimeRevisionId))
            await assertUsecaseLicenseRequirements(
              db,
              pkg,
              false,
              { userId: submittedBy, orgId: activeOrgId ?? null },
              licenseRuntimeGovernance,
            );
          const dataSelections = await workflowDataSelectionValidator.validateUsecase({
            pkg,
            dataInputs: spec.dataInputs ?? {},
          });
          const selectedDataInputs = Object.fromEntries(
            Object.entries(spec.dataInputs ?? {}).map(([descriptor, input]) => {
              const selection = dataSelections.find((item) => item.descriptor === descriptor);
              return [
                descriptor,
                selection && input.targetPath === undefined
                  ? { ...input, targetPath: selection.stagePath }
                  : input,
              ];
            }),
          );
          const marketBackedLicensedMaterials = new Set(
            dataSelections.flatMap((selection) => selection.satisfiedLicensedMaterialSelectors),
          );
          return {
            ...spec,
            ...(Object.keys(selectedDataInputs).length > 0
              ? { dataInputs: selectedDataInputs }
              : {}),
            ...(spec.licensedMaterials
              ? {
                  licensedMaterials: spec.licensedMaterials.filter(
                    (material) => !marketBackedLicensedMaterials.has(material.selector),
                  ),
                }
              : {}),
          };
        },
        submit: async (spec) => {
          const job = await submitWorkflowJob({
            jobService,
            spec,
            submittedBy,
            role: userRole,
            orgId: activeOrgId,
            runId: activeRunId,
            workingDirBase: config.WORKFLOW_RUN_BASE,
            lease: executionLease,
          });
          await authorizeJobSubmission({ jobId: job.id, orgId: job.orgId, queueId: job.queueId });
          return { id: job.id };
        },
        dispatch: async (
          jobId,
          inputStaging,
          expectedOutputs,
          stdinText,
          licensedMaterials,
          softwareRequirements,
          schedulingStrategy,
          spackExecution,
          forEachGroup,
        ) => {
          const job = await jobService.getById(jobId);
          if (!job) {
            jobCompletionRegistry.complete(jobId, {
              status: "failed",
              collected: {},
              errorMessage: "Workflow job record is unavailable.",
            });
            return;
          }
          try {
            const result = await orchestrator.placeAndDispatch({
              jobId,
              executionLease,
              spackExecution,
              forEachGroup: federationSnapshot ? undefined : forEachGroup,
              federationTargets: federationSnapshot
                ? (federationSnapshot.executionTargets ?? [])
                : undefined,
              restrictedNoEgress: job.restrictedNoEgress,
              ...(activeRunId ? { workflowRunId: activeRunId } : {}),
              job: {
                name: job.name,
                command: job.command,
                resources: {
                  cpus: job.cpus,
                  memoryMb: job.memoryMb,
                  gpus: job.gpus ?? 0,
                  wallTimeSec: Number(job.wallTimeSec ?? 0),
                  schedulerLimits: job.schedulerLimits ?? undefined,
                },
                workingDir: job.workingDir ?? undefined,
                envVars: job.envVars ?? undefined,
                ...(job.queueId
                  ? { schedulingStrategy: { queueId: job.queueId } }
                  : schedulingStrategy
                    ? { schedulingStrategy }
                    : {}),
                inputStaging,
                expectedOutputs,
                fileOutputDescriptors: job.fileOutputDescriptors ?? undefined,
                stdinText,
                ...(licensedMaterials ? { licensedMaterials } : {}),
                ...(softwareRequirements ? { softwareRequirements } : {}),
              },
              userId: submittedBy,
              userRole,
              // The job row carries the submitter's org (stamped at submit); use it
              // so org-level scheduling preferences and quotas apply to workflow jobs.
              orgId: job.orgId ?? null,
            });
            // The job will never run (no eligible agent / closed channel): resolve
            // the completion as failed so awaitCompletion — and the workflow node — fails
            // fast instead of hanging until the request times out.
            if (!result.dispatched && !result.pendingDelivery) {
              const failedJob = await jobService.getById(jobId);
              jobCompletionRegistry.complete(jobId, {
                status: "failed",
                collected: {},
                errorMessage:
                  failedJob?.errorMessage ?? "No eligible compute resource accepted the job.",
                ...(failedJob?.exitCode !== null && failedJob?.exitCode !== undefined
                  ? { exitCode: failedJob.exitCode }
                  : {}),
              });
            } else {
              const placedJob = await jobService.getById(jobId);
              if (placedJob?.providerOrgId) {
                await authzService
                  .enqueue(jobProviderTuple({ jobId, providerOrgId: placedJob.providerOrgId }))
                  .catch((err) => {
                    logger.warn(
                      { err, jobId, providerOrgId: placedJob.providerOrgId },
                      "Failed to enqueue workflow job provider authorization",
                    );
                  });
              }
            }
          } catch (err) {
            if (err instanceof WorkflowExecutionInterrupted) throw err;
            const errorMessage =
              err instanceof Error ? err.message : "Workflow job dispatch failed.";
            const failedJob = await jobService
              .updateStatus(
                jobId,
                "failed",
                undefined,
                undefined,
                errorMessage,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                executionLease,
              )
              .catch((updateErr) => {
                if (executionLease) throw updateErr;
                logger.warn(
                  { err: updateErr, jobId },
                  "Failed to mark workflow job failed after dispatch error",
                );
                return null;
              });
            jobCompletionRegistry.complete(jobId, {
              status: "failed",
              collected: {},
              errorMessage,
              ...(failedJob?.exitCode !== null && failedJob?.exitCode !== undefined
                ? { exitCode: failedJob.exitCode }
                : {}),
            });
            throw err;
          }
        },
        awaitCompletion: awaitWorkflowJob,
        collectFiles: async (jobId, _spec, _collected) => {
          try {
            return await collectWorkflowOutputFiles({
              jobId,
              executionLease,
            });
          } catch (cause) {
            if (executionLease && !(cause instanceof WorkflowExecutionInterrupted))
              throw new WorkflowExecutionInterrupted("Workflow file publication is pending", {
                cause,
              });
            throw cause;
          }
        },
      }),
    })(yaml);
  };
const workflowAsyncRunner = new WorkflowAsyncRunner({
  resolveWorkflowVersion,
  prepareFederationPlacement: (workflow, principal, placement) =>
    federationClusters.prepareWorkflow(workflow, principal, placement),
  authorizeFederationExecution: async (runId, lease) => {
    if (!federationDispatchAuthorization)
      throw new WorkflowExecutionInterrupted("Federation workflow authorization is unavailable");
    await federationDispatchAuthorization.authorizeWorkflow(runId, lease);
  },
  registry: workflowRegistry,
  journal: new WorkflowExecutionJournalStore(db),
  resolveNamedReferences: (workflow, principal) =>
    namedReferenceResolver.resolve(workflow, principal),
  validateWorkflow: async (workflow, principal, runId) => {
    const binding = runId ? await loadFederationWorkflowBinding(db, runId) : null;
    const validate = binding
      ? createFederationDatasetPreflight(
          binding.snapshot,
          federationAssets,
          workflowDatasetPreflightDeps,
        )
      : validateWorkflowDatasetInputs;
    await validate(workflow, principal);
  },
  assertExecutionPrincipal: assertWorkflowExecutionMembership,
  preparePlacement: (runId, workflow, placementConfig) =>
    placementPlanService.prepare(runId, workflow, placementConfig),
  makeRunner: (submittedBy, role, runId, placementConfig, orgId, lease) =>
    makeRunner(submittedBy, role, false, runId, placementConfig, orgId, lease),
  awaitCheckpointPersistence: (runId) => workflowArtifactService.awaitCheckpointPersistence(runId),
  markArtifactsTerminal: (runId) => workflowArtifactService.markWorkflowTerminal(runId),
  cancelSubmittedJobs: async (runId) => {
    const results = await Promise.allSettled([
      cancelWorkflowJobs(
        runId,
        workflowRegistry,
        jobService,
        jobCancellationOutbox,
        jobCompletionRegistry,
      ),
      federationOutbound?.cancelWorkflow(runId),
    ]);
    const errors = results
      .filter((result) => result.status === "rejected")
      .map((result) => result.reason);
    if (errors.length) throw new AggregateError(errors, "Workflow cancellation is pending");
  },
});

async function collectWorkflowOutputFiles(input: {
  jobId: string;
  executionLease?: LeasedWorkflowJournal;
}): Promise<Record<string, usecase.FileInputValue>> {
  const { jobId, executionLease } = input;
  const saved = executionLease ? await readWorkflowPublishedFiles(executionLease, jobId) : null;
  if (saved !== null) return saved;
  const job = await jobService.getById(jobId);
  if (!job?.workingDir || !job.agentId) throw new Error("Workflow output job binding unavailable");
  if (job.restrictedNoEgress) return {};
  await workflowPublicationIntentRecovery.enqueue(jobId);
  const files = await workflowOutputPublisher.process(jobId);
  if (executionLease) await saveWorkflowPublishedFiles(executionLease, jobId, files);
  return files;
}

async function publishWorkflowPublicationFile(
  input: PublicationInput,
  file: PublicationFile,
  signal: AbortSignal,
): Promise<usecase.FileValue> {
  if (!transferRunner || !netdriveServiceForWorkflowOutputs)
    throw new Error("Workflow output transfer backend unavailable");
  const ids = await waitForWorkflowOutputTransfer(
    {
      transferId: file.transferId,
      ownerId: input.ownerId,
      source: file.source,
      target: file.target,
      agentId: input.agentId,
      jobId: input.jobId,
      workflowRunId: input.workflowRunId,
    },
    signal,
  );
  const committed = ids[0]
    ? await netdriveServiceForWorkflowOutputs.getFileById(ids[0])
    : undefined;
  if (!committed || committed.ownerId !== input.ownerId || committed.path !== file.target)
    throw new Error("Workflow output commit receipt unavailable");
  return { fileMetadataId: committed.id, fileMetadataName: file.fileName };
}

async function waitForWorkflowOutputTransfer(
  input: OutputTransferInput,
  signal?: AbortSignal,
): Promise<string[]> {
  if (!transferRunner) {
    throw new Error("Workflow output transfer backend unavailable");
  }
  return waitForOutputTransfer(
    { store: workflowOutputTransferStore, runner: transferRunner },
    input,
    signal,
  );
}

const workflowSyncEnabled = config.NODE_ENV !== "production" || config.WORKFLOW_SYNC_ENABLED;
// Finish the old-process sweep before recovery or either listener admits new transfers.
const interruptedTransfers = await fileService.reconcileInterruptedTransfers();
if (interruptedTransfers > 0)
  logger.warn({ interrupted: interruptedTransfers }, "Marked interrupted file transfers");
workflowAsyncRunner
  .recoverInterruptedRuns()
  .then((report) => {
    if (report.resumed > 0 || report.failedInterrupted > 0) {
      logger.warn(report, "Recovered interrupted workflow runs");
    }
  })
  .catch((err) => logger.error({ err }, "Failed to recover interrupted workflow runs"))
  .finally(() => workflowAsyncRunner.startRecovery());
protectedApi.route(
  "/",
  createWorkflowRoutes({
    resolveUser: async (email) => {
      const [u] = await db.select().from(users).where(eq(users.email, email)).limit(1);
      return u?.id ?? null;
    },
    makeRunner: (submittedBy, role, orgId) =>
      makeRunner(submittedBy, role, true, undefined, undefined, orgId),
    registry: workflowRegistry,
    asyncRunner: workflowAsyncRunner,
    drafts: workflowDraftService,
    placementPlans: placementPlanService,
    authz: authzService,
    syncRunEnabled: workflowSyncEnabled,
  }),
);

protectedApi.route("/", createAdminAgentRoutes(certService, { authz: authzService }));
const federationStorageGuard = await loadFederationStorageGuard(config);
const federationCompletion = config.FEDERATION_SITE_ID
  ? new FederationCompletionCapacity(db, config.FEDERATION_SITE_ID, federationStorageGuard)
  : undefined;
protectedApi.route(
  "/",
  createAdminFederationRoutes(
    new FederationTrustRegistry(db),
    authzService,
    federationStorageGuard,
    federationCompletion,
  ),
);
protectedApi.route(
  "/",
  createAdminFederationPermissionRoutes(new FederationPermissionService(db), authzService),
);
const federationAssets = new FederationAssetService(db, {
  authorizeSoftware: (assetId, principal, capability) =>
    softwareAvailability.assertAssetCapability(assetId, principal, capability),
});
const federationClusters = new FederationClusterQueueService(
  db,
  config.FEDERATION_ENABLED ? config.FEDERATION_SITE_ID : undefined,
  federationAssets,
);
const federationJobs = new FederationJobService(
  db,
  jobService,
  workflowAsyncRunner,
  federationClusters,
  authzService,
);
protectedApi.route("/", createAdminFederationClusterRoutes(federationClusters, authzService));
const federationSigningKey = await loadFederationSigningKey(config);
const federationSender = await loadFederationSender(config);
const federationAgreementExchange = federationSigningKey
  ? new FederationAgreementExchange(db, federationSigningKey, federationSender)
  : undefined;
const federationConfirmations = federationSigningKey
  ? new FederationExecutionConfirmationService(
      db,
      federationSigningKey.siteId,
      config.FEDERATION_MARKET_SOCKET_PATH
        ? new UnixMarketClient(config.FEDERATION_MARKET_SOCKET_PATH)
        : undefined,
    )
  : undefined;
const federationMarketRequests = federationSigningKey
  ? new FederationMarketRequestService(
      db,
      federationSigningKey,
      federationSender,
      config.FEDERATION_MARKET_SOCKET_PATH
        ? new UnixMarketClient(config.FEDERATION_MARKET_SOCKET_PATH)
        : undefined,
      federationStorageGuard,
    )
  : undefined;
const federationOutbound: FederationOutboundService | undefined =
  federationSigningKey && federationSender
    ? new FederationOutboundService(
        db,
        federationSigningKey,
        federationSender,
        federationAssets,
        undefined,
        federationConfirmations,
        federationMarketRequests,
        federationStorageGuard,
        () => federationMediaImportOperations,
      )
    : undefined;
const federationStops = federationSigningKey
  ? new FederationExecutionStopService(
      db,
      federationSigningKey.siteId,
      config.FEDERATION_MARKET_SOCKET_PATH
        ? new UnixMarketClient(config.FEDERATION_MARKET_SOCKET_PATH)
        : undefined,
      federationStorageGuard,
    )
  : undefined;
const federationWorkflowExecutor =
  federationSigningKey && federationOutbound
    ? new FederationWorkflowExecutor(db, federationSigningKey.siteId, federationOutbound)
    : undefined;
if (federationOutbound) protectedApi.route("/", createFederationOutboundRoutes(federationOutbound));
const federationAttestation = federationSigningKey
  ? new FederationAttestationService(
      db,
      federationSigningKey,
      config.FEDERATION_ATTESTATION_SOCKET_PATH
        ? new UnixAttestationClient(config.FEDERATION_ATTESTATION_SOCKET_PATH)
        : undefined,
    )
  : undefined;
const federationArbitrationResolution = federationSigningKey
  ? new FederationArbitrationResolutionService(db, federationSigningKey)
  : undefined;
const federationCommercial = federationSigningKey
  ? new FederationCommercialSubmissionService(
      db,
      federationSigningKey.siteId,
      config.FEDERATION_COMMERCIAL_SOCKET_PATH
        ? new UnixCommercialClient(config.FEDERATION_COMMERCIAL_SOCKET_PATH)
        : undefined,
      federationArbitrationResolution,
    )
  : undefined;
const federationMarket = federationSigningKey
  ? new FederationMarketService(
      db,
      federationSigningKey.siteId,
      config.FEDERATION_MARKET_SOCKET_PATH
        ? new UnixMarketClient(config.FEDERATION_MARKET_SOCKET_PATH)
        : undefined,
      federationStorageGuard,
    )
  : undefined;
if (federationMarket) protectedApi.route("/", createFederationMarketRoutes(federationMarket));
const federationAccounting = federationSigningKey
  ? new FederationAccountingCollection(db, federationSigningKey.siteId, (agentId, request) =>
      dispatcher.pushFederationAccounting(agentId, request),
    )
  : undefined;
const federationUsage = federationSigningKey
  ? new FederationUsageService(db, federationSigningKey, federationStorageGuard)
  : undefined;
const federationTerminals = federationSigningKey
  ? new FederationExecutionTerminalService(
      db,
      federationSigningKey,
      config.FEDERATION_MARKET_SOCKET_PATH
        ? new UnixMarketClient(config.FEDERATION_MARKET_SOCKET_PATH)
        : undefined,
    )
  : undefined;
const federationClosing = federationSigningKey
  ? new FederationClosingAutomation(
      db,
      federationSigningKey,
      federationSender,
      federationStorageGuard,
    )
  : undefined;
const federationTerminalPolicies = federationSigningKey
  ? new FederationTerminalPolicyService(db, federationSigningKey.siteId)
  : undefined;
const federationTerminalAutomation =
  federationSigningKey && federationTerminals
    ? new FederationTerminalAutomation(db, federationSigningKey.siteId, federationTerminals)
    : undefined;
const federationExecutionAutomation = federationSigningKey
  ? new FederationExecutionAutomation(
      db,
      federationSigningKey,
      config.FEDERATION_MARKET_SOCKET_PATH
        ? new UnixMarketClient(config.FEDERATION_MARKET_SOCKET_PATH)
        : undefined,
    )
  : undefined;
const federationReservationProposals = federationSigningKey
  ? new FederationReservationProposalService(
      db,
      federationSigningKey,
      federationSender,
      config.FEDERATION_MARKET_SOCKET_PATH
        ? new UnixMarketClient(config.FEDERATION_MARKET_SOCKET_PATH)
        : undefined,
      federationStorageGuard,
    )
  : undefined;
const federationDisputeFreezes = federationSigningKey
  ? new FederationDisputeFreezeExchange(
      db,
      federationSigningKey,
      federationSender,
      config.FEDERATION_COMMERCIAL_SOCKET_PATH
        ? new UnixCommercialClient(config.FEDERATION_COMMERCIAL_SOCKET_PATH)
        : undefined,
    )
  : undefined;
const federationDisputeDelivery = federationSigningKey
  ? new FederationDisputeDelivery(db, federationSigningKey, federationSender)
  : undefined;
const federationCasePublications = await loadFederationCasePublications(
  db,
  config,
  federationSigningKey,
);
const federationArbitrationExecutions = federationSigningKey
  ? new FederationArbitrationExecutionExchange(db, federationSigningKey, federationSender)
  : undefined;
const federationArbitrationDecisions = federationSigningKey
  ? new FederationArbitrationDecisionDelivery(db, federationSigningKey, federationSender)
  : undefined;
const federationArbitrationRevocations = federationSigningKey
  ? new FederationArbitrationRevocationDelivery(
      db,
      federationSigningKey,
      new FederationArbitrationPolicyService(db, federationSigningKey),
      federationSender,
    )
  : undefined;
const federationCaseRevocations =
  federationSigningKey && federationCasePublications
    ? new FederationCaseRevocationDelivery(
        db,
        federationSigningKey,
        federationCasePublications,
        federationSender,
      )
    : undefined;
const federationCaseDecisions =
  federationSigningKey && federationCasePublications
    ? new FederationCaseArbitrationDecisionService(
        db,
        federationSigningKey,
        federationCasePublications.ledger,
      )
    : undefined;
const federationCaseSubmissions =
  federationSigningKey && federationCasePublications
    ? new FederationCaseSubmissionService(
        db,
        federationSigningKey.siteId,
        federationCasePublications,
        config.FEDERATION_CASE_SOCKET_PATH
          ? new UnixCaseClient(config.FEDERATION_CASE_SOCKET_PATH)
          : undefined,
        federationCaseDecisions,
      )
    : undefined;
const federationApprovalExchange = federationSigningKey
  ? new FederationCommercialApprovalExchange(
      db,
      federationSigningKey,
      federationSender,
      federationCasePublications,
    )
  : undefined;
const federationTerminalExchange = federationSigningKey
  ? new FederationTerminalExchange(db, federationSigningKey, federationSender)
  : undefined;
const federationUsageExchange = federationSigningKey
  ? new FederationUsageExchange(db, federationSigningKey, federationSender, federationStorageGuard)
  : undefined;
if (federationSigningKey) {
  const evidence = new FederationEvidenceService(db, federationSigningKey, federationSender);
  const contexts = new FederationArbitrationContextService(
    db,
    federationSigningKey,
    federationSender,
  );
  const review = new FederationArbitrationReviewService(db, contexts, evidence);
  protectedApi.route(
    "/",
    createFederationEvidenceRoutes(
      evidence,
      contexts,
      review,
      new FederationArbitrationDecisionService(db, federationSigningKey, review),
      federationArbitrationDecisions,
      federationCaseDecisions,
      federationCaseSubmissions,
    ),
  );
}
if (federationCasePublications)
  protectedApi.route(
    "/",
    createFederationCasePublicationRoutes(
      federationCasePublications,
      federationApprovalExchange,
      federationCaseSubmissions,
      federationCaseRevocations,
    ),
  );
if (federationSigningKey && federationCommercial)
  protectedApi.route(
    "/",
    createFederationCommercialRoutes(
      new FederationCommercialAgreementService(db, federationSigningKey),
      federationCommercial,
      federationUsage,
      federationUsageExchange,
      new FederationCommercialExecutionService(
        db,
        federationSigningKey,
        config.FEDERATION_MARKET_SOCKET_PATH
          ? new UnixMarketClient(config.FEDERATION_MARKET_SOCKET_PATH)
          : undefined,
        undefined,
        federationStorageGuard,
      ),
      federationConfirmations,
      federationStops,
      federationTerminals,
      federationTerminalExchange,
      federationTerminalPolicies,
      federationApprovalExchange,
      new FederationReservationPolicyService(db, federationSigningKey.siteId),
      federationReservationProposals,
      federationExecutionAutomation,
      federationMarketRequests,
      new FederationBillingService(db, federationSigningKey, federationStorageGuard),
      new FederationSettlementService(db, federationSigningKey),
      new FederationClosingPolicyService(db, federationSigningKey.siteId),
      federationClosing,
      new FederationAdjustmentService(db, federationSigningKey, federationStorageGuard),
      new FederationRefundService(db, federationSigningKey, federationStorageGuard),
      new FederationPaymentService(db, federationSigningKey),
      new FederationDisclosurePolicyService(db, federationSigningKey),
      new FederationDisputeService(db, federationSigningKey),
      federationDisputeDelivery,
      federationDisputeFreezes,
      new FederationDisclosureService(db, federationSigningKey),
      new FederationArbitrationPolicyService(db, federationSigningKey),
      federationArbitrationRevocations,
      federationArbitrationDecisions,
      federationArbitrationResolution,
      new FederationDisputeResolutionService(db, federationSigningKey),
      new FederationCommercialHistoryService(db, federationSigningKey),
    ),
  );
const federationPreparation = federationSigningKey
  ? new FederationPreparationService(
      db,
      federationSigningKey.siteId,
      federationAssets,
      undefined,
      federationConfirmations,
    )
  : undefined;
const federationMaterialExchange =
  federationSigningKey && federationSender && federationPreparation
    ? new FederationMaterialExchange(
        db,
        federationSigningKey,
        federationSender,
        federationPreparation,
        federationAssets,
      )
    : undefined;
const federationInputImports =
  federationPreparation && federationMaterialExchange
    ? new FederationInputImports(
        db,
        federationPreparation,
        federationMaterialExchange,
        undefined,
        federationStorageGuard,
      )
    : undefined;
federationDispatchAuthorization = federationPreparation
  ? new FederationDispatchAuthorization(
      db,
      federationPreparation,
      queueRegistry,
      softwareAvailability,
      sandboxPolicyService,
    )
  : undefined;
jobDispatchOutbox.start();
jobCancellationOutbox.start();
protectedApi.route("/", createFederationAssetRoutes(federationAssets, federationPreparation));
const federationMediaExports =
  federationSigningKey &&
  config.FEDERATION_MEDIA_AGE_DIRECTORY &&
  config.FEDERATION_MEDIA_WRAPPING_KEY
    ? new FederationMediaExportService(
        db,
        federationSigningKey,
        new MediaAge(config.FEDERATION_MEDIA_AGE_DIRECTORY),
        config.FEDERATION_MEDIA_WRAPPING_KEY,
        undefined,
        federationOutbound
          ? new FederationTaskMediaSources(
              db,
              federationSigningKey.siteId,
              federationOutbound,
              new FederationResultResponder(db, federationSigningKey),
            )
          : undefined,
      )
    : undefined;
let federationMediaObjectStorage:
  | import("./federation/download-credential").FederationDownloadStorage
  | undefined;
const federationMediaExportOperations =
  federationSigningKey && federationMediaExports
    ? new FederationMediaExportOperations(
        db,
        federationSigningKey.siteId,
        federationMediaExports,
        undefined,
        () => federationMediaObjectStorage,
      )
    : undefined;
const federationMediaExportTransport = federationMediaExportOperations
  ? new FederationMediaExportTransport(federationMediaExportOperations, dispatcher)
  : undefined;
const federationMediaKeys =
  federationSigningKey && federationMediaExports
    ? new FederationMediaKeyResponder(db, federationSigningKey, federationMediaExports)
    : undefined;
const federationMediaInventory = config.FEDERATION_SITE_ID
  ? new FederationMediaPackageService(
      db,
      config.FEDERATION_SITE_ID,
      undefined,
      federationPreparation && federationInputImports && federationOutbound
        ? new FederationTaskMediaTargets(
            db,
            config.FEDERATION_SITE_ID,
            federationPreparation,
            federationInputImports,
            federationOutbound.results,
          )
        : undefined,
    )
  : undefined;
const federationMediaImportOperations: FederationMediaImportOperations | undefined =
  federationSigningKey && federationSender && federationMediaInventory
    ? new FederationMediaImportOperations(
        db,
        federationSigningKey.siteId,
        federationMediaInventory,
        new FederationMediaKeyRequester(
          db,
          federationSigningKey,
          federationMediaInventory,
          federationSender,
        ),
      )
    : undefined;
const federationMediaReceiptSender =
  federationSigningKey && federationSender
    ? new FederationMediaReceiptSender(db, federationSigningKey, federationSender)
    : undefined;
const federationMediaReceiptReceiver = federationSigningKey
  ? new FederationMediaReceiptReceiver(db, federationSigningKey)
  : undefined;
const federationMediaImportTransport = federationMediaImportOperations
  ? new FederationMediaImportTransport(
      federationMediaImportOperations,
      dispatcher,
      federationMediaReceiptSender,
    )
  : undefined;

if (federationSigningKey)
  protectedApi.route(
    "/",
    createFederationAgreementRoutes(
      new FederationAgreementService(db, federationSigningKey),
      federationAttestation,
      federationAgreementExchange,
    ),
  );
protectedApi.route("/", createActiveOrganizationRoutes(db));
protectedApi.route("/", createPlatformUserRoutes(db, authzService));
protectedApi.route(
  "/",
  createAdminAuthzRoutes(db, {
    authz: authzService,
    rawTupleAdminEnabled: config.AUTHZ_RAW_TUPLE_ADMIN_ENABLED,
  }),
);
protectedApi.route("/", createAdminBrandingRoutes(db, { authz: authzService }));
protectedApi.route(
  "/",
  createAgentRoutes(agentManager, {
    authz: authzService,
    updates: agentUpdates,
    authorizeRejection: (id, org, job, actor) =>
      authorizeRejection(db, dispatcher, shellExecRegistry, id, org, job, actor),
    maintenance: (id, org, refresh) =>
      maintenanceEvidence(db, dispatcher, shellExecRegistry, id, org, refresh),
    dispatcher,
    siteReleasesDir: config.SITE_RELEASES_DIR,
  }),
);
protectedApi.route(
  "/",
  createJobRoutes(jobService, db, orchestrator, {
    trustedReleaseKeys: config.ECOSYSTEM_RELEASE_TRUSTED_KEYS,
    federationClusters,
    federationJobs: federationOutbound ? federationJobs : undefined,
    outputPublication: { get: (jobId) => workflowOutputPublisher.inspect(jobId) },
    authz: authzService,
    defaultRunBase: config.WORKFLOW_RUN_BASE,
    checkJobTerminal: dispatcher.checkJobTerminal.bind(dispatcher),
    jobLogs: jobLogsService,
    jobLogAccessAudit: jobLogAccessAuditor,
    governance: licenseRuntimeGovernance,
  }),
);
protectedApi.route("/", createNotificationRoutes(notificationService));
protectedApi.route("/", createPreferenceRoutes(preferenceService, db, { authz: authzService }));
protectedApi.route(
  "/",
  createQueueRoutes(queueRegistry, db, {
    authz: authzService,
    federationClusters,
    preferences: preferenceService,
  }),
);
// placement-preview endpoint (POST /api/scheduler/preview-placement).
// Reuses the same orchestrator instance as the dispatch path, so preview
// stays consistent with real placement.
protectedApi.route(
  "/",
  createSchedulerRoutes(orchestrator, db, { authz: authzService, federationClusters }),
);
protectedApi.route("/", createAuditLogRoutes(db, { authz: authzService }));
protectedApi.route(
  "/",
  createStorageRoutes({
    db,
    service: storageQuotaService,
    clusterFileRootService,
    authz: authzService,
  }),
);
// admin SSO config routes (platform_admin only). Mounted under
// the protected API so the auth middleware fills `c.var.user` first.
protectedApi.route(
  "/",
  createAdminSsoRoutes(db, {
    secretWrappingKey: ssoSecretWrappingKey,
    allowInsecureIssuer: config.NODE_ENV !== "production",
    authz: authzService,
  }),
);
protectedApi.route("/", createAdminFileTransferAuditConfigRoutes(db, { authz: authzService }));
// CP-admin SSH credential vault routes (platform_admin only).
protectedApi.route(
  "/",
  createAdminSshCredentialRoutes(db, {
    secretWrappingKey: ssoSecretWrappingKey,
    authz: authzService,
  }),
);
// live SSH session monitoring + force-disconnect (platform_admin).
protectedApi.route(
  "/",
  createAdminSshSessionRoutes(db, sshDirectory ?? sshGateway, { authz: authzService }),
);
protectedApi.route(
  "/",
  createAdminDesensitizeRoutes(db, {
    exportKey: config.DESENSITIZE_EXPORT_KEY,
    authz: authzService,
  }),
);
protectedApi.route(
  "/",
  createTerminalRoutes(terminalService, {
    dispatcher,
    shellExecRegistry,
    authz: authzService,
    resolveAgentProviderOrg: createAgentProviderOrgResolver(db),
  }),
);
protectedApi.route(
  "/",
  createFileRoutes(fileService, {
    clusterFileRoots: config.CLUSTER_FILE_STATIC_ROOTS,
    clusterFileRootService,
    netdriveTransferSource: config.NETDRIVE_ENABLED
      ? {
          getFile: (ownerId, fileId) =>
            netdriveServiceForWorkflowOutputs?.getFile(ownerId, fileId) ?? Promise.resolve(null),
          getFileById: (fileId) =>
            netdriveServiceForWorkflowOutputs?.getFileById(fileId) ?? Promise.resolve(null),
          findFilesByPath: (ownerId, path, limit) =>
            netdriveServiceForWorkflowOutputs?.findFilesByPath(ownerId, path, limit) ??
            Promise.resolve([]),
        }
      : undefined,
    resolveAgentProviderOrg: createAgentProviderOrgResolver(db),
    authz: authzService,
    auditRootPolicyChange: async ({ actorUserId, rootId, changedAt, transfer }) => {
      await writeAudit(db, {
        actor: actorUserId,
        action: "file_transfer.root_policy_changed_during_run",
        target: transfer.id,
        diff: {
          after: {
            rootId,
            rootRevision: transfer.clusterRootRevision,
            changedAt,
            continuesRunning: true,
          },
        },
      });
    },
  }),
);
if (config.SSH_SESSION_RECORDING && !config.NETDRIVE_ENABLED) {
  logger.warn(
    "SSH_SESSION_RECORDING=true but NETDRIVE_ENABLED=false — recording needs the MinIO backend and stays OFF",
  );
}
if (!(config.SSH_SESSION_RECORDING && config.NETDRIVE_ENABLED)) {
  protectedApi.get("/admin/ssh-recordings", (c) => c.json({ enabled: false, recordings: [] }));
}
let federationResults: FederationResultTransport | undefined;
let federationResultWorker: FederationResultWorker | undefined;
let federationResultStorage: FederationResultStorage | undefined;
let federationInputStorageBackend: FederationInputStorageBackend | undefined;
let federationInputDownloads:
  | import("./federation/download-credential").FederationDownloadStorage
  | undefined;
let federationResultDownloads:
  | import("./federation/results").FederationResultDownloadStorage
  | undefined;
if (config.NETDRIVE_ENABLED) {
  const minioCfg = loadMinioConfigFromEnv({
    ...process.env,
    DATA_MARKET_STAGING_BUCKET: config.DATA_MARKET_STAGING_BUCKET,
    DATA_MARKET_IMMUTABLE_BUCKET: config.DATA_MARKET_IMMUTABLE_BUCKET,
  });
  const minioBackend = await createRealMinioBackend(minioCfg);
  federationInputStorageBackend = minioBackend;
  if (config.FEDERATION_ENABLED && config.FEDERATION_MEDIA_OBJECT_DOWNLOAD_ORIGINS.length)
    federationMediaObjectStorage = {
      storage: minioBackend,
      allowedOrigins: config.FEDERATION_MEDIA_OBJECT_DOWNLOAD_ORIGINS,
    };
  if (config.FEDERATION_ENABLED && config.FEDERATION_INPUT_DOWNLOAD_ORIGINS.length)
    federationInputDownloads = {
      storage: minioBackend,
      allowedOrigins: config.FEDERATION_INPUT_DOWNLOAD_ORIGINS,
    };
  if (config.FEDERATION_ENABLED && config.FEDERATION_RESULT_DOWNLOAD_ORIGINS.length)
    federationResultDownloads = {
      storage: minioBackend,
      allowedOrigins: config.FEDERATION_RESULT_DOWNLOAD_ORIGINS,
    };
  if (
    config.FEDERATION_ENABLED &&
    federationOutbound &&
    config.FEDERATION_RESULT_DOWNLOAD_ORIGINS.length
  ) {
    const storage = new FederationResultStorage(
      federationOutbound.resultImports,
      federationOutbound.results,
      minioBackend,
      {
        sourceOrigins: config.FEDERATION_RESULT_IMPORT_SOURCE_ORIGINS,
        destinationOrigins: config.FEDERATION_RESULT_DOWNLOAD_ORIGINS,
      },
    );
    federationResultStorage = storage;
    federationResults = new FederationResultTransport(
      federationOutbound.resultImports,
      storage,
      dispatcher,
    );
    federationResultWorker = new FederationResultWorker(
      federationOutbound.resultImports,
      storage,
      federationResults,
    );
  }
  app.route(
    "/api",
    siteDiagnosticsRoutes(
      createSiteDiagnosticsService({
        storage: minioBackend,
        certificate: createSpackDeliveryAccess(db, authzService).certificate,
        agentExists: async (agentId) => Boolean(await agentManager.getById(agentId)),
      }),
    ),
  );
  await minioBackend.healthCheck();
  await minioBackend.assertDataMarketStagingSafety();
  await minioBackend.assertDataMarketImmutability();
  logger.info(
    {
      endpoint: minioCfg.endpoint,
      netdriveBucket: minioCfg.bucket,
      dataMarketStagingBucket: minioCfg.dataMarketStagingBucket,
      dataMarketImmutableBucket: minioCfg.dataMarketImmutableBucket,
    },
    "NetDrive backend healthy — mounting /api/netdrive",
  );
  // SSH session recording reuses the same MinIO backend. When
  // enabled, capture transcripts and expose platform_admin retrieval.
  if (config.SSH_SESSION_RECORDING) {
    sshGateway.setRecordSink(
      makeObjectStoreRecordingSink(minioBackend, (meta) =>
        insertRecordingRow(db, meta, {
          authz: authzService,
          resolveActorUserId: resolveRecordingActorUserId,
        }),
      ),
    );
    protectedApi.route(
      "/",
      createAdminSshRecordingRoutes(db, minioBackend, { authz: authzService }),
    );
    logger.info("SSH session recording enabled — transcripts upload to object storage");
    // hourly retention sweep of recordings older than the cutoff.
    if (config.SSH_RECORDING_RETENTION_DAYS > 0) {
      const retentionMs = config.SSH_RECORDING_RETENTION_DAYS * 86_400_000;
      setInterval(() => {
        sweepOldRecordings(db, minioBackend, new Date(Date.now() - retentionMs), {
          authz: authzService,
          resolveActorUserId: resolveRecordingActorUserId,
        })
          .then((n) => {
            if (n > 0) logger.info({ pruned: n }, "Pruned expired SSH recordings");
          })
          .catch((err) => logger.error({ err }, "SSH recording retention sweep failed"));
      }, 3_600_000).unref?.();
      logger.info(
        { retentionDays: config.SSH_RECORDING_RETENTION_DAYS },
        "SSH recording retention enabled",
      );
    }
  }
  const netdriveService = new NetDriveService(db, minioBackend, {
    commitSecret: config.JWT_SECRET,
    multipartTtlSec: config.NETDRIVE_MULTIPART_TTL_SEC,
    multipartPartSize: config.NETDRIVE_MULTIPART_PART_SIZE_MB * 1024 * 1024,
  });
  const cleanDeletedVersions = () =>
    netdriveService
      .cleanDeletedVersions()
      .catch((err) => logger.error({ err }, "NetDrive version cleanup failed"));
  void cleanDeletedVersions();
  setInterval(cleanDeletedVersions, 60_000).unref();
  const expireUploadReservations = () =>
    netdriveService
      .pruneExpiredReservations()
      .catch((err) => logger.error({ err }, "NetDrive reservation expiry failed"));
  void expireUploadReservations();
  setInterval(expireUploadReservations, 60 * 60_000).unref();
  const mintAuthorizedNetDriveDownload = createAuthorizedNetDriveDownloadMint({
    service: netdriveService,
    authz: authzService,
    resolveActor: async (actorUserId) => {
      const [actor] = await db
        .select({ email: users.email, role: users.role })
        .from(users)
        .where(eq(users.id, actorUserId))
        .limit(1);
      return actor
        ? {
            email: actor.email,
            isPlatformAdmin: actor.role === "platform_admin" || actor.role === "super_admin",
          }
        : null;
    },
  });
  dataMarketObjectStore = {
    backend: minioBackend,
    retentionDays: config.DATA_MARKET_IMMUTABLE_RETENTION_DAYS,
  };
  dataMarketUploadPort = new DataMarketObjectUploadService(
    new PgDataMarketObjectUploadRepository(db, minioBackend.dataMarketImmutableBucket),
    minioBackend,
    { immutableRetentionDays: config.DATA_MARKET_IMMUTABLE_RETENTION_DAYS },
  );
  const dataDeliveryResolver = new DataDeliveryResolver(db, minioBackend, {
    verifyAccess: (input) => dataPrerequisiteRepository.verifyAccess(input),
  });
  federationDataDispatch = new FederationDataDispatch(db, minioBackend, async (key, versionId) => {
    const expiresAt = Date.now() + 60_000;
    return {
      sourceUrl: await minioBackend.presignDownload(key, 60, undefined, versionId),
      expiresAt,
    };
  });
  orchestrator.setDataDeliveryResolver((input) => dataDeliveryResolver.resolveForDispatch(input));
  netdriveServiceForWorkflowOutputs = netdriveService;
  protectedApi.route(
    "/",
    createNetDriveRoutes({ db, service: netdriveService, authz: authzService }),
  );
  // Wire workflow input staging through NetDrive presigned downloads. Reuses the
  // FileTransferRequest cloud_to_cluster subsystem to push each input file onto
  // the placed agent before the job is dispatched.
  const stageOne = createFileStager({
    dispatcher,
    transferRegistry,
    mintDownloadUrl: mintAuthorizedNetDriveDownload,
    newTransferId: () => crypto.randomUUID(),
  });
  orchestrator.setInputStager(({ jobId, workflowRunId, agentId, actorUserId, workingDir, files }) =>
    stageWorkflowInputs(workingDir, files, (file, targetPath) =>
      stageOne(agentId, actorUserId, file, targetPath, { jobId, workflowRunId }),
    ),
  );
  orchestrator.setInputUrlResolver(
    async ({ jobId, workflowRunId, actorUserId, files, federation }) =>
      Promise.all(
        files.map(async (file) => {
          const snapshot = federation
            ? await netdriveService.getFile(actorUserId, file.fileMetadataId)
            : undefined;
          if (federation && !snapshot)
            throw new Error("Federation NetDrive input must belong to its execution identity");
          const { downloadUrl, expiresAt, sha256, size } = await mintAuthorizedNetDriveDownload(
            actorUserId,
            file.fileMetadataId,
            {
              jobId,
              workflowRunId,
              netdriveFileIds: [file.fileMetadataId],
            },
          );
          return {
            ...file,
            sourceUrl: downloadUrl,
            expectedSha256: sha256,
            totalBytes: size,
            ...(snapshot
              ? {
                  netdriveInput: true,
                  expectedSha256: snapshot.sha256,
                  expectedSizeBytes: snapshot.size,
                  deliveryLeaseId: crypto.randomUUID(),
                  deliveryLeaseExpiresAtUnixMs: Date.parse(expiresAt),
                }
              : {}),
          };
        }),
      ),
  );
  transferRunner = new TransferRunner({
    db,
    sessionStore: transferSessions,
    dispatcher,
    netdriveService,
    transferRegistry,
    authz: authzService,
  });
  fileService.attachRunner(transferRunner);
}
async function recoverWorkflowOutputPublications() {
  await workflowPublicationIntentRecovery.recover();
  await workflowOutputPublisher.recover();
}
void recoverWorkflowOutputPublications().catch((err) =>
  logger.error({ err }, "Workflow output recovery failed"),
);
setInterval(() => {
  void recoverWorkflowOutputPublications().catch((err) =>
    logger.error({ err }, "Workflow output recovery failed"),
  );
}, 30_000).unref();
const replicaCoordinator = new DataReplicaCoordinator(
  db,
  dataMarketObjectStore?.backend,
  dispatcher,
);
{
  let running = false;
  setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await replicaCoordinator.tick(agentSessions.serverId);
    } catch (err) {
      logger.error({ err }, "Replica dispatch failed");
    } finally {
      running = false;
    }
  }, 5_000).unref();
}
const dataMarketService = new DataMarketService({
  repository: new PgDataMarketRepository(db, dataMarketObjectStore),
  uploadPort: dataMarketUploadPort,
  replicaCoordinator,
  dataScanCoordinator,
  deliveryRevoker: {
    revoke: (input) =>
      revokeDataDeliveryJobs({
        db,
        dispatcher,
        assetId: input.assetId,
        versionId: input.versionId,
        reasonCode: input.reasonCode,
      }),
  },
  grantRevocationCoordinator: dataGrantRevocationCoordinator,
  grantProjector: authzService,
  audit: {
    async record(input) {
      await writeAudit(db, {
        actor: input.actor,
        action: input.action,
        target: input.target,
        diff: { before: input.before, after: input.after },
      });
    },
  },
  authz: {
    async checkPublicCatalog(actor) {
      if (authzService.mode === "off") return true;
      // Same platform membership as public open assets, without a data_asset viewer tuple.
      const member = await authzService.check({
        resource: { type: "platform", id: "root" },
        permission: "software_view",
        subject: { type: "user", id: actor.userId },
      });
      return authzService.mode !== "enforce" || member;
    },
    async check({ actor, asset, permission, localAllowed }) {
      if (authzService.mode === "off") return localAllowed;
      const spiceAllowed = await authzService.check({
        resource: { type: "data_asset", id: asset.id },
        permission,
        subject: { type: "user", id: actor.userId },
      });
      return authzService.mode === "enforce" ? spiceAllowed : localAllowed;
    },
  },
});
const federationDatasetUsePolicies = federationSigningKey
  ? new FederationDatasetUsePolicies(db, federationSigningKey.siteId, (actor, assetId) =>
      dataMarketService.requireManage(actor, assetId),
    )
  : undefined;
const federationDatasetUse =
  federationSigningKey && federationDatasetUsePolicies
    ? new FederationDatasetUseResponder(db, federationSigningKey, federationDatasetUsePolicies)
    : undefined;
const federationDatasetPublication =
  federationSigningKey && federationSender && federationMediaInventory
    ? new FederationDatasetPublicationService(
        db,
        federationSigningKey.siteId,
        federationMediaInventory,
        new FederationDatasetUseClient(db, federationSigningKey, federationSender),
      )
    : undefined;
const federationDatasetUseWorker = federationDatasetPublication
  ? new FederationDatasetUseWorker(federationDatasetPublication)
  : undefined;
if (federationMediaInventory)
  protectedApi.route(
    "/",
    createFederationMediaRoutes(
      federationMediaInventory,
      federationMediaExports,
      federationMediaExportOperations,
      federationMediaImportOperations,
      federationDatasetUsePolicies,
      federationDatasetPublication,
      { sender: federationMediaReceiptSender, receiver: federationMediaReceiptReceiver },
      config.FEDERATION_SITE_ID
        ? new FederationMediaLogistics(db, config.FEDERATION_SITE_ID)
        : undefined,
    ),
  );
protectedApi.route("/", createDataMarketRoutes({ service: dataMarketService }));
protectedApi.route("/", createAdminDataMarketRoutes(dataMarketService));
const mirrorWorker = config.SOFTWARE_MIRROR_DIR
  ? new SoftwareMirrorWorker(
      db,
      config.SOFTWARE_MIRROR_DIR,
      config.SOFTWARE_MIRROR_ORIGINS.split(",")
        .map((o) => o.trim())
        .filter(Boolean),
    )
  : undefined;
if (mirrorWorker) {
  let busy = false;
  const sync = async () => {
    if (busy) return;
    busy = true;
    try {
      await mirrorWorker.tick();
    } catch (err) {
      logger.error({ err }, "Software mirror synchronization failed");
    } finally {
      busy = false;
    }
  };
  void sync();
  setInterval(sync, 5000).unref();
}
// software governance REST surface (PRD F19). org_admin or above.
protectedApi.route(
  "/",
  createSoftwareRoutes({
    db,
    mirrorWorker,
    installedRegistry,
    policyStore,
    policyPusher,
    dispatcher,
    availability: softwareAvailability,
    authz: authzService,
  }),
);
protectedApi.route(
  "/",
  createSandboxScriptRoutes({
    db,
    authz: authzService,
    submitTestRun: ({ yaml, submittedBy, role, plannerMode, mappingId, authorizeRun }) =>
      workflowAsyncRunner.submit({
        yaml,
        submittedBy,
        role,
        authorizeRun,
        placementConfig: WorkflowPlacementConfigSchema.parse({
          plannerMode,
          defaultExecutionIdentity: mappingId
            ? { type: "MappedAccount", mappingId }
            : { type: "MappedAuto" },
        }),
      }),
  }),
);
protectedApi.route("/", createSandboxAccountRoutes({ db, authz: authzService, queueRegistry }));
protectedApi.route("/", createSandboxPolicyRoutes({ db, service: sandboxPolicyService }));
// CP Console REST surface (mounted under /api/cp). Tenant
// scope is enforced by the `cpRbac` middleware inside the router.
protectedApi.route(
  "/cp",
  buildCpRouter({
    nativeBuild: {
      db,
      directory: config.SITE_RELEASES_DIR,
      pull: async (id, command) => {
        if (!dispatcher.interactionChannel(id)?.verifiedCertFingerprint)
          throw new Error("Verified Agent connection required to stage materials");
        const request = crypto.randomUUID();
        const reply = shellExecRegistry.await(request, 245000, id);
        if (!dispatcher.pushShellExec(id, request, command, 240)) {
          shellExecRegistry.discard(request);
          throw new Error("Agent offline during material preparation");
        }
        const result = await reply;
        if (result.exitCode !== 0 || result.error)
          throw new Error("Site material download or signature verification failed");
      },
      submit: async (c, data, nativeProfile, trial, nativeRequest) =>
        (
          await submitJobSpec({
            c,
            opts: { authz: authzService, governance: licenseRuntimeGovernance },
            db,
            jobService,
            orchestrator,
            data,
            submitter: requireCanonicalJobActor(c),
            route: "POST /cp/agents/:agentId/native-builds",
            trial,
            nativeProfile,
            nativeRequest,
          })
        ).job,
    },
    moduleScan,
    moduleInventory: new ModuleInventoryService(db),
    consoleService: cpConsoleService,
    preferences: preferenceService,
    availability: softwareAvailability,
    softwareOperations,
    sourceAuditProofs,
    agentRegistration: agentRegistrationService,
    agentCerts: certService,
    authz: authzService,
    dataMarket: dataMarketService,
    dataPolicies: new DataDisclosurePolicyService(db, (actor, assetId) =>
      dataMarketService.requireManage(actor, assetId),
    ),
  }),
);
// Metering REST surface. Routes themselves carry the
// `/metering/*` prefix so the registration target is `/`.
protectedApi.route(
  "/",
  buildMeteringRouter({
    db,
    service: meteringService,
    webhookRepo,
    workflowAttribution: meteringWorkflowAttribution,
    authz: authzService,
  }),
);
protectedApi.route(
  "/interconnect",
  createInterconnectRoutes(new InterconnectService(db), authzService),
);
protectedApi.route(
  "/compute-providers",
  createComputeProviderRoutes(new ComputeProviderService(db), authzService),
);

const federationInputTransfers =
  federationPreparation && federationInputImports
    ? new FederationInputTransfers(
        db,
        federationPreparation,
        federationInputImports,
        undefined,
        federationMediaImportOperations,
      )
    : undefined;
const federationInputReader =
  federationInputTransfers && federationSigningKey && federationSender
    ? new FederationInputReader(
        db,
        federationSigningKey,
        federationSender,
        federationInputTransfers,
      )
    : undefined;
const federationInputStorage =
  federationInputTransfers && federationInputStorageBackend
    ? new FederationInputStorage(federationInputTransfers, federationInputStorageBackend, {
        grants:
          federationInputReader && config.FEDERATION_INPUT_DOWNLOAD_ORIGINS.length
            ? {
                reader: federationInputReader,
                sourceOrigins: config.FEDERATION_INPUT_IMPORT_SOURCE_ORIGINS,
                destinationOrigins: config.FEDERATION_INPUT_DOWNLOAD_ORIGINS,
              }
            : undefined,
      })
    : undefined;
const federationInputs =
  config.FEDERATION_ENABLED &&
  federationInputTransfers &&
  federationInputStorage &&
  federationInputReader &&
  config.FEDERATION_INPUT_DOWNLOAD_ORIGINS.length
    ? new FederationInputTransport(federationInputTransfers, federationInputStorage, dispatcher)
    : undefined;
const federationInputWorker =
  federationInputTransfers &&
  federationInputs &&
  federationPreparation &&
  federationInputImports &&
  federationMaterialExchange &&
  federationInputStorageBackend
    ? new FederationInputWorker(
        federationInputTransfers,
        federationInputs,
        new FederationInputPublication(
          db,
          federationPreparation,
          federationInputImports,
          federationMaterialExchange,
          federationInputStorageBackend,
          undefined,
          federationMediaImportOperations,
        ),
      )
    : undefined;

const federationMediaUploads = federationMediaImportOperations
  ? new FederationMediaUploadTransport(
      federationMediaImportOperations,
      dispatcher,
      federationInputs && federationInputTransfers && federationInputStorage
        ? { transfers: federationInputTransfers, storage: federationInputStorage }
        : undefined,
      federationResults && federationResultStorage && federationOutbound
        ? { imports: federationOutbound.resultImports, storage: federationResultStorage }
        : undefined,
    )
  : undefined;

if (federationInputTransfers)
  protectedApi.route(
    "/",
    createAdminFederationStorageRoutes(federationInputTransfers, authzService),
  );
protectedApi.route(
  "/",
  createMeCapabilityRoutes({
    softwarePublisherRoles: config.REGISTRY_PUBLISHER_ROLES,
    federationServices: {
      tasks: !!federationOutbound,
      market: !!federationMarket,
      agreements: !!federationSigningKey,
      commercial: !!federationCommercial,
      cases: !!federationSigningKey,
      media: !!federationMediaInventory,
      storage: !!federationInputTransfers,
    },
  }),
);
app.route("/api", protectedApi);
// NOTE: any future PUBLIC routes must be registered BEFORE app.route("/api", protectedApi)
// to avoid being shadowed by the auth middleware on protectedApi.

// connectRPC server for Agent bidirectional streaming.
const grpcDeps = {
  sessions: agentSessions,
  agentUpdates,
  agentManager,
  jobService,
  logger,
  dispatcher,
  installedRegistry,
  softwareOperations,
  policyStore,
  policyPusher,
  metricsRecorder,
  queueInventory,
  queueObservability,
  sshGateway,
  shellExecRegistry,
  jobLogsService,
  federationAccounting,
  transferRegistry,
  jobCompletionRegistry,
  federationResults,
  federationInputs,
  federationMediaExports: federationMediaExportTransport,
  federationMediaImports: federationMediaImportTransport,
  partUrlMinter: transferRunner,
  transferCheckpoints: transferSessions,
  sandboxArtifactRelease: sandboxArtifactReleaseService,
  replicaCoordinator,
  dataScanCoordinator,
  dataDeliveryRevocations: dataDeliveryRevocationOutbox,
  jobCancellations: jobCancellationOutbox,
  jobDispatches: jobDispatchOutbox,
  jobWorkRootReleases: jobWorkRootReleaseOutbox,
};

// wrap with the Agent certificate fingerprint guard. MTLS_MODE
// is the production selector; MTLS_REQUIRED remains a compatibility alias.
const mtlsMode = config.MTLS_MODE ?? (config.MTLS_REQUIRED ? "direct" : "off");
const mtlsEnabled = mtlsMode !== "off";
if (!mtlsEnabled && config.NODE_ENV !== "development" && config.NODE_ENV !== "test") {
  logger.warn(
    { nodeEnv: config.NODE_ENV, mtlsMode },
    "MTLS_MODE=off in a non-dev environment — Agent ↔ Server gRPC stream is UNAUTHENTICATED. This is acceptable only for local debugging; production deployments MUST set MTLS_MODE=direct or trusted-proxy.",
  );
}
if (mtlsMode === "trusted-proxy" && config.MTLS_TRUSTED_PROXY_CIDRS.trim().length === 0) {
  throw new Error("MTLS_TRUSTED_PROXY_CIDRS is required when MTLS_MODE=trusted-proxy");
}
await relay?.start();
sshDirectory?.start();
let transferMaintenance: Promise<void> | undefined;
const transferTimer = setInterval(() => {
  transferMaintenance ??= fileTransferStore
    .maintain((row) => fileService.cancelOwned(row))
    .catch((err) => logger.error({ err }, "Transfer maintenance failed"))
    .finally(() => {
      transferMaintenance = undefined;
    });
}, 1000);
transferTimer.unref();
const grpcHandler = createGrpcConnectNodeHandler(grpcDeps, {
  enabled: mtlsEnabled,
  fingerprintHeader: config.MTLS_HEADER_FINGERPRINT,
  lookup: agentCertLookup,
  useVerifiedPeerCertificate: mtlsMode === "direct",
  ...(mtlsMode === "trusted-proxy" ? { trustedProxyCidrs: config.MTLS_TRUSTED_PROXY_CIDRS } : {}),
});

// idleTimeout: 0 disables the default 10s idle timeout so long-lived agent
// gRPC streams aren't aborted between heartbeats. Verified on Bun 1.3.13.
// If a future Bun upgrade changes the semantic of 0, the e2e slice test
// (test/e2e/cli-to-slurm.test.ts) will catch the regression.
const grpcServer =
  mtlsMode === "direct"
    ? createSecureServer(
        {
          cert: await readRequiredGrpcTlsFile(
            config.SERVER_GRPC_TLS_CERT_FILE,
            "SERVER_GRPC_TLS_CERT_FILE",
          ),
          key: await readRequiredGrpcTlsFile(
            config.SERVER_GRPC_TLS_KEY_FILE,
            "SERVER_GRPC_TLS_KEY_FILE",
          ),
          ca: ca.certPem,
          requestCert: true,
          rejectUnauthorized: true,
        },
        grpcHandler,
      )
    : createServer(grpcHandler);
attachGrpcTransportErrorHandlers(grpcServer, logger, { secure: mtlsMode === "direct" });
grpcServer.setTimeout(0);
grpcServer.listen(config.SERVER_GRPC_PORT);
logger.info(
  { grpcPort: config.SERVER_GRPC_PORT, mtlsMode, mtlsEnabled },
  "Server gRPC server started",
);

async function readRequiredGrpcTlsFile(
  path: string | undefined,
  configName: string,
): Promise<string> {
  if (!path) {
    throw new Error(`${configName} is required when MTLS_MODE=direct`);
  }
  return readFile(path, "utf8");
}

const federationIngress = await startFederationIngress(
  db,
  config,
  federationSigningKey,
  federationResultDownloads,
  federationOutbound,
  federationInputDownloads,
  federationConfirmations,
  federationStorageGuard,
  federationMediaKeys,
  federationDatasetUse,
  federationCasePublications,
);
const federationPreparationWorker = federationPreparation
  ? new FederationPreparationWorker(
      db,
      federationPreparation,
      new FederationExecutionBindingService(db, federationPreparation),
      async (runId) => {
        if (!federationDispatchAuthorization)
          throw new WorkflowExecutionInterrupted(
            "Federation workflow authorization is unavailable",
          );
        const binding = await loadFederationWorkflowBinding(db, runId);
        if (!binding) throw new Error("Federation workflow binding is unavailable");
        await registerWorkflowAuthorization(
          authzService,
          runId,
          binding.snapshot.identity.userId,
          binding.snapshot.identity.orgId,
        );
        await placementPlanService.prepare(
          runId,
          binding.snapshot.workflow,
          WorkflowPlacementConfigSchema.parse({}),
        );
        return queueFederationWorkflow(db, federationDispatchAuthorization, runId);
      },
      federationMaterialExchange
        ? async (id) => {
            await federationMaterialExchange.ensure(id);
            await federationInputImports?.ensure(id);
          }
        : undefined,
      federationInputImports
        ? async () => {
            await federationInputImports.sweep();
            if (federationInputStorage) await federationInputStorage.cleanup();
            else await federationInputTransfers?.expire();
          }
        : undefined,
    )
  : undefined;
federationPreparationWorker?.start();
const federationOutboundWorker = federationOutbound
  ? new FederationOutboundWorker(federationOutbound)
  : undefined;
federationOutboundWorker?.start();
federationResultWorker?.start();
federationInputWorker?.start();
federationMediaExportTransport?.start();
federationMediaImportTransport?.start();
federationMediaUploads?.start();
federationDatasetUseWorker?.start();
const federationExecutionMonitor = new FederationExecutionMonitor(
  db,
  federationDispatchAuthorization,
  workflowAsyncRunner,
);
federationExecutionMonitor.start();
const federationCancellationMonitor = new FederationCancellationMonitor(
  db,
  workflowAsyncRunner,
  (runId) =>
    cancelWorkflowJobs(
      runId,
      workflowRegistry,
      jobService,
      jobCancellationOutbox,
      jobCompletionRegistry,
    ),
);
federationCancellationMonitor.start();
const federationAttestationWorker =
  federationAttestation && config.FEDERATION_ATTESTATION_SOCKET_PATH
    ? new FederationAttestationWorker(federationAttestation)
    : undefined;
federationAttestationWorker?.start();
const federationCommercialWorker = federationCommercial
  ? new FederationCommercialWorker(
      federationCommercial,
      federationUsage,
      federationUsageExchange,
      federationAccounting,
      federationMarket,
      federationStops,
      federationTerminalExchange,
      federationTerminalAutomation,
      federationApprovalExchange,
      federationReservationProposals,
      federationExecutionAutomation,
      federationAgreementExchange,
      federationMarketRequests,
      federationClosing,
      federationCompletion,
      federationDisputeDelivery,
      federationDisputeFreezes,
      federationCaseSubmissions,
      federationCaseRevocations,
      federationArbitrationRevocations,
      federationArbitrationDecisions,
      federationArbitrationExecutions,
    )
  : undefined;
federationCommercialWorker?.start();
logger.info({ port: config.SERVER_PORT }, "Server starting");

const httpTrustedProxyCidrs = parseTrustedProxyCidrs(config.HTTP_TRUSTED_PROXY_CIDRS);

// start the metering rollup cron. Failures during the first
// tick are caught and logged inside the cron itself, so this `void` is
// safe — we don't want to block bootstrap on a transient DB hiccup.
void meteringCron.start();

// `websocket` from hono/bun bridges Bun's `Bun.serve.websocket` handler to
// the `upgradeWebSocket` calls inside route definitions. The default export
// is consumed by Bun's runtime when this file is the entrypoint.
export default {
  port: config.SERVER_PORT,
  hostname: "0.0.0.0",
  fetch(request: Request, server: Bun.Server<unknown>) {
    const headers = new Headers(request.headers);
    headers.delete(RESOLVED_CLIENT_IP_HEADER);
    const clientIp = resolveHttpClientIp({
      socketPeer: server.requestIP(request)?.address,
      xForwardedFor: request.headers.get("x-forwarded-for") ?? undefined,
      trustedProxyCidrs: httpTrustedProxyCidrs,
    });
    if (clientIp) headers.set(RESOLVED_CLIENT_IP_HEADER, clientIp);
    // Bun associates the upgrade with the original request object.
    return app.fetch(new Request(request, { headers }), {
      server: {
        upgrade: (_sanitized: Request, options: Parameters<typeof server.upgrade>[1]) =>
          server.upgrade(request, options),
      },
    });
  },
  websocket,
};

if (federationOutbound) federationJobs.start();

// Graceful shutdown
let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, "Server shutting down");
  try {
    clearInterval(moduleScanTimer);
    clearInterval(terminalExpiryTimer);
    clearInterval(artifactGcTimer);
    artifactGcStop.abort();
    await artifactGcSweep;
    relay?.stop();
    clearInterval(transferTimer);
    await transferMaintenance;
    await sshDirectory?.stop();
    grpcServer.close();
    await federationJobs.stop();
    await federationCancellationMonitor.stop();
    await federationExecutionMonitor.stop();
    await workflowAsyncRunner.stop();
    await closeEventBus();
    await federationIngress?.stop(true);
    await federationPreparationWorker?.stop();
    await federationOutboundWorker?.stop();
    await federationMediaExportTransport?.stop();
    await federationMediaUploads?.stop();
    await federationMediaImportTransport?.stop();
    await federationDatasetUseWorker?.stop();
    await federationInputWorker?.stop();
    await federationResultWorker?.stop();
    await federationAttestationWorker?.stop();
    await federationCommercialWorker?.stop();
    await jobDispatchOutbox.stop();
    await jobCancellationOutbox.stop();
    // Stop the metering rollup cron so an in-flight tick can drain
    // before exit; the cron internally catches and logs errors so this
    // call always resolves.
    await meteringCron.stop();
    // Allow in-flight requests up to 100ms to drain
    await new Promise((r) => setTimeout(r, 100));
  } finally {
    process.exit(0);
  }
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
