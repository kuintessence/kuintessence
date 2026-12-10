// Test isolation: uses agent IDs prefixed "po-agent-", org/user emails "po-test-*"

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  agents,
  createPgDb,
  jobs,
  netdriveFiles,
  netdriveReplicas,
  orgs,
  type PgDb,
  schedulerQueues,
  users,
} from "@kuintessence/db";
import { testDatabaseUrl } from "@kuintessence/db/testing";
import type { ServerMessage } from "@kuintessence/proto";
import {
  type SandboxSignedManifest,
  type SoftwareAvailabilityResponse,
  SPACK_EXECUTION_PLACEHOLDER,
  SPACK_PINNED_EXECUTION_PLACEHOLDER,
} from "@kuintessence/shared";
import { eq, like, notLike } from "drizzle-orm";
import { AgentDispatcher } from "../grpc/dispatcher";
import { JobDispatchOutbox } from "../grpc/job-dispatch-outbox";
import { PreferenceService } from "../preferences/preference-service";
import { AgentManager } from "./agent-manager";
import { DataPrerequisitePlacementGate, DataPrerequisitePlanner } from "./data-prerequisite";
import { JobService } from "./job-service";
import {
  availabilityRequestForRequirement,
  type InputUrlResolver,
  PlacementOrchestrator,
} from "./placement-orchestrator";
import { QueueInventoryService } from "./queue-inventory";
import { type QueueAccessContext, QueueRegistryService } from "./queue-registry";

const TEST_DB_URL = testDatabaseUrl();

test("software placement preserves the frozen canonical asset identity", () => {
  expect(
    availabilityRequestForRequirement(
      {
        assetId: "00000000-0000-4000-8000-000000000001",
        name: "zlib",
        version: "1.3.1",
        installable: false,
      },
      ["lab-slurm23"],
    ),
  ).toEqual({
    assetRef: { kind: "spack-package", id: "00000000-0000-4000-8000-000000000001" },
    rawSpec: "zlib@1.3.1",
    targetAgentIds: ["lab-slurm23"],
    installable: false,
  });
});

