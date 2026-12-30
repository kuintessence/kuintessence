import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createSqliteDb } from "@kuintessence/db";
import { createLogger } from "@kuintessence/shared";
import { sql } from "drizzle-orm";
import { realSpawner, type SandboxJobSpec, type Spawner } from "./adapters/base";
import { detectScheduler } from "./adapters/detect";
import type { PbsProAdapterDeps } from "./adapters/pbs-pro";
import { SlurmAdapter, type SlurmAdapterDeps } from "./adapters/slurm";
import { ContainerSpawner } from "./adapters/spawner-container";
import type { TorqueAdapterDeps } from "./adapters/torque";
import { AgentUpdateController, agentUpdatePath } from "./agent-update";
import { ensureCertBundle } from "./auth/bootstrap";
import { createHttpEnrollmentClient } from "./auth/enrollment-client";
import { fingerprintOfPem } from "./auth/fingerprint";
import { loadAgentConfig } from "./config";
import {
  makeContainerGlobScanner,
  makeContainerMkdir,
  makeContainerReadOutput,
} from "./container-io";
import { DataDeliveryExecutor, LinuxBindReadonlyMountDriver } from "./data-market/data-delivery";
import { AgentReplicaStore } from "./data-market/data-replica";
import { createCpLocalDataScanner, createCpLocalDataScanSigner } from "./data-market/data-scan";
import { AgentDataRoots } from "./data-market/local-data-security";
import { runFederationWatchdog } from "./federation-watchdog";
import { LicensedMaterialResolver } from "./licensed-material-resolver";
import { startMaintenanceControl } from "./maintenance-control";
import {
  createOutputCollector,
  type GlobScanner,
  hostOutputReader,
  type OutputReader,
} from "./output-collector";
import { ActiveRemoteJobs } from "./queue/active-remote-jobs";
import { InboundAcks } from "./queue/inbound-acks";
import { JobCleanupIntents, JobRevocationTombstones } from "./queue/job-cleanup-intents";
import { OutboundQueue } from "./queue/outbound-queue";
import { releaseSandboxArtifacts } from "./sandbox/artifact-release";
import { buildSandboxCapability, refreshKubernetesSandboxCapability } from "./sandbox/capability";
import { SandboxDispatchProcessor } from "./sandbox/dispatch-processor";
import { downloadSandboxInput } from "./sandbox/input-downloader";
import {
  assertKubernetesSeccompProfileCurrent,
  attestKubernetesSeccompProfile,
  enforceKubernetesSeccompStartupBinding,
} from "./sandbox/kubernetes-seccomp-profile";
import { LocalSandboxAccountVerifier } from "./sandbox/local-account-verifier";
import {
  SandboxManifestVerifier,
  type SandboxManifestVerifierOptions,
} from "./sandbox/manifest-verifier";
import { SandboxReplayNonceStore } from "./sandbox/replay-nonce-store";
import {
  buildRestrictedExecutionProfile,
  validateRestrictedExecutionProfile,
} from "./sandbox/restricted-execution-profile";
import {
  attestSandboxRuntimeEnvironment,
  currentSandboxProcessIdentity,
} from "./sandbox/runtime-attestation";
import { removeSandboxRun, SandboxStager } from "./sandbox/stager";
import {
  type ClientFetchMtlsConfig,
  createServerClient,
  createServerReachabilityProbe,
} from "./server-client";
import { readSiteUpdate } from "./site-operations";
import { configureSpackMaterialClient, SpackManager } from "./spack";
import { IsolatedSpackInstallRunner } from "./spack/install-runner";
import { ManagedSpackInstallation } from "./spack/managed-installation";
import { slurmSpackProcess } from "./spack/slurm-process";
import { SpackSourceAuditor } from "./spack/source-auditor";
import { SshHandler } from "./ssh";
import { DownloadPartials } from "./staging/download-partials";
import { createObjectDownload } from "./staging/download-to-file";
import { AgentStream } from "./stream";