describe("PlacementOrchestrator", () => {
  let db: PgDb;
  let agentManager: AgentManager;
  let jobService: JobService;
  let preferenceService: PreferenceService;
  let dispatcher: AgentDispatcher;
  let orchestrator: PlacementOrchestrator;
  let userId: string;
  let orgId: string;
  const cleanupJobIds: string[] = [];

  beforeAll(async () => {
    db = createPgDb(TEST_DB_URL);
    agentManager = new AgentManager(db);
    jobService = new JobService(db);
    preferenceService = new PreferenceService(db);
    dispatcher = new AgentDispatcher();
    orchestrator = new PlacementOrchestrator({
      agentManager,
      jobService,
      preferenceService,
      dispatcher,
    });

    const [org] = await db.insert(orgs).values({ name: "po-test-org" }).returning();
    if (!org) throw new Error("failed to create test org");
    orgId = org.id;

    const [user] = await db
      .insert(users)
      .values({ email: "po-test@kuintessence.test", role: "user", orgId })
      .returning();
    if (!user) throw new Error("failed to create test user");
    userId = user.id;

    // Ensure test agents are clean before starting (jobs first to satisfy FK)
    await db.delete(jobs).where(like(jobs.name, "po-test-%"));
    await db.delete(schedulerQueues).where(like(schedulerQueues.queueId, "po-%"));
    await db.delete(agents).where(eq(agents.agentId, "po-agent-1"));
    await db.delete(agents).where(eq(agents.agentId, "po-agent-2"));
  });

  beforeEach(async () => {
    // Neutralise pollution from a dev stack sharing this Postgres: take any
    // non-suite agent (e.g. a running local agent) offline so placement only
    // considers the po-agent-* this suite registers. Tests run sequentially, so
    // this never races another suite's agents.
    await db.update(agents).set({ status: "offline" }).where(notLike(agents.agentId, "po-agent-%"));
  });

  afterAll(async () => {
    // Delete jobs first to satisfy FK constraint (jobs.agent_id → agents.agent_id)
    for (const id of cleanupJobIds) {
      await db.delete(jobs).where(eq(jobs.id, id));
    }
    await db.delete(jobs).where(like(jobs.name, "po-test-%"));
    await db.delete(schedulerQueues).where(like(schedulerQueues.queueId, "po-%"));
    await db.delete(agents).where(eq(agents.agentId, "po-agent-1"));
    await db.delete(agents).where(eq(agents.agentId, "po-agent-2"));
    await db.delete(users).where(eq(users.email, "po-test@kuintessence.test"));
    await db.delete(orgs).where(like(orgs.name, "po-test-%"));
  });

  function mockChannel() {
    const messages: ServerMessage[] = [];
    return {
      messages,
      push: (m: ServerMessage) => messages.push(m),
      close: () => {},
    };
  }

  function sandboxManifest(jobId: string, digest: string): SandboxSignedManifest {
    return {
      jobId,
      script: {
        language: "python",
        entrypoint: "main.py",
        contentBase64: Buffer.from("print('ok')\n").toString("base64"),
        sha256: "1".repeat(64),
        bundleSha256: "2".repeat(64),
      },
      runtime: {
        profileId: "00000000-0000-0000-0000-000000000222",
        kind: "SIF",
        digest,
      },
      executionMode: "RootImpersonation",
      identity: {
        mode: "MappedAccount",
        accountId: "00000000-0000-0000-0000-000000000333",
        backend: "Unix",
        username: "scientist",
        uid: 1001,
        gid: 1001,
        schedulerAccount: null,
        allowedQueues: [],
      },
      mounts: [
        {
          descriptor: "input",
          ioType: "File",
          mode: "ReadOnly",
          relativePath: "inputs/data",
          containerPath: "/kq/inputs/input",
          expectedSha256: "3".repeat(64),
          inlineContentBase64: null,
          batchEntries: [],
          sizeLimitBytes: 1_024,
          required: true,
        },
      ],
      resources: { cpus: 1, memoryMb: 128 },
      limits: { pids: 16, outputBytes: 1_024, logBytes: 1_024 },
      networkDisabled: true,
      envelope: {
        keyId: "test",
        nonce: "nonce-1234567890123456",
        issuedAtUnixMs: 1,
        expiresAtUnixMs: 2,
        manifestSha256: "4".repeat(64),
        signatureBase64: "c2ln",
      },
    };
  }

  test("returns null selectedAgentId when no agents online", async () => {
    // Ensure no po-agent is registered at this point
    await db.delete(agents).where(eq(agents.agentId, "po-agent-1"));
    await db.delete(agents).where(eq(agents.agentId, "po-agent-2"));
    await db.update(agents).set({ status: "offline" }).where(notLike(agents.agentId, "po-agent-%"));

    const job = await jobService.submit(
      {
        name: "po-test-no-agents",
        command: "echo",
        resources: { cpus: 1, memoryMb: 1024 },
      },
      userId,
    );
    cleanupJobIds.push(job.id);

    const r = await orchestrator.placeAndDispatch({
      jobId: job.id,
      job: { name: job.name, command: job.command, resources: { cpus: 1, memoryMb: 1024 } },
      userId,
      userRole: "user",
      orgId,
    });
    expect(r.selectedAgentId).toBeNull();
    expect(r.rejections).toHaveLength(0);
    expect(r.dispatched).toBe(false);
  });

  test("places job on online agent and pushes dispatch", async () => {
    await agentManager.register({
      agentId: "po-agent-1",
      siteName: "po-site",
      providerOrgId: orgId,
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });
    const ch = mockChannel();
    dispatcher.register("po-agent-1", ch);

    const job = await jobService.submit(
      {
        name: "po-test-place",
        command: "echo",
        resources: { cpus: 1, memoryMb: 1024 },
      },
      userId,
    );
    cleanupJobIds.push(job.id);

    const r = await orchestrator.placeAndDispatch({
      jobId: job.id,
      forEachGroup: "d".repeat(64),
      job: { name: job.name, command: job.command, resources: { cpus: 1, memoryMb: 1024 } },
      userId,
      userRole: "user",
      orgId,
    });

    expect(r.selectedAgentId).toBe("po-agent-1");
    expect(r.dispatched).toBe(true);
    expect(ch.messages).toHaveLength(1);
    expect(ch.messages[0]?.payload).toMatchObject({
      case: "dispatchJob",
      value: { forEachGroup: "d".repeat(64) },
    });

    const updated = await jobService.getById(job.id);
    expect(updated?.agentId).toBe("po-agent-1");
    expect(updated?.providerOrgId).toBe(orgId);
    expect(updated?.status).toBe("queued");

    dispatcher.unregister("po-agent-1");
  });

  test("forwards transient workflow Spack intent without changing the durable placeholder", async () => {
    await agentManager.register({
      agentId: "po-agent-1",
      siteName: "po-site",
      providerOrgId: orgId,
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });
    const channel = mockChannel();
    dispatcher.register("po-agent-1", channel);
    try {
      const job = await jobService.submit(
        {
          name: "po-test-spack",
          command: SPACK_EXECUTION_PLACEHOLDER,
          resources: { cpus: 1, memoryMb: 1024 },
        },
        userId,
      );
      cleanupJobIds.push(job.id);
      const spackExecution = { spec: "hello@1.0", command: "hello --count 2" };
      const result = await orchestrator.placeAndDispatch({
        jobId: job.id,
        job: { name: job.name, command: job.command, resources: { cpus: 1, memoryMb: 1024 } },
        spackExecution,
        userId,
        userRole: "user",
        orgId,
      });
      expect(result.dispatched).toBe(true);
      const message = channel.messages[0];
      if (message?.payload.case !== "dispatchJob") throw new Error("missing dispatch");
      expect(message.payload.value.command).toBe("exit 125");
      expect(message.payload.value.spackExecution).toMatchObject(spackExecution);
      expect((await jobService.getById(job.id))?.command).toBe("exit 125");
    } finally {
      dispatcher.unregister("po-agent-1");
    }
  });

  test.each([false, true])(
    "pinned execution requires a verified capable Agent (supported=%s)",
    async (supported) => {
      await agentManager.register({
        agentId: "po-agent-1",
        siteName: "po-site",
        providerOrgId: orgId,
        schedulerType: "slurm",
        schedulerVersion: "23.02.7",
      });
      await db.update(agents).set({ status: "offline" }).where(eq(agents.agentId, "po-agent-2"));
      const channel = {
        ...mockChannel(),
        spackPinnedExecutionV1: supported,
        verifiedCertFingerprint: "a".repeat(64),
      };
      dispatcher.register("po-agent-1", channel);
      try {
        const spec = {
          name: "po-test-pinned-spack",
          command: SPACK_PINNED_EXECUTION_PLACEHOLDER,
          resources: { cpus: 1, memoryMb: 128 },
        };
        const job = await jobService.submit(spec, userId);
        cleanupJobIds.push(job.id);
        const pin = {
          dagHash: "a".repeat(32),
          manifestDigest: `sha256:${"b".repeat(64)}`,
          lockfileDigest: `sha256:${"c".repeat(64)}`,
          spackVersion: "1.0.0" as const,
          target: "linux-ubuntu24.04-x86_64",
        };
        const result = await orchestrator.placeAndDispatch({
          jobId: job.id,
          job: spec,
          spackExecution: { spec: "hello@1.0", command: "hello", pin },
          userId,
          userRole: "user",
          orgId,
        });
        expect(result.dispatched).toBe(supported);
        if (supported) {
          const message = channel.messages[0];
          expect(
            message?.payload.case === "dispatchJob"
              ? message.payload.value.spackExecution?.pin
              : null,
          ).toMatchObject(pin);
          expect((await jobService.getById(job.id))?.command).toBe(
            SPACK_PINNED_EXECUTION_PLACEHOLDER,
          );
        } else {
          expect(channel.messages).toHaveLength(0);
          expect(result.trace?.stages[0]?.name).toBe("spack-execution-pin");
          expect((await jobService.getById(job.id))?.status).toBe("failed");
        }
      } finally {
        dispatcher.unregister("po-agent-1");
      }
    },
  );

  test("workflow waits for governed installation and inventory, replans, then dispatches controlled Spack intent", async () => {
    await agentManager.register({
      agentId: "po-agent-1",
      siteName: "po-site",
      providerOrgId: orgId,
      schedulerType: "slurm",
      schedulerVersion: "23",
    });
    const channel = mockChannel();
    dispatcher.register("po-agent-1", channel);
    let installed = false;
    let installs = 0;
    let inventoryChecks = 0;
    const node = {
      agentId: "po-agent-1",
      siteName: "po-site",
      providerOrgId: orgId,
      status: "online",
      installMode: "explicit-install-grant" as const,
      reasons: [],
    };
    const gated = new PlacementOrchestrator({
      agentManager,
      jobService,
      preferenceService,
      dispatcher,
      softwareAvailability: {
        resolve: async (request): Promise<SoftwareAvailabilityResponse> => {
          if (!request.installable) {
            inventoryChecks++;
            expect(channel.messages).toHaveLength(0);
            if (inventoryChecks >= 2) installed = true;
          }
          return {
            spec: "hello@1.0+mpi",
            installedAvailable: installed ? [node] : [],
            installableAvailable: !installed && request.installable ? [node] : [],
            blocked: !installed && !request.installable ? [{ ...node, reasons: ["missing"] }] : [],
            explanations: [],
          };
        },
      },
      softwareOperations: {
        requestInstallForJob: async () => {
          installs++;
          expect(channel.messages).toHaveLength(0);
          return {
            id: "op",
            agentId: "po-agent-1",
            requestedBy: userId,
            action: "install",
            spec: "hello@1.0+mpi",
            status: "queued",
            stdout: null,
            stderr: null,
            exitCode: null,
            error: null,
            requestedAt: new Date().toISOString(),
            startedAt: null,
            finishedAt: null,
            updatedAt: new Date().toISOString(),
          };
        },
        getOperation: async () => {
          expect(channel.messages).toHaveLength(0);
          return {
            id: "op",
            agentId: "po-agent-1",
            requestedBy: userId,
            action: "install",
            spec: "hello@1.0+mpi",
            status: "succeeded",
            stdout: null,
            stderr: null,
            exitCode: 0,
            error: null,
            requestedAt: new Date().toISOString(),
            startedAt: null,
            finishedAt: null,
            updatedAt: new Date().toISOString(),
          };
        },
      },
    });
    try {
      const input = {
        name: "po-test-wait-install",
        command: SPACK_EXECUTION_PLACEHOLDER,
        resources: { cpus: 1, memoryMb: 1024 },
        softwareRequirements: [
          { name: "hello", version: "1.0", spec: "hello@1.0+mpi", installable: true },
        ],
      };
      const job = await jobService.submit(input, userId);
      const result = await gated.placeAndDispatch({
        jobId: job.id,
        job: input,
        spackExecution: { spec: "hello@1.0+mpi", command: "hello" },
        userId,
        userRole: "user",
        orgId,
      });
      expect(installs).toBe(1);
      expect(inventoryChecks).toBeGreaterThanOrEqual(2);
      expect(result.dispatched).toBe(true);
      expect(channel.messages).toHaveLength(1);
      const message = channel.messages[0];
      if (message?.payload.case !== "dispatchJob") throw new Error("missing dispatch");
      expect(message.payload.value.command).toBe("exit 125");
      expect(message.payload.value.spackExecution?.spec).toBe("hello@1.0+mpi");
    } finally {
      dispatcher.unregister("po-agent-1");
    }
  });

  test("compute-health gate is first in preview and prevents dispatch when enforced", async () => {
    const observedAt = new Date();
    await agentManager.register({
      agentId: "po-agent-1",
      siteName: "po-site",
      providerOrgId: orgId,
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
      computeHealthV1: true,
    });
    await agentManager.heartbeat(
      {
        agentId: "po-agent-1",
        cpuUsagePercent: 10,
        memoryUsedMb: 1_024,
        memoryTotalMb: 8_192,
        computeHealth: {
          state: "unavailable",
          observedAtUnixMs: BigInt(observedAt.getTime()),
          nodeCount: 2,
          operationalNodeCount: 0,
          reason: "no_operational_nodes",
        },
      },
      observedAt,
    );
    const channel = mockChannel();
    dispatcher.register("po-agent-1", channel);
    const healthGated = new PlacementOrchestrator({
      agentManager,
      jobService,
      preferenceService,
      dispatcher,
      computeHealth: { enforce: true, now: () => observedAt },
    });
    const jobInput = {
      name: "po-test-compute-health-gate",
      command: "echo",
      resources: { cpus: 1, memoryMb: 1_024 },
    };

    const preview = await healthGated.runWithTrace({
      job: jobInput,
      userId,
      userRole: "user",
      orgId,
      preview: true,
    });
    expect(preview.stages[0]?.name).toBe("compute-health");
    expect(preview.stages[0]?.rejected[0]?.reason).toContain("no_operational_nodes");
    expect(preview.finalDecision).toBeNull();

    const job = await jobService.submit(jobInput, userId);
    cleanupJobIds.push(job.id);
    const result = await healthGated.placeAndDispatch({
      jobId: job.id,
      job: jobInput,
      userId,
      userRole: "user",
      orgId,
    });

    expect(result.selectedAgentId).toBeNull();
    expect(result.dispatched).toBe(false);
    expect(result.trace?.stages[0]?.name).toBe("compute-health");
    expect(result.rejections).toContainEqual({
      stage: "compute-health",
      agentId: "po-agent-1",
      reason: "compute health reports unavailable: no_operational_nodes",
    });
    expect(channel.messages).toHaveLength(0);

    dispatcher.unregister("po-agent-1");
  });

  test("persists restricted-data-isolation preflight rejection before dispatch", async () => {
    await agentManager.register({
      agentId: "po-agent-1",
      siteName: "po-site",
      providerOrgId: orgId,
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });
    await db
      .update(agents)
      .set({
        sandboxReadiness: "ready",
        sandboxRuntimeCache: [
          {
            kind: "SIF",
            digest: `sha256:${"a".repeat(64)}`,
            signatureVerified: true,
          },
        ],
        restrictedDataIsolation: false,
      })
      .where(eq(agents.agentId, "po-agent-1"));
    const channel = mockChannel();
    dispatcher.register("po-agent-1", channel);
    const jobInput = {
      name: "po-test-restricted-isolation-trace",
      command: "sandbox-manifest",
      resources: { cpus: 1, memoryMb: 1_024 },
    };
    const job = await jobService.submit(jobInput, userId);
    cleanupJobIds.push(job.id);

    const result = await orchestrator.placeAndDispatch({
      jobId: job.id,
      job: jobInput,
      userId,
      userRole: "user",
      orgId,
      restrictedNoEgress: true,
      sandboxExecution: {
        runtimeDigests: { SIF: `sha256:${"a".repeat(64)}` },
        build: async () => sandboxManifest(job.id, `sha256:${"a".repeat(64)}`),
      },
    });

    expect(result.selectedAgentId).toBeNull();
    expect(result.dispatched).toBe(false);
    expect(result.rejections).toContainEqual({
      stage: "restricted-data-isolation",
      agentId: "po-agent-1",
      reason:
        "Restricted no-egress jobs require an Agent advertising trusted restricted-data isolation",
    });
    expect(result.trace?.stages).toEqual([
      {
        name: "restricted-data-isolation",
        inputCount: 1,
        passed: [],
        rejected: [
          {
            agent: {
              agentId: "po-agent-1",
              siteName: "po-site",
              schedulerType: "slurm",
              schedulerVersion: "23.02.7",
            },
            reason:
              "Restricted no-egress jobs require an Agent advertising trusted restricted-data isolation",
          },
        ],
      },
    ]);
    expect((await jobService.getById(job.id))?.placementTrace).toEqual(result.trace);
    expect(channel.messages).toHaveLength(0);

    dispatcher.unregister("po-agent-1");
  });

  test("passes resolved queue metadata to the dispatched job", async () => {
    await agentManager.register({
      agentId: "po-agent-1",
      siteName: "po-site",
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });
    const ch = mockChannel();
    dispatcher.register("po-agent-1", ch);
    await db.insert(schedulerQueues).values({
      queueId: "po-q",
      name: "PO GPU Queue",
      providerOrgId: orgId,
      agentId: "po-agent-1",
      schedulerType: "slurm",
      queueName: "gpu",
      qos: "normal",
      enabled: true,
    });
    const queueAccess = { context: null as QueueAccessContext | null };
    const queueAware = new PlacementOrchestrator({
      agentManager,
      jobService,
      preferenceService,
      dispatcher,
      queueRegistry: {
        resolveForSubmit: async (_queueId: string | undefined, ctx: QueueAccessContext) => {
          queueAccess.context = ctx;
          return {
            queueId: "po-q",
            agentId: "po-agent-1",
            schedulerType: "slurm",
            queueName: "gpu",
            qos: "normal",
            policyTags: [],
          };
        },
        inspectPreferredForSubmit: async () => ({ selections: [], rejections: [] }),
        assertDispatchTargetAvailable: async () => {},
      } as never,
    });

    const job = await jobService.submit(
      {
        name: "po-test-queue-dispatch",
        command: "echo",
        resources: { cpus: 1, memoryMb: 1024 },
        schedulingStrategy: { queueId: "po-q" },
      },
      userId,
    );
    cleanupJobIds.push(job.id);

    const r = await queueAware.placeAndDispatch({
      jobId: job.id,
      job: {
        name: job.name,
        command: job.command,
        resources: { cpus: 1, memoryMb: 1024 },
        schedulingStrategy: { queueId: "po-q" },
      },
      userId,
      userRole: "user",
      orgId,
    });

    expect(r.selectedAgentId).toBe("po-agent-1");
    expect(queueAccess.context?.userId).toBe(userId);
    const dispatch = ch.messages.find((m) => m.payload.case === "dispatchJob");
    expect(dispatch?.payload.case).toBe("dispatchJob");
    if (dispatch?.payload.case === "dispatchJob") {
      expect(dispatch.payload.value.queueName).toBe("gpu");
      expect(dispatch.payload.value.qos).toBe("normal");
    }

    dispatcher.unregister("po-agent-1");
  });

  test("blocks dispatch when queue inventory becomes unavailable after initial resolution", async () => {
    let now = new Date("2026-08-20T01:00:00.000Z");
    await agentManager.register({
      agentId: "po-agent-1",
      siteName: "po-site",
      providerOrgId: orgId,
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });
    const channel = mockChannel();
    dispatcher.register("po-agent-1", channel);
    const inventory = new QueueInventoryService(db, {
      maxAgeSec: 10,
      recoveryHoldSec: 20,
      now: () => now,
    });
    await inventory.declareCapability("po-agent-1", true);
    await inventory.reconcile("po-agent-1", {
      status: "available",
      defaultQueueName: "batch",
      observedAt: now,
      queues: [
        {
          queueName: "batch",
          queueType: "partition",
          isDefault: true,
          state: "up",
          acceptsSubmissions: true,
          observedAt: now,
        },
      ],
    });
    await db.insert(schedulerQueues).values({
      queueId: "po-final-nogo",
      name: "PO final no-go queue",
      providerOrgId: orgId,
      agentId: "po-agent-1",
      schedulerType: "slurm",
      queueName: "batch",
      enabled: true,
    });
    const queueRegistry = new QueueRegistryService(db, undefined, {
      inventory,
      validationMode: "enforce",
    });
    const queueAware = new PlacementOrchestrator({
      agentManager,
      jobService,
      preferenceService,
      dispatcher,
      queueRegistry,
    });
    let stagingCalls = 0;
    queueAware.setInputStager(async () => {
      stagingCalls += 1;
      now = new Date("2026-08-20T01:00:01.000Z");
      await inventory.reconcile("po-agent-1", {
        status: "unavailable",
        reason: "command_failed",
        observedAt: now,
        queues: [],
      });
    });
    const jobInput = {
      name: "po-test-final-queue-nogo",
      command: "echo",
      resources: { cpus: 1, memoryMb: 1_024 },
      workingDir: "/work",
      inputStaging: [{ fileMetadataId: "fm-final-nogo", stagePath: "input.dat" }],
      schedulingStrategy: { queueId: "po-final-nogo" },
    };
    const job = await jobService.submit(jobInput, userId);
    cleanupJobIds.push(job.id);

    const result = await queueAware.placeAndDispatch({
      jobId: job.id,
      job: jobInput,
      userId,
      userRole: "user",
      orgId,
    });

    expect(stagingCalls).toBe(1);
    expect(result.selectedAgentId).toBe("po-agent-1");
    expect(result.dispatched).toBe(false);
    expect(channel.messages).toHaveLength(0);
    expect(await inventory.getForAgent("po-agent-1")).toMatchObject({
      status: "unavailable",
      noGoReason: "command_failed",
      recoveredAt: null,
    });
    expect(await jobService.getById(job.id)).toMatchObject({
      status: "failed",
      errorMessage: expect.stringContaining("Queue validation blocks dispatch"),
    });

    dispatcher.unregister("po-agent-1");
  });

  test("uses preferred queue metadata as a soft placement preference", async () => {
    await agentManager.register({
      agentId: "po-agent-1",
      siteName: "po-site-a",
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });
    await agentManager.register({
      agentId: "po-agent-2",
      siteName: "po-site-b",
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });
    await agentManager.heartbeat({
      agentId: "po-agent-1",
      cpuUsagePercent: 5,
      memoryUsedMb: 100,
      memoryTotalMb: 32_000,
    });
    await agentManager.heartbeat({
      agentId: "po-agent-2",
      cpuUsagePercent: 80,
      memoryUsedMb: 100,
      memoryTotalMb: 32_000,
    });
    const ch1 = mockChannel();
    const ch2 = mockChannel();
    dispatcher.register("po-agent-1", ch1);
    dispatcher.register("po-agent-2", ch2);
    const queueAware = new PlacementOrchestrator({
      agentManager,
      jobService,
      preferenceService,
      dispatcher,
      queueRegistry: {
        resolveForSubmit: async () => null,
        inspectPreferredForSubmit: async () => ({
          selections: [
            {
              queueId: "po-prefer-q",
              agentId: "po-agent-2",
              schedulerType: "slurm",
              queueName: "fast",
              qos: "burst",
              policyTags: [],
            },
          ],
          rejections: [
            {
              queueId: "po-prefer-stale",
              code: "QUEUE_INVENTORY_UNAVAILABLE",
              reason: "stale",
            },
          ],
        }),
        assertDispatchTargetAvailable: async () => {},
      } as never,
    });

    const job = await jobService.submit(
      {
        name: "po-test-prefer-queue-dispatch",
        command: "echo",
        resources: { cpus: 1, memoryMb: 1024 },
      },
      userId,
    );
    cleanupJobIds.push(job.id);

    const r = await queueAware.placeAndDispatch({
      jobId: job.id,
      job: {
        name: job.name,
        command: job.command,
        resources: { cpus: 1, memoryMb: 1024 },
        schedulingStrategy: { preferredQueueIds: ["po-prefer-q"] },
      },
      userId,
      userRole: "user",
      orgId,
    });

    expect(r.selectedAgentId).toBe("po-agent-2");
    expect(r.trace?.softPreferenceRejections).toEqual([
      {
        queueId: "po-prefer-stale",
        code: "QUEUE_INVENTORY_UNAVAILABLE",
        reason: "stale",
      },
    ]);
    expect(ch1.messages).toHaveLength(0);
    const dispatch = ch2.messages.find((m) => m.payload.case === "dispatchJob");
    expect(dispatch?.payload.case).toBe("dispatchJob");
    if (dispatch?.payload.case === "dispatchJob") {
      expect(dispatch.payload.value.queueName).toBe("fast");
      expect(dispatch.payload.value.qos).toBe("burst");
    }

    dispatcher.unregister("po-agent-1");
    dispatcher.unregister("po-agent-2");
  });

  test("preview and dispatch score the same live NetDrive copy and respect an explicit override", async () => {
    await agentManager.register({
      agentId: "po-agent-1",
      siteName: "po-site",
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });
    dispatcher.register("po-agent-1", mockChannel());
    const placement = new PlacementOrchestrator({
      agentManager,
      jobService,
      preferenceService,
      dispatcher,
      db,
    });
    const fileId = crypto.randomUUID();
    const sha256 = "a".repeat(64);
    await db
      .insert(netdriveFiles)
      .values({ id: fileId, ownerId: userId, path: "x", size: 4, sha256, storageKey: "input" });
    await db
      .insert(netdriveReplicas)
      .values({ fileId, sha256, size: 4, siteId: "po-site", lastSeenAt: new Date() });
    const job = {
      name: "po-test-local-input",
      command: "echo",
      resources: { cpus: 1, memoryMb: 1024 },
      workingDir: "/work",
      inputStaging: [
        { fileMetadataId: "not-a-uuid", stagePath: "other" },
        { fileMetadataId: fileId, stagePath: "in.dat" },
      ],
    };
    const principal = { userId, orgId, userRole: "user" as const };
    const score = (trace: Awaited<ReturnType<typeof placement.runWithTrace>> | undefined) =>
      trace?.stages
        .find((stage) => stage.name === "auto")
        ?.passed[0]?.scoreBreakdown?.contributions.find((item) => item.name === "locality")?.raw;
    try {
      expect(score(await placement.runWithTrace({ ...principal, job, preview: true }))).toBe(100);
      expect(
        score(
          await placement.runWithTrace({
            ...principal,
            preview: true,
            job: {
              ...job,
              inputStaging: [],
              dataInputs: {
                input: { source: "netdrive", fileMetadataId: fileId, fileMetadataName: "x" },
              },
            },
          }),
        ),
      ).toBe(100);
      expect(
        score(
          await placement.runWithTrace({
            ...principal,
            job: { ...job, requires: { locality: { dataSites: [] } } },
            preview: true,
          }),
        ),
      ).toBe(50);
      const saved = await jobService.submit(job, userId);
      cleanupJobIds.push(saved.id);
      const result = await placement.placeAndDispatch({ ...principal, jobId: saved.id, job });
      expect(result.dispatched).toBe(true);
      expect(score(result.trace)).toBe(100);
    } finally {
      dispatcher.unregister("po-agent-1");
      await db.delete(netdriveFiles).where(eq(netdriveFiles.id, fileId));
    }
  });

  test("retains the authorized dispatch when the Agent channel drops after placement", async () => {
    await agentManager.register({
      agentId: "po-agent-1",
      siteName: "po-site",
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });
    dispatcher.register("po-agent-1", {
      push: () => {
        throw new Error("connection dropped during dispatch");
      },
      close: () => {},
    });
    const durable = new PlacementOrchestrator({
      agentManager,
      jobService,
      preferenceService,
      dispatcher,
      dispatchOutbox: new JobDispatchOutbox(db, dispatcher),
    });
    const job = await jobService.submit(
      { name: "po-test-durable", command: "echo", resources: { cpus: 1, memoryMb: 16 } },
      userId,
    );
    cleanupJobIds.push(job.id);
    const result = await durable.placeAndDispatch({
      jobId: job.id,
      job: { name: job.name, command: job.command, resources: { cpus: 1, memoryMb: 16 } },
      userId,
      userRole: "user",
      orgId,
    });
    expect(result.dispatched).toBe(false);
    expect(result.pendingDelivery).toBe(true);
    expect((await jobService.getById(job.id))?.status).toBe("queued");
    const channel = mockChannel();
    dispatcher.register("po-agent-1", channel);
    await new JobDispatchOutbox(db, dispatcher).redeliver("po-agent-1");
    expect(channel.messages).toHaveLength(1);
    expect(channel.messages[0]?.payload).toMatchObject({
      case: "dispatchJob",
      value: { jobId: job.id },
    });
    dispatcher.unregister("po-agent-1");
  });

  test("fails fast when DB-online agents have no live Server channel", async () => {
    await agentManager.register({
      agentId: "po-agent-1",
      siteName: "po-site",
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });
    // Deliberately do NOT register a dispatcher channel — pushDispatchJob fails.
    dispatcher.unregister("po-agent-1");

    const job = await jobService.submit(
      { name: "po-test-nochannel", command: "echo", resources: { cpus: 1, memoryMb: 1024 } },
      userId,
    );
    cleanupJobIds.push(job.id);

    const r = await orchestrator.placeAndDispatch({
      jobId: job.id,
      job: { name: job.name, command: job.command, resources: { cpus: 1, memoryMb: 1024 } },
      userId,
      userRole: "user",
      orgId,
    });

    expect(r.selectedAgentId).toBeNull();
    expect(r.dispatched).toBe(false);
    const failed = await jobService.getById(job.id);
    expect(failed?.status).toBe("failed");
    expect(failed?.errorMessage).toBe(
      "No live agent channel is available for this job. Wait for the agent to reconnect and retry.",
    );
  });

  test("stages input files before dispatching the job", async () => {
    await agentManager.register({
      agentId: "po-agent-1",
      siteName: "po-site",
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });
    const ch = mockChannel();
    dispatcher.register("po-agent-1", ch);

    const staged: Array<{
      jobId: string;
      workflowRunId?: string;
      agentId: string;
      actorUserId: string;
      workingDir: string;
      files: unknown[];
    }> = [];
    orchestrator.setInputStager(async (a) => {
      staged.push(a);
    });

    const job = await jobService.submit(
      { name: "po-test-stage", command: "echo", resources: { cpus: 1, memoryMb: 1024 } },
      userId,
    );
    cleanupJobIds.push(job.id);

    const r = await orchestrator.placeAndDispatch({
      jobId: job.id,
      workflowRunId: "00000000-0000-4000-8000-000000000101",
      job: {
        name: job.name,
        command: job.command,
        resources: { cpus: 1, memoryMb: 1024 },
        workingDir: "/work",
        inputStaging: [{ fileMetadataId: "fm-1", stagePath: "mesh.tar.gz" }],
        expectedOutputs: [{ descriptor: "archive", path: "result.tar.gz", isBatch: false }],
        fileOutputDescriptors: ["archive"],
      },
      userId,
      userRole: "user",
      orgId,
    });
    orchestrator.setInputStager(undefined);

    expect(r.dispatched).toBe(true);
    expect(staged).toHaveLength(1);
    expect(staged[0]?.jobId).toBe(job.id);
    expect(staged[0]?.workflowRunId).toBe("00000000-0000-4000-8000-000000000101");
    expect(staged[0]?.agentId).toBe("po-agent-1");
    expect(staged[0]?.actorUserId).toBe(userId);
    expect(staged[0]?.workingDir).toBe("/work");
    expect(staged[0]?.files).toEqual([{ fileMetadataId: "fm-1", stagePath: "mesh.tar.gz" }]);
    const dispatch = ch.messages.find((message) => message.payload.case === "dispatchJob");
    expect(dispatch?.payload.case).toBe("dispatchJob");
    if (dispatch?.payload.case === "dispatchJob") {
      expect(dispatch.payload.value.fileOutputDescriptors).toEqual(["archive"]);
    }

    dispatcher.unregister("po-agent-1");
  });

  test("dispatches input URLs when the Agent owns the implicit working directory", async () => {
    await agentManager.register({
      agentId: "po-agent-1",
      siteName: "po-site",
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });
    const ch = mockChannel();
    dispatcher.register("po-agent-1", ch);
    let genericStagerCalled = false;
    orchestrator.setInputStager(async () => {
      genericStagerCalled = true;
    });
    orchestrator.setInputUrlResolver(async (input) =>
      input.files.map((file) => ({
        ...file,
        sourceUrl: `https://storage.example/${file.fileMetadataId}`,
      })),
    );

    const job = await jobService.submit(
      { name: "po-test-implicit-stage", command: "echo", resources: { cpus: 1, memoryMb: 1024 } },
      userId,
    );
    cleanupJobIds.push(job.id);
    const result = await orchestrator.placeAndDispatch({
      jobId: job.id,
      job: {
        name: job.name,
        command: job.command,
        resources: { cpus: 1, memoryMb: 1024 },
        inputStaging: [{ fileMetadataId: "fm-1", stagePath: "inputs/data.txt" }],
      },
      userId,
      userRole: "user",
      orgId,
    });
    orchestrator.setInputStager(undefined);
    orchestrator.setInputUrlResolver(undefined);

    expect(result.dispatched).toBe(true);
    expect(genericStagerCalled).toBe(false);
    const dispatch = ch.messages.find((message) => message.payload.case === "dispatchJob");
    expect(dispatch?.payload.case).toBe("dispatchJob");
    if (dispatch?.payload.case === "dispatchJob") {
      expect(dispatch.payload.value.workingDir).toBe("");
      expect(dispatch.payload.value.inputStaging[0]?.sourceUrl).toBe(
        "https://storage.example/fm-1",
      );
    }
    dispatcher.unregister("po-agent-1");
  });

  test("dispatches Sandbox Artifact URLs without invoking generic pre-staging", async () => {
    const digest = `sha256:${"a".repeat(64)}`;
    await agentManager.register({
      agentId: "po-agent-1",
      siteName: "po-site",
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
      sandboxReadiness: "ready",
      sandboxCapabilities: { managedRoot: "/var/lib/kuintessence/sandbox" },
      sandboxRuntimeCache: [{ digest, kind: "SIF", signatureVerified: true }],
    });
    const ch = mockChannel();
    dispatcher.register("po-agent-1", ch);
    let genericStagerCalled = false;
    orchestrator.setInputStager(async () => {
      genericStagerCalled = true;
    });
    const resolved: unknown[] = [];
    orchestrator.setInputUrlResolver(async (input) => {
      resolved.push(input);
      return input.files.map((file) => ({
        ...file,
        sourceUrl: `https://storage.example/${file.fileMetadataId}`,
      }));
    });
    const job = await jobService.submit(
      {
        name: "po-test-sandbox-stage",
        command: "sandbox-manifest",
        resources: { cpus: 1, memoryMb: 1024 },
      },
      userId,
    );
    cleanupJobIds.push(job.id);
    const result = await orchestrator.placeAndDispatch({
      jobId: job.id,
      job: {
        name: job.name,
        command: job.command,
        resources: { cpus: 1, memoryMb: 1024 },
        inputStaging: [{ fileMetadataId: "fm-1", stagePath: "inputs/data" }],
      },
      userId,
      userRole: "user",
      orgId,
      sandboxExecution: {
        runtimeDigests: { SIF: digest },
        build: async () => sandboxManifest(job.id, digest),
      },
    });
    orchestrator.setInputStager(undefined);
    orchestrator.setInputUrlResolver(undefined);
    expect(genericStagerCalled).toBe(false);
    expect(resolved).toHaveLength(1);
    expect(result.dispatched).toBe(true);
    const dispatch = ch.messages.find((message) => message.payload.case === "dispatchJob");
    expect(dispatch?.payload.case).toBe("dispatchJob");
    if (dispatch?.payload.case === "dispatchJob") {
      expect(dispatch.payload.value.inputStaging).toHaveLength(1);
      expect(dispatch.payload.value.inputStaging[0]?.fileMetadataId).toBe("fm-1");
      expect(dispatch.payload.value.inputStaging[0]?.stagePath).toBe("inputs/data");
      expect(dispatch.payload.value.inputStaging[0]?.sourceUrl).toBe(
        "https://storage.example/fm-1",
      );
    }
    dispatcher.unregister("po-agent-1");
  });

  test("fails closed when Sandbox Artifact URLs cannot be minted", async () => {
    const digest = `sha256:${"b".repeat(64)}`;
    await agentManager.register({
      agentId: "po-agent-1",
      siteName: "po-site",
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
      sandboxReadiness: "ready",
      sandboxCapabilities: { managedRoot: "/var/lib/kuintessence/sandbox" },
      sandboxRuntimeCache: [{ digest, kind: "SIF", signatureVerified: true }],
    });
    const ch = mockChannel();
    dispatcher.register("po-agent-1", ch);
    const resolved: Parameters<InputUrlResolver>[0][] = [];
    orchestrator.setInputUrlResolver(async (input) => {
      resolved.push(input);
      throw new Error("presign denied");
    });
    const job = await jobService.submit(
      {
        name: "po-test-sandbox-url-failure",
        command: "sandbox-manifest",
        resources: { cpus: 1, memoryMb: 1024 },
      },
      userId,
    );
    cleanupJobIds.push(job.id);
    const result = await orchestrator.placeAndDispatch({
      jobId: job.id,
      workflowRunId: "00000000-0000-4000-8000-000000000102",
      job: {
        name: job.name,
        command: job.command,
        resources: { cpus: 1, memoryMb: 1024 },
        inputStaging: [
          { fileMetadataId: "fm-1", stagePath: "inputs/data-a" },
          { fileMetadataId: "fm-revoked", stagePath: "inputs/data-b" },
        ],
      },
      userId,
      userRole: "user",
      orgId,
      sandboxExecution: {
        runtimeDigests: { SIF: digest },
        build: async () => sandboxManifest(job.id, digest),
      },
    });
    orchestrator.setInputUrlResolver(undefined);
    expect(result.dispatched).toBe(false);
    expect(resolved).toEqual([
      {
        jobId: job.id,
        workflowRunId: "00000000-0000-4000-8000-000000000102",
        actorUserId: userId,
        federation: false,
        files: [
          { fileMetadataId: "fm-1", stagePath: "inputs/data-a" },
          { fileMetadataId: "fm-revoked", stagePath: "inputs/data-b" },
        ],
      },
    ]);
    expect(ch.messages.some((message) => message.payload.case === "dispatchJob")).toBe(false);
    const failed = await jobService.getById(job.id);
    expect(failed?.status).toBe("failed");
    expect(failed?.errorMessage).toBe("Input URL resolution failed: presign denied");
    dispatcher.unregister("po-agent-1");
  });

  test("a staging failure aborts dispatch (dispatched false, no DispatchJob pushed)", async () => {
    await agentManager.register({
      agentId: "po-agent-1",
      siteName: "po-site",
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });
    const ch = mockChannel();
    dispatcher.register("po-agent-1", ch);

    orchestrator.setInputStager(async () => {
      throw new Error("transfer failed");
    });

    const job = await jobService.submit(
      { name: "po-test-stagefail", command: "echo", resources: { cpus: 1, memoryMb: 1024 } },
      userId,
    );
    cleanupJobIds.push(job.id);

    const r = await orchestrator.placeAndDispatch({
      jobId: job.id,
      job: {
        name: job.name,
        command: job.command,
        resources: { cpus: 1, memoryMb: 1024 },
        workingDir: "/work",
        inputStaging: [{ fileMetadataId: "fm-1", stagePath: "mesh.tar.gz" }],
      },
      userId,
      userRole: "user",
      orgId,
    });
    orchestrator.setInputStager(undefined);

    expect(r.selectedAgentId).toBe("po-agent-1");
    expect(r.dispatched).toBe(false);
    expect(ch.messages.some((m) => m.payload.case === "dispatchJob")).toBe(false);
    const failed = await jobService.getById(job.id);
    expect(failed?.status).toBe("failed");
    expect(failed?.errorMessage).toBe("Input staging failed: transfer failed");

    dispatcher.unregister("po-agent-1");
  });

  test("rejection trace recorded when guest role", async () => {
    await agentManager.register({
      agentId: "po-agent-1",
      siteName: "po-site",
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });
    const ch = mockChannel();
    dispatcher.register("po-agent-1", ch);

    const job = await jobService.submit(
      {
        name: "po-test-guest",
        command: "echo",
        resources: { cpus: 1, memoryMb: 1024 },
      },
      userId,
    );
    cleanupJobIds.push(job.id);

    const r = await orchestrator.placeAndDispatch({
      jobId: job.id,
      job: { name: job.name, command: job.command, resources: { cpus: 1, memoryMb: 1024 } },
      userId,
      userRole: "guest",
      orgId,
    });

    expect(r.selectedAgentId).toBeNull();
    expect(r.dispatched).toBe(false);
    expect(r.rejections.some((rj) => rj.stage === "permission")).toBe(true);
    const failed = await jobService.getById(job.id);
    expect(failed?.status).toBe("failed");
    expect(failed?.errorMessage).toBe(
      "No eligible agent found for this job. Open the placement tab for rejection details.",
    );
    dispatcher.unregister("po-agent-1");
    // Agent cleanup is handled by afterAll (must delete jobs before agents due to FK)
  });

  test("hard-rejects non-local candidates from persisted data bindings before the eight placement stages", async () => {
    await agentManager.register({
      agentId: "po-agent-1",
      siteName: "po-site-a",
      providerOrgId: orgId,
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });
    await agentManager.register({
      agentId: "po-agent-2",
      siteName: "po-site-b",
      providerOrgId: orgId,
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });
    const ch1 = mockChannel();
    const ch2 = mockChannel();
    dispatcher.register("po-agent-1", ch1);
    dispatcher.register("po-agent-2", ch2);
    const gate = new DataPrerequisitePlacementGate(
      new DataPrerequisitePlanner({
        resolveVersion: async ({ versionId, manifestDigest }) => ({
          id: versionId,
          manifestDigest,
          available: true,
        }),
        listLocations: async () => [
          {
            locationId: "po-location-b",
            agentId: "po-agent-2",
            siteId: "po-site-b",
            clusterId: "cluster-b",
            kind: "cp-local",
          },
        ],
        verifyAccess: async () => true,
      }),
    );
    const dataAware = new PlacementOrchestrator({
      agentManager,
      jobService,
      preferenceService,
      dispatcher,
      dataPrerequisites: gate,
      loadPersistedDataPrerequisites: async () => [
        {
          assetId: "00000000-0000-4000-8000-000000000901",
          versionId: "00000000-0000-4000-8000-000000000902",
          manifestDigest: "manifest-901",
          requiredPaths: ["input/mesh.dat"],
        },
      ],
    });
    dataAware.setDataDeliveryResolver(async () => []);
    const job = await jobService.submit(
      { name: "po-test-data-locality", command: "echo", resources: { cpus: 1, memoryMb: 1024 } },
      userId,
    );
    cleanupJobIds.push(job.id);
    const result = await dataAware.placeAndDispatch({
      jobId: job.id,
      job: {
        name: job.name,
        command: job.command,
        resources: { cpus: 1, memoryMb: 1024 },
      },
      userId,
      userRole: "user",
      orgId,
    });
    expect(result.selectedAgentId).toBe("po-agent-2");
    expect(result.dispatched).toBe(true);
    expect(ch1.messages.some((message) => message.payload.case === "dispatchJob")).toBe(false);
    expect(ch2.messages.some((message) => message.payload.case === "dispatchJob")).toBe(true);
    dispatcher.unregister("po-agent-1");
    dispatcher.unregister("po-agent-2");
  });

  test("fails before staging when Agent-managed data is mixed with NetDrive artifacts", async () => {
    await agentManager.register({
      agentId: "po-agent-1",
      siteName: "po-site",
      providerOrgId: orgId,
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });
    const channel = mockChannel();
    dispatcher.register("po-agent-1", channel);
    const dataAware = new PlacementOrchestrator({
      agentManager,
      jobService,
      preferenceService,
      dispatcher,
      loadPersistedDataPrerequisites: async () => [
        {
          assetId: "00000000-0000-4000-8000-000000000911",
          versionId: "00000000-0000-4000-8000-000000000912",
          manifestDigest: "manifest-912",
          requiredPaths: ["input/data.dat"],
        },
      ],
    });
    dataAware.setDataDeliveryResolver(async () => [
      {
        bindingId: "00000000-0000-4000-8000-000000000913",
        inputDescriptor: "dataset",
        locationId: "00000000-0000-4000-8000-000000000914",
        assetId: "00000000-0000-4000-8000-000000000911",
        versionId: "00000000-0000-4000-8000-000000000912",
        manifestDigest: "manifest-912",
        selectedEntries: [{ path: "data.dat", sha256: "fixture", sizeBytes: 1 }],
        stagePath: "dataset",
        method: "object-download",
        restricted: false,
        leaseId: "00000000-0000-4000-8000-000000000915",
        leaseExpiresAtUnixMs: Date.now() + 60_000,
      },
    ]);
    let staged = false;
    dataAware.setInputStager(async () => {
      staged = true;
    });
    const job = await jobService.submit(
      { name: "po-test-managed-mixed-io", command: "echo", resources: { cpus: 1, memoryMb: 64 } },
      userId,
    );
    cleanupJobIds.push(job.id);

    const result = await dataAware.placeAndDispatch({
      jobId: job.id,
      job: {
        name: job.name,
        command: job.command,
        resources: { cpus: 1, memoryMb: 64 },
        workingDir: "/server/work/job",
        inputStaging: [{ fileMetadataId: "file-1", stagePath: "input.dat" }],
        expectedOutputs: [
          { descriptor: "archive", path: "archive.tar.gz", isBatch: false, pathsOnly: true },
        ],
        fileOutputDescriptors: ["archive"],
      },
      userId,
      userRole: "user",
      orgId,
    });

    expect(result.dispatched).toBe(false);
    expect(staged).toBe(false);
    expect(channel.messages.some((message) => message.payload.case === "dispatchJob")).toBe(false);
    const failed = await jobService.getById(job.id);
    expect(failed?.status).toBe("failed");
    expect(failed?.errorMessage).toContain("cannot mix Agent-managed data");
    dispatcher.unregister("po-agent-1");
  });
});