async function main() {
  const config = loadAgentConfig();
  const logger = createLogger("agent", config.LOG_LEVEL);
  logger.info({ agentId: config.AGENT_ID, site: config.AGENT_SITE_NAME }, "Agent starting");

  // Open local SQLite (initializes schema via runSqliteMigrations)
  const db = createSqliteDb(config.AGENT_DB_PATH, config.AGENT_SQLITE_JOURNAL_MODE);
  logger.info({ path: config.AGENT_DB_PATH }, "Local SQLite ready");

  // Persistent outbound spillover for offline windows. The heartbeat cap
  // bounds `outbound_heartbeat` so a long disconnect doesn't accumulate
  // arbitrarily many stale CPU samples to flood the Server on reconnect.
  const outboundQueue = new OutboundQueue(db, {
    maxQueuedHeartbeats: config.AGENT_MAX_QUEUED_HEARTBEATS,
  });
  const initialPending = await outboundQueue.pendingCount();
  logger.info(
    { pending: initialPending, maxQueuedHeartbeats: config.AGENT_MAX_QUEUED_HEARTBEATS },
    "Outbound queue ready",
  );

  // Persistent record of received DispatchJob deliveries that have not yet
  // been acked with a JobStatusReport. Closes the disconnect-mid-ack race.
  const inboundAcks = new InboundAcks(db);
  const initialPendingAcks = await inboundAcks.pendingInbound();
  if (initialPendingAcks.length > 0) {
    logger.info(
      { pending: initialPendingAcks.length },
      "Inbound dispatch acks owed from previous run — will replay on reconnect",
    );
  }
  const activeRemoteJobs = new ActiveRemoteJobs(db);
  const cleanupIntents = new JobCleanupIntents(db);
  const revocationTombstones = new JobRevocationTombstones(db);
  const dataRoots = new AgentDataRoots({
    datasetRoot: config.AGENT_DATASET_ROOT,
    managedRoots: config.AGENT_DATASET_ROOTS_JSON,
    jobWorkRoot: config.AGENT_JOB_WORK_ROOT,
    restrictedRoots: [
      config.AGENT_LICENSED_MATERIAL_ROOT,
      ...new Set([
        ...(config.AGENT_FEDERATION_MEDIA_EXPORT
          ? [config.AGENT_FEDERATION_MEDIA_EXPORT.mediaDirectory]
          : []),
        ...(config.AGENT_FEDERATION_MEDIA_IMPORT
          ? [config.AGENT_FEDERATION_MEDIA_IMPORT.mediaDirectory]
          : []),
      ]),
    ],
  });
  await dataRoots.initialize();
  logger.info(
    { datasetRoot: config.AGENT_DATASET_ROOT, jobWorkRoot: config.AGENT_JOB_WORK_ROOT },
    "Data Market roots ready",
  );

  // Pick spawner based on config. The container test image has no sacct accounting.
  // Defense in depth: zod refine catches a missing AGENT_SLURM_CONTAINER_ID at
  // config-load time, but an explicit guard here narrows the type and surfaces
  // a clearer error if the schema ever drifts.
  let spawner: Spawner;
  let slurmDeps: SlurmAdapterDeps;
  let pbsProDeps: PbsProAdapterDeps;
  let torqueDeps: TorqueAdapterDeps;
  let outputReader: OutputReader;
  let globScanner: GlobScanner | undefined;
  let ensureWorkingDir: (path: string) => Promise<void>;
  if (config.AGENT_SPAWNER_BACKEND === "container") {
    const containerId = config.AGENT_SLURM_CONTAINER_ID;
    if (!containerId) {
      throw new Error(
        "AGENT_SPAWNER_BACKEND=container requires AGENT_SLURM_CONTAINER_ID to be set",
      );
    }
    spawner = new ContainerSpawner(containerId);
    const containerLogDir = "/var/tmp/kq-slurm-shared";
    await makeContainerMkdir(containerId, true)(containerLogDir);
    slurmDeps = {
      logDir: containerLogDir,
      terminalStatusBackend: "scontrol",
      queueInventoryRefreshMs: config.AGENT_QUEUE_INVENTORY_INTERVAL_SEC * 1000,
      queueInventoryTimeoutMs: config.AGENT_SCHEDULER_CLI_TIMEOUT_SEC * 1000,
    };
    pbsProDeps = {
      logDir: containerLogDir,
      queueInventoryRefreshMs: config.AGENT_QUEUE_INVENTORY_INTERVAL_SEC * 1000,
      queueInventoryTimeoutMs: config.AGENT_SCHEDULER_CLI_TIMEOUT_SEC * 1000,
    };
    torqueDeps = {
      logDir: containerLogDir,
      queueInventoryRefreshMs: config.AGENT_QUEUE_INVENTORY_INTERVAL_SEC * 1000,
      queueInventoryTimeoutMs: config.AGENT_SCHEDULER_CLI_TIMEOUT_SEC * 1000,
    };
    outputReader = makeContainerReadOutput(containerId);
    globScanner = makeContainerGlobScanner(containerId);
    ensureWorkingDir = makeContainerMkdir(containerId);
  } else {
    spawner = realSpawner;
    const logDir = dataRoots.schedulerLogDir();
    slurmDeps = {
      logDir,
      terminalStatusBackend: config.AGENT_SLURM_TERMINAL_STATUS_BACKEND,
      queueInventoryRefreshMs: config.AGENT_QUEUE_INVENTORY_INTERVAL_SEC * 1000,
      queueInventoryTimeoutMs: config.AGENT_SCHEDULER_CLI_TIMEOUT_SEC * 1000,
    };
    pbsProDeps = {
      logDir,
      queueInventoryRefreshMs: config.AGENT_QUEUE_INVENTORY_INTERVAL_SEC * 1000,
      queueInventoryTimeoutMs: config.AGENT_SCHEDULER_CLI_TIMEOUT_SEC * 1000,
    };
    torqueDeps = {
      logDir,
      queueInventoryRefreshMs: config.AGENT_QUEUE_INVENTORY_INTERVAL_SEC * 1000,
      queueInventoryTimeoutMs: config.AGENT_SCHEDULER_CLI_TIMEOUT_SEC * 1000,
    };
    outputReader = hostOutputReader;
    ensureWorkingDir = async (path: string) => {
      await mkdir(path, { recursive: true });
    };
  }
  const readonlyMountDriver =
    config.AGENT_DATA_READONLY_MOUNT_DRIVER === "linux-bind"
      ? new LinuxBindReadonlyMountDriver(realSpawner)
      : undefined;
  const downloadObject = createObjectDownload(config.AGENT_FILE_TRANSFER_CONNECT_TO);
  const dataDeliveryExecutor = new DataDeliveryExecutor({
    roots: dataRoots,
    fetchImpl: downloadObject,
    readonlyMountDriver,
  });
  const baseCollectOutputs = createOutputCollector(outputReader, logger, globScanner);
  const collectOutputs =
    process.env.NODE_ENV === "test" && config.AGENT_TEST_FAIL_OUTPUT_COLLECTION_DESCRIPTOR
      ? async (outputs: Parameters<typeof baseCollectOutputs>[0], workingDir: string) => {
          const descriptor = config.AGENT_TEST_FAIL_OUTPUT_COLLECTION_DESCRIPTOR;
          if (outputs.some((output) => output.descriptor === descriptor)) {
            throw new Error(`injected output collection failure for descriptor ${descriptor}`);
          }
          return baseCollectOutputs(outputs, workingDir);
        }
      : baseCollectOutputs;

  // Detect local scheduler
  let kubernetesSeccompProfile = await attestKubernetesSeccompProfile(config);
  const kubernetesSeccompProfileBound =
    kubernetesSeccompProfile.ready &&
    !!kubernetesSeccompProfile.localhostProfile &&
    !!kubernetesSeccompProfile.nodeName;
  const adapter = await detectScheduler({
    forceType: config.AGENT_SCHEDULER_TYPE,
    forceVersion: config.AGENT_SCHEDULER_VERSION,
    spawner,
    slurmDeps,
    pbsProDeps,
    torqueDeps,
    memoryMode: config.AGENT_SCHEDULER_MEMORY_MODE,
    k8sDeps: {
      defaultImage: config.AGENT_K8S_DEFAULT_IMAGE,
      ...(kubernetesSeccompProfileBound &&
      kubernetesSeccompProfile.localhostProfile &&
      kubernetesSeccompProfile.nodeName
        ? {
            sandboxSeccompProfile: {
              localhostProfile: kubernetesSeccompProfile.localhostProfile,
              nodeName: kubernetesSeccompProfile.nodeName,
              assertCurrent: () =>
                assertKubernetesSeccompProfileCurrent(config, kubernetesSeccompProfile),
            },
          }
        : {}),
    },
  });
  if (config.AGENT_SPAWNER_BACKEND === "host" && adapter.type !== "kubernetes") {
    const schedulerLogDir = await dataRoots.prepareSchedulerLogDir();
    logger.info({ schedulerLogDir }, "Shared scheduler log directory ready");
  }
  logger.info({ type: adapter.type, version: adapter.version }, "Scheduler detected");

  const sandboxProcessIdentity = currentSandboxProcessIdentity();
  const hpcSandbox = adapter.type !== "kubernetes";
  const sandboxRuntimeAttestation = hpcSandbox
    ? await attestSandboxRuntimeEnvironment(config, adapter.type, spawner, sandboxProcessIdentity)
    : undefined;
  const sandboxRuntimeCache =
    sandboxRuntimeAttestation?.runtimeCache ?? config.AGENT_SANDBOX_RUNTIME_CACHE_JSON;
  const sandboxCapability = buildSandboxCapability(
    config,
    adapter.type,
    sandboxProcessIdentity,
    sandboxRuntimeAttestation,
    kubernetesSeccompProfile,
  );
  logger.info(
    {
      enabled: sandboxCapability.enabled,
      readiness: sandboxCapability.readiness,
      executionMode: sandboxCapability.executionMode,
      rootMode: sandboxCapability.rootMode,
      missingRequirements: sandboxCapability.missingRequirements,
    },
    "Sandbox capability evaluated",
  );
  const restrictedExecutionProfile = await validateRestrictedExecutionProfile(
    buildRestrictedExecutionProfile(config, sandboxCapability, adapter.type, sandboxRuntimeCache),
    realSpawner,
  );
  logger.info(
    {
      enabled: restrictedExecutionProfile.enabled,
      ready: restrictedExecutionProfile.ready,
      runtimeDigest: restrictedExecutionProfile.runtimeDigest,
      missingRequirements: restrictedExecutionProfile.missingRequirements,
    },
    "Restricted execution profile evaluated",
  );
  const sandboxVerifierOptions: SandboxManifestVerifierOptions = {
    publicKeys: config.AGENT_SANDBOX_PUBLIC_KEYS_JSON,
    runtimeCache: sandboxRuntimeCache,
    nonceConsumer: new SandboxReplayNonceStore(db),
    accountVerifier: new LocalSandboxAccountVerifier(spawner),
    adapterType: adapter.type as "slurm" | "pbs-pro" | "torque" | "kubernetes",
    localExecutionMode: sandboxCapability.executionMode,
    processIdentity: sandboxProcessIdentity,
    rootImpersonationEnabled: config.AGENT_SANDBOX_ROOT_IMPERSONATION,
    sharedServiceAllowed: config.AGENT_SANDBOX_SHARED_SERVICE_ALLOWED,
    restrictedExecutionProfile: restrictedExecutionProfile.executionProfile,
  };
  // Keep the processor available for re-attestation recovery; verification gates every dispatch.
  const sandboxProcessorEnabled = hpcSandbox
    ? sandboxCapability.enabled && sandboxCapability.executionMode !== "Disabled"
    : sandboxCapability.readiness === "ready";
  const sandboxProcessor = sandboxProcessorEnabled
    ? new SandboxDispatchProcessor(
        new SandboxManifestVerifier(sandboxVerifierOptions),
        new SandboxStager({
          root: config.AGENT_SANDBOX_ROOT,
          processIdentity: sandboxProcessIdentity,
          kubernetesArtifactPvc: config.AGENT_SANDBOX_K8S_ARTIFACT_PVC,
          downloadInput: (input) =>
            downloadSandboxInput({
              ...input,
              roots: dataRoots,
              connectTo: config.AGENT_FILE_TRANSFER_CONNECT_TO,
            }),
        }),
      )
    : undefined;
  let sandboxAttestationRefreshRunning = false;
  const sandboxAttestationRefresh = async () => {
    if (sandboxAttestationRefreshRunning) return;
    sandboxAttestationRefreshRunning = true;
    try {
      if (adapter.type === "kubernetes") {
        const previousReadiness = sandboxCapability.readiness;
        const previousMissingRequirements = sandboxCapability.missingRequirements.join(",");
        kubernetesSeccompProfile = await refreshKubernetesSandboxCapability(
          sandboxCapability,
          config,
          adapter.type,
          sandboxProcessIdentity,
          async () =>
            enforceKubernetesSeccompStartupBinding(
              await attestKubernetesSeccompProfile(config),
              kubernetesSeccompProfileBound,
            ),
        );
        if (
          sandboxCapability.readiness !== previousReadiness ||
          sandboxCapability.missingRequirements.join(",") !== previousMissingRequirements
        ) {
          logger.info(
            {
              readiness: sandboxCapability.readiness,
              missingRequirements: sandboxCapability.missingRequirements,
            },
            "Kubernetes Sandbox seccomp attestation changed",
          );
        }
        return;
      }
      if (!sandboxRuntimeAttestation) return;
      const next = await attestSandboxRuntimeEnvironment(
        config,
        adapter.type,
        spawner,
        sandboxProcessIdentity,
      );
      const runtimeCache = sandboxRuntimeAttestation.runtimeCache;
      const nextHasValidRuntime = Object.values(next.runtimeCache).some(
        (runtime) => runtime.expiresAtUnixMs > Date.now(),
      );
      if (!nextHasValidRuntime) {
        const previousHasValidRuntime = Object.values(runtimeCache).some(
          (runtime) => runtime.expiresAtUnixMs > Date.now(),
        );
        if (previousHasValidRuntime) {
          logger.warn(
            { missingRequirements: next.missingRequirements },
            "Sandbox runtime re-attestation failed; retaining unexpired evidence",
          );
          return;
        }
      }
      for (const digest of Object.keys(runtimeCache)) delete runtimeCache[digest];
      Object.assign(runtimeCache, next.runtimeCache);
      Object.assign(sandboxRuntimeAttestation, next, { runtimeCache });
      Object.assign(
        sandboxCapability,
        buildSandboxCapability(
          config,
          adapter.type,
          sandboxProcessIdentity,
          sandboxRuntimeAttestation,
        ),
      );
      const nextProfile = await validateRestrictedExecutionProfile(
        buildRestrictedExecutionProfile(config, sandboxCapability, adapter.type, runtimeCache),
        realSpawner,
      );
      Object.assign(restrictedExecutionProfile, nextProfile, {
        executionProfile: nextProfile.executionProfile,
        apptainerIdentity: nextProfile.apptainerIdentity,
        trustedWrapperIdentity: nextProfile.trustedWrapperIdentity,
      });
      sandboxVerifierOptions.restrictedExecutionProfile = nextProfile.executionProfile;
      logger.info(
        {
          readiness: sandboxCapability.readiness,
          runtimeCount: sandboxCapability.runtimeCache.length,
          missingRequirements: sandboxCapability.missingRequirements,
        },
        "Sandbox runtime attestation refreshed",
      );
    } finally {
      sandboxAttestationRefreshRunning = false;
    }
  };
  const sandboxAttestationRefreshIntervalMs =
    adapter.type === "kubernetes"
      ? Math.max(1_000, (config.HEARTBEAT_INTERVAL_SEC * 1_000) / 2)
      : Math.max(60_000, (config.AGENT_SANDBOX_ATTESTATION_TTL_SEC * 1_000) / 2);
  const sandboxAttestationRefreshTimer =
    config.AGENT_SANDBOX_ENABLED &&
    (sandboxCapability.executionMode !== "Disabled" || adapter.type === "kubernetes")
      ? setInterval(() => {
          void sandboxAttestationRefresh().catch((err) => {
            logger.warn({ err }, "Sandbox runtime attestation refresh failed");
          });
        }, sandboxAttestationRefreshIntervalMs)
      : undefined;
  sandboxAttestationRefreshTimer?.unref();

  // Agent mTLS bootstrap. When AGENT_MTLS_REQUIRED=true we
  // either load the on-disk cert bundle or, on first start, mint a CSR
  // and POST it to the Server admin enrollment endpoint with
  // AGENT_ENROLL_TOKEN. The fingerprint is then stamped on every
  // outgoing connectRPC fetch so the Server guard maps it to the verified
  // agentId in the `agent_certs` ledger.
  let mtls: ClientFetchMtlsConfig = { enabled: false };
  if (config.AGENT_MTLS_REQUIRED) {
    if (!config.SERVER_HTTP_URL) {
      throw new Error("AGENT_MTLS_REQUIRED=true requires SERVER_HTTP_URL to be set");
    }
    if (!config.AGENT_ENROLL_TOKEN) {
      logger.warn(
        { certDir: config.AGENT_CERT_DIR },
        "AGENT_MTLS_REQUIRED=true with no AGENT_ENROLL_TOKEN — falling back to existing on-disk cert bundle. First-time enrollment will fail.",
      );
    }
    const enrollClient = createHttpEnrollmentClient({ serverBaseUrl: config.SERVER_HTTP_URL });
    const bundle = await ensureCertBundle({
      dir: config.AGENT_CERT_DIR,
      agentId: config.AGENT_ID,
      enrollmentToken: config.AGENT_ENROLL_TOKEN ?? "",
      client: enrollClient,
    });
    const fingerprintSha256 = fingerprintOfPem(bundle.certPem);
    logger.info({ fingerprint: fingerprintSha256 }, "Agent mTLS cert bundle ready");
    mtls = {
      enabled: true,
      fingerprintSha256,
      certPem: bundle.certPem,
      keyPem: bundle.keyPem,
      caCertPem: bundle.caCertPem,
    };
  }

  const serverTransportLiveness = {
    pingIntervalMs: config.AGENT_GRPC_PING_INTERVAL_SEC * 1000,
    pingTimeoutMs: config.AGENT_GRPC_PING_TIMEOUT_SEC * 1000,
  };
  const client = createServerClient(config.SERVER_GRPC_URL, mtls, serverTransportLiveness);
  const reachabilityProbe = config.AGENT_REACHABILITY_PROBE_ENABLED
    ? createServerReachabilityProbe(
        config.SERVER_GRPC_URL,
        mtls,
        serverTransportLiveness.pingTimeoutMs,
      )
    : undefined;
  logger.info(
    { serverUrl: config.SERVER_GRPC_URL, mtls: config.AGENT_MTLS_REQUIRED },
    "Server client created",
  );

  // bootstrap the SpackManager. Master switch + binary path
  // come from config; AGENT_SPACK_ENABLED=false (CI, k8s, edge) keeps the
  // manager `available=false` without probing a missing binary.
  const materialDeliveryEnabled = config.AGENT_SPACK_ENABLED && !config.AGENT_SPACK_EXISTING_PATH;
  const materialDelivery = configureSpackMaterialClient({
    enabled: materialDeliveryEnabled,
    serverUrl: config.SERVER_HTTP_URL,
    cacheDir: config.AGENT_SPACK_CACHE_DIR,
    identity:
      mtls.certPem && mtls.keyPem ? { certPem: mtls.certPem, keyPem: mtls.keyPem } : undefined,
  });
  if (materialDelivery.unavailableReason) {
    logger.warn(
      { reason: materialDelivery.unavailableReason },
      "Spack material delivery unavailable",
    );
  }
  let materialAuditor: SpackSourceAuditor | undefined;
  let managedInstallation: ManagedSpackInstallation | undefined;
  if (config.AGENT_SPACK_AUDIT_ENABLED) {
    const apptainerSha256 = config.AGENT_SPACK_AUDIT_APPTAINER_SHA256;
    const sifPath = config.AGENT_SPACK_AUDIT_SIF_PATH;
    const sifSha256 = config.AGENT_SPACK_AUDIT_SIF_SHA256;
    if (!apptainerSha256 || !sifPath || !sifSha256) {
      throw new Error("Spack source audit runtime profile is incomplete");
    }
    const runtime = {
      trustMode: config.AGENT_SPACK_TRUST_MODE,
      apptainerPath: config.AGENT_SPACK_AUDIT_APPTAINER_PATH,
      apptainerSha256,
      sifPath,
      sifSha256,
    };
    if (config.AGENT_SPACK_EXECUTOR === "slurm" && adapter.type !== "slurm")
      throw new Error("Spack Slurm executor requires Slurm");
    const buildProcess =
      config.AGENT_SPACK_EXECUTOR === "slurm"
        ? slurmSpackProcess(config.AGENT_SPACK_BUILD_PARTITION, undefined, {
            memoryOption:
              adapter instanceof SlurmAdapter
                ? (mib) => adapter.memoryOption(config.AGENT_SPACK_BUILD_PARTITION, mib, 2, 1)
                : undefined,
            binDir: config.AGENT_SLURM_BIN_DIR,
            account: config.AGENT_SPACK_BUILD_ACCOUNT,
            qos: config.AGENT_SPACK_BUILD_QOS,
            managedMemoryMib: config.AGENT_SPACK_MANAGED_MEMORY_MIB,
            memoryLimitMib: config.AGENT_SPACK_SLURM_MEMORY_LIMIT_MIB,
          })
        : undefined;
    materialAuditor = new SpackSourceAuditor({
      profile: runtime,
      process: buildProcess,
      ...(config.AGENT_SPACK_INSTALL_SITE_PROFILE_PATH &&
      config.AGENT_SPACK_INSTALL_SITE_PROFILE_SHA256
        ? {
            site: {
              path: config.AGENT_SPACK_INSTALL_SITE_PROFILE_PATH,
              sha256: config.AGENT_SPACK_INSTALL_SITE_PROFILE_SHA256,
              runtime,
            },
          }
        : {}),
    });
    if (config.AGENT_SPACK_INSTALL_ENABLED) {
      const path = config.AGENT_SPACK_INSTALL_SITE_PROFILE_PATH;
      const sha256 = config.AGENT_SPACK_INSTALL_SITE_PROFILE_SHA256;
      if (!path || !sha256 || adapter.type === "kubernetes") {
        throw new Error("Managed Spack installation requires a pinned native HPC site profile");
      }
      managedInstallation = new ManagedSpackInstallation({
        cacheDir: config.AGENT_SPACK_CACHE_DIR,
        site: { path, sha256, runtime },
        runner: new IsolatedSpackInstallRunner({
          runtime,
          process: buildProcess,
          scheduled: !!buildProcess,
          installTimeoutMs: config.AGENT_SPACK_INSTALL_TIMEOUT_MS,
          managedMemoryMib: config.AGENT_SPACK_MANAGED_MEMORY_MIB,
        }),
      });
    }
  }
  const spackManager = await SpackManager.bootstrap({
    enabled: config.AGENT_SPACK_ENABLED,
    binary: config.AGENT_SPACK_PATH,
    existingPath: config.AGENT_SPACK_EXISTING_PATH,
    spawner,
    requireServerMaterials: true,
    materialClient: materialDelivery.client,
    materialAuditor,
    managedInstallation,
  });
  logger.info(
    {
      available: spackManager.available,
      version: spackManager.version,
      enabled: config.AGENT_SPACK_ENABLED || !!config.AGENT_SPACK_EXISTING_PATH,
      sourceAuditEnabled: config.AGENT_SPACK_AUDIT_ENABLED,
      managedInstallEnabled: config.AGENT_SPACK_INSTALL_ENABLED,
    },
    "Spack manager bootstrap complete",
  );

  // Unknown inventory must not be advertised as an authoritative empty snapshot.
  let installedSoftware: Awaited<ReturnType<typeof spackManager.installedList>> | undefined;
  if (spackManager.available) {
    try {
      installedSoftware = await spackManager.installedList();
      logger.info({ count: installedSoftware.length }, "Initial Spack installed-list cached");
    } catch (err) {
      logger.warn(
        { err },
        "Failed to read initial Spack installed-list; inventory remains unknown",
      );
    }
  }

  // attach the SSH relay handler unless explicitly disabled. The
  // factory receives the stream's outbound enqueue so SshOutput / SshClosed
  // frames ride the same connectRPC channel back to the Server gateway. When
  // AGENT_SSH_ENABLED=false, no handler is attached and the stream answers
  // every SshOpen with a synthetic "ssh handler disabled" close.
  const sshHandlerFactory = config.AGENT_SSH_ENABLED
    ? (enqueue: ConstructorParameters<typeof SshHandler>[0]["enqueue"]) =>
        new SshHandler({
          enqueue,
          logger: logger.child({ component: "ssh" }),
          strictAlgorithms: config.AGENT_SSH_STRICT_ALGORITHMS,
          keepaliveIntervalMs: config.AGENT_SSH_KEEPALIVE_SEC * 1000,
        })
    : undefined;
  logger.info({ enabled: config.AGENT_SSH_ENABLED }, "SSH relay configured");
  const licensedMaterialResolver = new LicensedMaterialResolver({
    restrictedRoot: config.AGENT_LICENSED_MATERIAL_ROOT,
    registry: config.AGENT_LICENSED_MATERIAL_REGISTRY_JSON,
    readonlyMountDriver,
  });
  const dataScanner =
    mtls.enabled && mtls.fingerprintSha256 && mtls.keyPem
      ? createCpLocalDataScanner({
          roots: dataRoots,
          agentId: config.AGENT_ID,
          signer: createCpLocalDataScanSigner({
            keyId: mtls.fingerprintSha256,
            privateKeyPem: mtls.keyPem,
          }),
        })
      : undefined;

  // Start bidirectional stream loop
  const updateController = new AgentUpdateController(
    agentUpdatePath(config.AGENT_DB_PATH),
    process.env.KQ_AGENT_REMOTE_UPDATE === "1" && process.env.KQ_AGENT_SUPERVISED === "1",
    process.env.KQ_RUNNING_RELEASE,
  );
  const downloadPartials = new DownloadPartials(db);
  const stream = new AgentStream({
    downloadPartials,
    ...(process.env.KQ_AGENT_SUPERVISED === "1"
      ? {
          confirmAgentUpdate: () => updateController.confirm(),
          receiveAgentUpdate: (requestId: string, release: string) =>
            updateController.receive(requestId, release),
        }
      : {}),
    federationResultCopy: config.AGENT_FEDERATION_RESULT_COPY ?? undefined,
    federationInputCopy: config.AGENT_FEDERATION_INPUT_COPY ?? undefined,
    federationMediaExport: config.AGENT_FEDERATION_MEDIA_EXPORT
      ? { ...config.AGENT_FEDERATION_MEDIA_EXPORT, agentId: config.AGENT_ID, roots: dataRoots }
      : undefined,
    federationMediaImport: config.AGENT_FEDERATION_MEDIA_IMPORT
      ? { ...config.AGENT_FEDERATION_MEDIA_IMPORT, agentId: config.AGENT_ID, roots: dataRoots }
      : undefined,
    client,
    clientFactory: () => createServerClient(config.SERVER_GRPC_URL, mtls, serverTransportLiveness),
    readSiteOperations: async () => ({
      version: 1,
      observedAt: Date.now(),
      transport:
        process.env.KQ_TRANSPORT_MODE === "ssh-forward"
          ? "ssh-forward"
          : process.env.KQ_TRANSPORT_MODE === "http-proxy"
            ? "http-proxy"
            : "direct",
      trust: config.AGENT_SPACK_TRUST_MODE,
      executor: config.AGENT_SPACK_EXECUTOR,
      materials: materialDelivery.client?.status ?? {
        state: materialDeliveryEnabled ? "blocked" : "disabled",
        active: 0,
      },
      installation: { state: config.AGENT_SPACK_INSTALL_ENABLED ? "idle" : "disabled", active: 0 },
      jobs: { state: "unknown", active: 0 },
      transfers: { state: "unknown", active: 0 },
      update: {
        ...(await readSiteUpdate(config.AGENT_DB_PATH)),
        request: await updateController.report(),
      },
      auditContext: await materialAuditor?.context().catch(() => undefined),
    }),
    adapter,
    agentId: config.AGENT_ID,
    siteName: config.AGENT_SITE_NAME,
    heartbeatIntervalMs: config.HEARTBEAT_INTERVAL_SEC * 1000,
    registrationTimeoutMs: config.AGENT_REGISTRATION_TIMEOUT_SEC * 1000,
    heartbeatAckTimeoutMs: config.AGENT_HEARTBEAT_ACK_TIMEOUT_SEC * 1000,
    ...(reachabilityProbe ? { reachabilityProbe } : {}),
    reachabilityProbeIntervalMs: serverTransportLiveness.pingIntervalMs,
    schedulerMetricsRefreshMs: config.AGENT_SCHEDULER_METRICS_INTERVAL_SEC * 1000,
    schedulerCliTimeoutMs: config.AGENT_SCHEDULER_CLI_TIMEOUT_SEC * 1000,
    metricsSpawner: spawner,
    logger,
    outboundQueue,
    inboundAcks,
    activeRemoteJobs,
    cleanupIntents,
    revocationTombstones,
    spackManager,
    installedSoftware,
    collectOutputs,
    ensureWorkingDir,
    sshHandlerFactory,
    slurmContainerId: config.AGENT_SLURM_CONTAINER_ID,
    fileTransferMaxRetries: config.AGENT_FILE_TRANSFER_MAX_RETRIES,
    fileTransferRetryBackoffSec: config.AGENT_FILE_TRANSFER_RETRY_BACKOFF_SEC,
    fileTransferConnectTo: config.AGENT_FILE_TRANSFER_CONNECT_TO,
    fileTransferStateDir: join(dirname(config.AGENT_DB_PATH), "transfers"),
    containerFileTransferConnectTo:
      config.AGENT_CONTAINER_FILE_TRANSFER_CONNECT_TO ?? config.AGENT_FILE_TRANSFER_CONNECT_TO,
    sandboxCapability,
    assertSandboxRuntimeAttestation: async (sandbox: SandboxJobSpec, runtimeDigest: string) => {
      if (adapter.type === "kubernetes" && sandbox.executionMode === "RootImpersonation") {
        await assertKubernetesSeccompProfileCurrent(config, kubernetesSeccompProfile);
        return;
      }
      if (sandbox.executionMode !== sandboxCapability.executionMode) {
        throw new Error("Sandbox scheduler submission has an unsupported execution mode");
      }
      const runtime = sandboxRuntimeAttestation?.runtimeCache[runtimeDigest];
      if (
        !runtime ||
        runtime.expiresAtUnixMs <= Date.now() ||
        runtime.kind !== sandbox.runtimeKind ||
        runtime.localPath !== sandbox.runtimePath ||
        runtime.runtimeAttestationId !== sandbox.runtimeAttestationId ||
        runtime.apptainerPath !== sandbox.apptainerPath ||
        runtime.seccompProfilePath !== sandbox.seccompProfilePath ||
        runtime.cgroupCheck.path !== sandbox.cgroupCheck?.path ||
        runtime.cgroupCheck.sha256 !== sandbox.cgroupCheck?.sha256 ||
        runtime.attestedQueue !== sandbox.attestedQueue ||
        runtime.attestedNodes.length !== sandbox.attestedNodes?.length ||
        runtime.attestedNodes.some((node, index) => node !== sandbox.attestedNodes?.[index])
      ) {
        throw new Error("HPC Sandbox runtime attestation changed before scheduler submission");
      }
    },
    restrictedExecutionProfile,
    removeRestrictedWorkRoot: (jobId) => removeSandboxRun(config.AGENT_SANDBOX_ROOT, jobId),
    sandboxProcessor,
    releaseSandboxArtifacts: (items) => releaseSandboxArtifacts(config.AGENT_SANDBOX_ROOT, items),
    licensedMaterialResolver,
    prepareJobWorkRoot: (jobId) => dataRoots.prepareJobRoot(jobId),
    removeJobWorkRoot: (jobId) => dataRoots.removeJobRoot(jobId),
    dataDeliveryExecutor,
    dataScanner,
    replicaStore: mtls.enabled ? new AgentReplicaStore(dataRoots, downloadObject) : undefined,
    managedDatasetRootIds: Object.keys(config.AGENT_DATASET_ROOTS_JSON),
  });

  const maintenance = await startMaintenanceControl(
    config.AGENT_MAINTENANCE_SOCKET ?? join(dirname(config.AGENT_DB_PATH), "maintenance.sock"),
    {
      drain: (lease) =>
        stream.drainForMaintenance(lease, () => {
          const conditions: Record<string, string> = {
            active_remote_jobs: "1",
            job_cleanup_intents: "1",
            inbound_dispatch_pending: "acked_at IS NULL",
            outbound_job_status: "1",
            outbound_software_operation_result: "1",
            outbound_queue_validation_shadow_rejection: "1",
            software_executions: "result IS NULL",
            queued_operations: "1",
            local_jobs: "status NOT IN ('completed','failed','cancelled')",
            local_workflow_runs: "status NOT IN ('completed','failed','cancelled')",
          };
          // Synchronous reads run while the stream admission gate is held. Unknown schemas fail closed.
          for (const [table, condition] of Object.entries(conditions)) {
            if (db.get(sql.raw(`SELECT 1 FROM ${table} WHERE ${condition} LIMIT 1`))) return false;
          }
          return true;
        }),
      resume: (lease) => stream.resumeAfterMaintenance(lease),
      stop: () => stream.stop(),
    },
  ).catch(() => {
    logger.warn("Maintenance socket unavailable; automatic maintenance permission is disabled");
    return undefined;
  });

  process.on("SIGINT", () => {
    logger.info("SIGINT received — shutting down");
    if (sandboxAttestationRefreshTimer) clearInterval(sandboxAttestationRefreshTimer);
    void stream.stop();
  });
  process.on("SIGTERM", () => {
    logger.info("SIGTERM received — shutting down");
    if (sandboxAttestationRefreshTimer) clearInterval(sandboxAttestationRefreshTimer);
    void stream.stop();
  });

  let cleanup: Promise<void> | undefined;
  const sweepPartials = () => {
    cleanup ??= downloadPartials
      .sweep()
      .catch((err) => logger.warn({ err }, "Download partial cleanup will retry"))
      .finally(() => {
        cleanup = undefined;
      });
  };
  sweepPartials();
  const partialTimer = setInterval(sweepPartials, 3_600_000);
  partialTimer.unref();
  try {
    await stream.start();
  } finally {
    clearInterval(partialTimer);
    await cleanup;
    if (sandboxAttestationRefreshTimer) clearInterval(sandboxAttestationRefreshTimer);
    await stream.stop();
    await maintenance?.close();
  }
  logger.info("Agent stopped cleanly");
}

(process.argv.includes("--federation-watchdog") ? runFederationWatchdog() : main()).catch((err) => {
  console.error("Agent failed to start:", err);
  process.exit(1);
});
