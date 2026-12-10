// Test isolation: uses agent IDs prefixed "grpc-test-agent" and a per-run email
// to avoid collision with other test suites running in parallel.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { create } from "@bufbuild/protobuf";
import type { ConnectRouter } from "@connectrpc/connect";
import {
  agentInstalledSoftware,
  agentMetrics,
  agents,
  createPgDb,
  jobs,
  orgs,
  type PgDb,
  users,
} from "@kuintessence/db";
import { testDatabaseUrl } from "@kuintessence/db/testing";
import {
  AgentMessageSchema,
  ComputeHealthSchema,
  ComputeHealthState,
  FederationExecutionDecision,
  type FederationExecutionRequest,
  FederationExecutionRequestSchema,
  type FederationExecutionResponse,
  FederationExecutionResponseSchema,
  FederationInputCopyReportSchema,
  FederationInputGrantRequestSchema,
  FederationInputGrantResponseSchema,
  FederationMediaExportLeaseRequestSchema,
  FederationMediaExportLeaseResponseSchema,
  FederationMediaImportGrantResponseSchema,
  FederationMediaImportKeyRequestSchema,
  FederationResultCopyReportSchema,
  FederationResultGrantRequestSchema,
  FederationResultGrantResponseSchema,
  GpuMetricSchema,
  HeartbeatSchema,
  InstalledSoftwareReportSchema,
  InstalledSpecSchema,
  JobStatusUpdateSchema,
  JobStatus as ProtoJobStatus,
  QueueInventorySchema,
  QueueInventoryStatus,
  QueueValidationShadowRejectionSchema,
  RegisterRequestSchema,
  SandboxCapabilitySchema,
  SandboxRuntimeCacheEntrySchema,
  SandboxRuntimeKind,
  SandboxSelfAccountSchema,
  SandboxTrustedExecutionProfileSchema,
  SchedulerQueueFactSchema,
  SchedulerQueueState,
  SchedulerQueueType,
  SchedulerType,
  type ServerMessage,
} from "@kuintessence/proto";
import { SandboxTrustedExecutionProfileSchema as TrustedProfileSchema } from "@kuintessence/shared";
import { FederationError } from "@kuintessence/shared/federation";
import { eq } from "drizzle-orm";
import pino from "pino";
import { runWithMtlsContext } from "../auth/mtls-context";
import { AuthorizationUnavailableError } from "../authz/service";
import { AgentManager } from "../services/agent-manager";
import { JobService } from "../services/job-service";
import type { QueueInventoryService } from "../services/queue-inventory";
import {
  emptyQueueObservabilitySnapshot,
  QueueObservabilityService,
} from "../services/queue-observability";
import { InstalledRegistry } from "../software-governance/installed-registry";
import { PgAgentMetricsRecorder } from "../software-governance/metrics-recorder";
import {
  collectedForJobCompletion,
  registerAgentHandler,
  sandboxCapabilityFacts,
} from "./agent-handler";
import { AgentDispatcher } from "./dispatcher";

const TEST_DB_URL = testDatabaseUrl();
const TEST_USER_EMAIL = `grpc-test-${crypto.randomUUID()}@kuintessence.test`;
const testLogger = pino({ level: "silent" });

function createQueueObservability(db: PgDb): QueueObservabilityService {
  return new QueueObservabilityService(db, {
    getCoverage: async () => emptyQueueObservabilitySnapshot().coverage,
  });
}

test("restricted no-egress completion discards a malicious Agent payload", () => {
  expect(collectedForJobCompletion(true, { stdout: "secret", artifact: "base64-data" })).toEqual(
    {},
  );
  expect(collectedForJobCompletion(false, { result: "safe" })).toEqual({ result: "safe" });
});

test("normalizes protobuf restricted execution profile and rejects incomplete claims", () => {
  const profile = {
    profileId: "ca12ed00-4f54-4000-8000-000000000001",
    apptainerCanonicalPath: "/usr/bin/apptainer",
    apptainerSha256: "a".repeat(64),
    sifCanonicalPath: "/opt/kq/bash.sif",
    sifSha256: "b".repeat(64),
    trustedWrapperCanonicalPath: "/usr/libexec/kuintessence/kq-sandbox-wrapper",
    trustedWrapperSha256: "c".repeat(64),
  };
  for (const valid of [true, false]) {
    const message = create(SandboxCapabilitySchema, {
      restrictedExecutionProfile: create(SandboxTrustedExecutionProfileSchema, {
        ...profile,
        trustedWrapperSha256: valid ? profile.trustedWrapperSha256 : "",
      }),
    });
    expect(message.restrictedExecutionProfile?.$typeName).toBeDefined();
    const facts = sandboxCapabilityFacts(message);
    const stored = facts.sandboxCapabilities?.restrictedExecutionProfile;
    if (valid) {
      expect(stored).toEqual(profile);
      expect(TrustedProfileSchema.parse(stored)).toEqual(profile);
    } else expect(stored).toBeUndefined();
  }
});

test("normalizes SelfAccount capability and rejects unsafe runtime attestation timestamps", () => {
  const attestationId = "a".repeat(64);
  const facts = sandboxCapabilityFacts(
    create(SandboxCapabilitySchema, {
      enabled: true,
      readiness: "ready",
      executionMode: "SelfAccount",
      selfAccount: create(SandboxSelfAccountSchema, {
        username: "kqagent",
        uid: 1001,
        gid: 1001,
      }),
      runtimeCache: [
        create(SandboxRuntimeCacheEntrySchema, {
          digest: "sha256:1111111111111111111111111111111111111111111111111111111111111111",
          kind: SandboxRuntimeKind.SIF,
          signatureVerified: true,
          runtimeAttestationId: attestationId,
          attestedNodes: ["compute-01", "  "],
          attestedQueue: "compute",
          expiresAtUnixMs: 1_725_000_000_000n,
        }),
        create(SandboxRuntimeCacheEntrySchema, {
          digest: "sha256:2222222222222222222222222222222222222222222222222222222222222222",
          kind: SandboxRuntimeKind.OCI,
          signatureVerified: true,
          runtimeAttestationId: attestationId,
          attestedNodes: ["compute-02"],
          attestedQueue: "../other",
          expiresAtUnixMs: BigInt(Number.MAX_SAFE_INTEGER) + 1n,
        }),
      ],
    }),
  );

  expect(facts).toEqual({
    rootMode: false,
    sandboxReadiness: "ready",
    sandboxCapabilities: {
      enabled: true,
      networkIsolation: false,
      cgroups: false,
      seccomp: false,
      sifSignatureVerification: false,
      ecl: false,
      replayProtection: false,
      missingRequirements: [],
      managedRoot: "",
      executionMode: "SelfAccount",
      selfAccount: { username: "kqagent", uid: 1001, gid: 1001 },
    },
    sandboxRuntimeCache: [
      {
        digest: "sha256:1111111111111111111111111111111111111111111111111111111111111111",
        kind: "SIF",
        signatureVerified: true,
        runtimeAttestationId: attestationId,
        attestedNodes: ["compute-01"],
        attestedQueue: "compute",
        expiresAtUnixMs: 1_725_000_000_000,
      },
      {
        digest: "sha256:2222222222222222222222222222222222222222222222222222222222222222",
        kind: "OCI",
        signatureVerified: true,
        runtimeAttestationId: attestationId,
        attestedNodes: ["compute-02"],
      },
    ],
  });

  expect(
    sandboxCapabilityFacts(
      create(SandboxCapabilitySchema, {
        rootMode: true,
      }),
    ),
  ).toMatchObject({ sandboxCapabilities: { executionMode: "RootImpersonation" } });
});

// ---------------------------------------------------------------------------
// Minimal mock router — captures the connect handler so we can invoke it
// directly without a real HTTP server.
// ---------------------------------------------------------------------------
type ConnectImpl = (requests: AsyncIterable<unknown>) => AsyncIterable<unknown>;

interface MockHandlers {
  connect?: ConnectImpl;
}

function createMockRouter(): { router: ConnectRouter; handlers: MockHandlers } {
  const handlers: MockHandlers = {};
  const router = {
    service: (_service: unknown, impls: { connect?: ConnectImpl }) => {
      handlers.connect = impls.connect;
      return router;
    },
    rpc: () => router,
    handlers: [],
  } as unknown as ConnectRouter;
  return { router, handlers };
}

async function* iter<T>(...items: T[]): AsyncIterable<T> {
  for (const item of items) {
    yield item;
  }
}

async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of stream) out.push(item);
  return out;
}

// Identity pinning (commit ad35d56): heartbeat / jobStatus / installed-software
// frames are ignored until a `register` frame establishes the stream identity.
// Every stream that sends those frames must open with this register frame.
function registerFrame() {
  return create(AgentMessageSchema, {
    payload: {
      case: "register",
      value: create(RegisterRequestSchema, {
        agentId: "grpc-test-agent-1",
        siteName: "grpc-test-site",
        schedulerType: SchedulerType.SLURM,
        schedulerVersion: "23.02.7",
      }),
    },
  });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("agent-handler", () => {
  let db: PgDb;
  let agentManager: AgentManager;
  let jobService: JobService;
  let testUserId: string;
  let testOrgId: string;
  let testJobId: string;

  beforeAll(async () => {
    db = createPgDb(TEST_DB_URL);
    agentManager = new AgentManager(db);
    jobService = new JobService(db);

    const [org] = await db.insert(orgs).values({ name: "test-org-grpc" }).returning();
    if (!org) throw new Error("failed to create org");
    testOrgId = org.id;

    const [user] = await db
      .insert(users)
      .values({ email: TEST_USER_EMAIL, role: "user", orgId: testOrgId })
      .returning();
    if (!user) throw new Error("failed to create user");
    testUserId = user.id;

    const job = await jobService.submit(
      {
        name: "test-grpc-job",
        command: "echo hi",
        resources: { cpus: 1, memoryMb: 1024 },
      },
      testUserId,
    );
    testJobId = job.id;
  });

  afterAll(async () => {
    await db.delete(jobs).where(eq(jobs.id, testJobId));
    await db
      .delete(agentInstalledSoftware)
      .where(eq(agentInstalledSoftware.agentId, "grpc-test-agent-1"));
    await db.delete(agentMetrics).where(eq(agentMetrics.agentId, "grpc-test-agent-1"));
    await db.delete(agents).where(eq(agents.agentId, "grpc-test-agent-1"));
    await db.delete(users).where(eq(users.id, testUserId));
    await db.delete(orgs).where(eq(orgs.id, testOrgId));
  });

  test.each(["granted", "denied", "legacy", "copy-only", "unverified", "replaced"] as const)(
    "result copy RPC trust and nonblocking delivery: %s",
    async (mode) => {
      const { router, handlers } = createMockRouter();
      const dispatcher = new AgentDispatcher();
      const heartbeat = Promise.withResolvers<void>();
      const done = Promise.withResolvers<void>();
      const calls: string[] = [];
      registerAgentHandler(router, {
        agentManager,
        jobService,
        logger: testLogger,
        dispatcher,
        federationResults: {
          canCopy: true,
          grant: async (agentId, request) => {
            calls.push(agentId);
            await heartbeat.promise;
            if (mode === "denied") throw new Error("secret storage credential");
            return create(FederationResultGrantResponseSchema, {
              requestId: request.requestId,
              grantJson: "short-lived-ticket",
            });
          },
          report: async () => {},
        },
      });
      await agentManager.register({
        agentId: "grpc-test-agent-1",
        siteName: "test",
        schedulerType: "slurm",
        schedulerVersion: "test",
      });
      const register = registerFrame();
      if (register.payload.case !== "register") throw new Error("Missing register");
      register.payload.value.federationResultCopyV1 = mode !== "legacy";
      register.payload.value.federationResultVerifyV1 = mode !== "copy-only";
      async function* messages() {
        yield register;
        yield create(AgentMessageSchema, {
          payload: {
            case: "federationResultGrantRequest",
            value: create(FederationResultGrantRequestSchema, {
              requestId: crypto.randomUUID(),
              bindingJson: "{}",
            }),
          },
        });
        yield create(AgentMessageSchema, {
          payload: {
            case: "heartbeat",
            value: create(HeartbeatSchema, { agentId: "grpc-test-agent-1", sequence: 1n }),
          },
        });
        await done.promise;
      }
      const connect = handlers.connect;
      if (!connect) throw new Error("Missing handler");
      const output = await runWithMtlsContext(
        {
          agentId: mode === "unverified" ? null : "grpc-test-agent-1",
          fingerprintSha256: mode === "unverified" ? null : "verified",
        },
        async () => {
          const responses: ServerMessage[] = [];
          for await (const raw of connect(messages())) {
            const message = raw as ServerMessage;
            responses.push(message);
            if (message.payload.case === "heartbeatAck") {
              if (mode === "replaced")
                dispatcher.register("grpc-test-agent-1", { push: () => {}, close: () => {} });
              heartbeat.resolve();
              if (["legacy", "copy-only", "unverified", "replaced"].includes(mode)) done.resolve();
            }
            if (message.payload.case === "federationResultGrantResponse") done.resolve();
          }
          return responses;
        },
      );
      expect(calls).toEqual(
        ["legacy", "copy-only", "unverified"].includes(mode) ? [] : ["grpc-test-agent-1"],
      );
      const registration = output.find((message) => message.payload.case === "registerResponse");
      if (registration?.payload.case !== "registerResponse")
        throw new Error("Missing registration");
      expect(registration.payload.value.federationResultCopyV1Supported).toBe(
        !["legacy", "copy-only", "unverified"].includes(mode),
      );
      const grants = output.flatMap((message) =>
        message.payload.case === "federationResultGrantResponse"
          ? [message.payload.value.grantJson]
          : [],
      );
      expect(grants).toEqual(
        mode === "granted" ? ["short-lived-ticket"] : mode === "denied" ? [""] : [],
      );
    },
  );

  test.each(["granted", "denied", "legacy", "copy-only", "unverified", "replaced"] as const)(
    "input copy RPC trust and nonblocking delivery: %s",
    async (mode) => {
      const { router, handlers } = createMockRouter();
      const dispatcher = new AgentDispatcher();
      const heartbeat = Promise.withResolvers<void>();
      const done = Promise.withResolvers<void>();
      const calls: string[] = [];
      registerAgentHandler(router, {
        agentManager,
        jobService,
        logger: testLogger,
        dispatcher,
        federationInputs: {
          canCopy: true,
          grant: async (agentId, request) => {
            calls.push(agentId);
            await heartbeat.promise;
            if (mode === "denied") throw new Error("secret storage credential");
            return create(FederationInputGrantResponseSchema, {
              requestId: request.requestId,
              grantJson: "short-lived-ticket",
            });
          },
          report: async () => {},
        },
      });
      await agentManager.register({
        agentId: "grpc-test-agent-1",
        siteName: "test",
        schedulerType: "slurm",
        schedulerVersion: "test",
      });
      const register = registerFrame();
      if (register.payload.case !== "register") throw new Error("Missing register");
      register.payload.value.federationInputCopyV1 = mode !== "legacy";
      register.payload.value.federationInputVerifyV1 = mode !== "copy-only";
      async function* messages() {
        yield register;
        yield create(AgentMessageSchema, {
          payload: {
            case: "federationInputGrantRequest",
            value: create(FederationInputGrantRequestSchema, {
              requestId: crypto.randomUUID(),
              bindingJson: "{}",
            }),
          },
        });
        yield create(AgentMessageSchema, {
          payload: {
            case: "heartbeat",
            value: create(HeartbeatSchema, { agentId: "grpc-test-agent-1", sequence: 1n }),
          },
        });
        await done.promise;
      }
      const connect = handlers.connect;
      if (!connect) throw new Error("Missing handler");
      const output = await runWithMtlsContext(
        {
          agentId: mode === "unverified" ? null : "grpc-test-agent-1",
          fingerprintSha256: mode === "unverified" ? null : "verified",
        },
        async () => {
          const responses: ServerMessage[] = [];
          for await (const raw of connect(messages())) {
            const message = raw as ServerMessage;
            responses.push(message);
            if (message.payload.case === "heartbeatAck") {
              if (mode === "replaced")
                dispatcher.register("grpc-test-agent-1", { push: () => {}, close: () => {} });
              heartbeat.resolve();
              if (["legacy", "copy-only", "unverified", "replaced"].includes(mode)) done.resolve();
            }
            if (message.payload.case === "federationInputGrantResponse") done.resolve();
          }
          return responses;
        },
      );
      expect(calls).toEqual(
        ["legacy", "copy-only", "unverified"].includes(mode) ? [] : ["grpc-test-agent-1"],
      );
      const registration = output.find((message) => message.payload.case === "registerResponse");
      if (registration?.payload.case !== "registerResponse")
        throw new Error("Missing registration");
      expect(registration.payload.value.federationInputCopyV1Supported).toBe(
        !["legacy", "copy-only", "unverified"].includes(mode),
      );
      const grants = output.flatMap((message) =>
        message.payload.case === "federationInputGrantResponse"
          ? [message.payload.value.grantJson]
          : [],
      );
      expect(grants).toEqual(
        mode === "granted" ? ["short-lived-ticket"] : mode === "denied" ? [""] : [],
      );
    },
  );

  test.each(["granted", "denied", "legacy", "directory-only", "unverified", "replaced"] as const)(
    "media export RPC trust and nonblocking delivery: %s",
    async (mode) => {
      const { router, handlers } = createMockRouter();
      const dispatcher = new AgentDispatcher();
      const heartbeat = Promise.withResolvers<void>();
      const done = Promise.withResolvers<void>();
      const calls: string[] = [];
      registerAgentHandler(router, {
        agentManager,
        jobService,
        logger: testLogger,
        dispatcher,
        federationMediaExports: {
          grant: async (agentId, request) => {
            calls.push(agentId);
            await heartbeat.promise;
            if (mode === "denied") throw new Error("secret storage credential");
            return create(FederationMediaExportLeaseResponseSchema, {
              requestId: request.requestId,
              grantJson: "short-lived-export-lease",
            });
          },
          report: async () => {},
        },
      });
      await agentManager.register({
        agentId: "grpc-test-agent-1",
        siteName: "test",
        schedulerType: "slurm",
        schedulerVersion: "test",
      });
      const register = registerFrame();
      if (register.payload.case !== "register") throw new Error("Missing register");
      register.payload.value.federationMediaExportV1 = mode !== "legacy";
      register.payload.value.federationMediaObjectExportV1 = mode !== "directory-only";
      async function* messages() {
        yield register;
        yield create(AgentMessageSchema, {
          payload: {
            case: "federationMediaExportLeaseRequest",
            value: create(FederationMediaExportLeaseRequestSchema, {
              requestId: crypto.randomUUID(),
              bindingJson: "{}",
            }),
          },
        });
        yield create(AgentMessageSchema, {
          payload: {
            case: "heartbeat",
            value: create(HeartbeatSchema, { agentId: "grpc-test-agent-1", sequence: 1n }),
          },
        });
        await done.promise;
      }
      const connect = handlers.connect;
      if (!connect) throw new Error("Missing handler");
      const output = await runWithMtlsContext(
        {
          agentId: mode === "unverified" ? null : "grpc-test-agent-1",
          fingerprintSha256: mode === "unverified" ? null : "verified",
        },
        async () => {
          const responses: ServerMessage[] = [];
          for await (const raw of connect(messages())) {
            const message = raw as ServerMessage;
            responses.push(message);
            if (message.payload.case === "heartbeatAck") {
              if (mode === "replaced")
                dispatcher.register("grpc-test-agent-1", { push: () => {}, close: () => {} });
              heartbeat.resolve();
              if (["legacy", "unverified", "replaced"].includes(mode)) done.resolve();
            }
            if (message.payload.case === "federationMediaExportLeaseResponse") done.resolve();
          }
          return responses;
        },
      );
      expect(calls).toEqual(["legacy", "unverified"].includes(mode) ? [] : ["grpc-test-agent-1"]);
      const registration = output.find((message) => message.payload.case === "registerResponse");
      if (registration?.payload.case !== "registerResponse")
        throw new Error("Missing registration");
      expect(registration.payload.value.federationMediaExportV1Supported).toBe(
        !["legacy", "unverified"].includes(mode),
      );
      expect(registration.payload.value.federationMediaObjectExportV1Supported).toBe(
        !["legacy", "unverified", "directory-only"].includes(mode),
      );
      const grants = output.flatMap((message) =>
        message.payload.case === "federationMediaExportLeaseResponse"
          ? [message.payload.value.grantJson]
          : [],
      );
      expect(grants).toEqual(
        ["granted", "directory-only"].includes(mode)
          ? ["short-lived-export-lease"]
          : mode === "denied"
            ? [""]
            : [],
      );
    },
  );
  test.each(["granted", "denied", "legacy", "unverified", "replaced"] as const)(
    "media import RPC trust and nonblocking delivery: %s",
    async (mode) => {
      const { router, handlers } = createMockRouter();
      const dispatcher = new AgentDispatcher();
      const heartbeat = Promise.withResolvers<void>();
      const done = Promise.withResolvers<void>();
      const calls: string[] = [];
      registerAgentHandler(router, {
        agentManager,
        jobService,
        logger: testLogger,
        dispatcher,
        federationMediaImports: {
          grant: async (agentId, request) => {
            calls.push(agentId);
            await heartbeat.promise;
            if (mode === "denied") throw new Error("secret storage credential");
            return create(FederationMediaImportGrantResponseSchema, {
              requestId: request.requestId,
              grantJson: "short-lived-import-grant",
            });
          },
          report: async () => {},
        },
      });
      await agentManager.register({
        agentId: "grpc-test-agent-1",
        siteName: "test",
        schedulerType: "slurm",
        schedulerVersion: "test",
      });
      const register = registerFrame();
      if (register.payload.case !== "register") throw new Error("Missing register");
      register.payload.value.federationMediaImportV1 = mode !== "legacy";
      async function* messages() {
        yield register;
        yield create(AgentMessageSchema, {
          payload: {
            case: "federationMediaImportKeyRequest",
            value: create(FederationMediaImportKeyRequestSchema, {
              requestId: crypto.randomUUID(),
              bindingJson: "{}",
            }),
          },
        });
        yield create(AgentMessageSchema, {
          payload: {
            case: "heartbeat",
            value: create(HeartbeatSchema, { agentId: "grpc-test-agent-1", sequence: 1n }),
          },
        });
        await done.promise;
      }
      const connect = handlers.connect;
      if (!connect) throw new Error("Missing handler");
      const output = await runWithMtlsContext(
        {
          agentId: mode === "unverified" ? null : "grpc-test-agent-1",
          fingerprintSha256: mode === "unverified" ? null : "verified",
        },
        async () => {
          const responses: ServerMessage[] = [];
          for await (const raw of connect(messages())) {
            const message = raw as ServerMessage;
            responses.push(message);
            if (message.payload.case === "heartbeatAck") {
              if (mode === "replaced")
                dispatcher.register("grpc-test-agent-1", { push: () => {}, close: () => {} });
              heartbeat.resolve();
              if (["legacy", "unverified", "replaced"].includes(mode)) done.resolve();
            }
            if (message.payload.case === "federationMediaImportGrantResponse") done.resolve();
          }
          return responses;
        },
      );
      expect(calls).toEqual(["legacy", "unverified"].includes(mode) ? [] : ["grpc-test-agent-1"]);
      const registration = output.find((message) => message.payload.case === "registerResponse");
      if (registration?.payload.case !== "registerResponse")
        throw new Error("Missing registration");
      expect(registration.payload.value.federationMediaImportV1Supported).toBe(
        !["legacy", "unverified"].includes(mode),
      );
      const grants = output.flatMap((message) =>
        message.payload.case === "federationMediaImportGrantResponse"
          ? [message.payload.value.grantJson]
          : [],
      );
      expect(grants).toEqual(
        mode === "granted" ? ["short-lived-import-grant"] : mode === "denied" ? [""] : [],
      );
    },
  );

  test.each([
    "input",
    "result",
    "target-input",
    "target-result",
    "old-target-input",
    "old-target-result",
    "legacy",
    "no-import",
    "no-source",
    "no-target",
    "no-verify",
    "unverified",
  ] as const)("media upload RPC negotiates complete capabilities: %s", async (mode) => {
    const result = mode.endsWith("result");
    const targetOnly = mode.includes("target-");
    const independent = mode.startsWith("target-");
    const { router, handlers } = createMockRouter();
    const dispatcher = new AgentDispatcher();
    const done = Promise.withResolvers<void>();
    registerAgentHandler(router, {
      agentManager,
      jobService,
      logger: testLogger,
      dispatcher,
      federationMediaImports:
        mode === "no-source"
          ? undefined
          : {
              grant: async (_id, request) =>
                create(FederationMediaImportGrantResponseSchema, { requestId: request.requestId }),
              report: async () => {},
            },
      federationInputs:
        mode === "no-target" || result
          ? undefined
          : {
              canCopy: !targetOnly,
              grant: async (_id, request) =>
                create(FederationInputGrantResponseSchema, { requestId: request.requestId }),
              report: async () => {},
            },
      federationResults: result
        ? {
            canCopy: !targetOnly,
            grant: async (_id, request) =>
              create(FederationResultGrantResponseSchema, { requestId: request.requestId }),
            report: async () => {},
          }
        : undefined,
    });
    await agentManager.register({
      agentId: "grpc-test-agent-1",
      siteName: "test",
      schedulerType: "slurm",
      schedulerVersion: "test",
    });
    const frame = registerFrame();
    if (frame.payload.case !== "register") throw new Error("Missing registration");
    Object.assign(frame.payload.value, {
      federationMediaImportV1: mode !== "no-import",
      federationMediaUploadV1: mode !== "legacy",
      federationTargetTransferV1: independent,
      federationInputCopyV1: !result && !independent,
      federationInputVerifyV1: !result && mode !== "no-verify",
      federationResultCopyV1: result && !independent,
      federationResultVerifyV1: result,
    });
    async function* messages() {
      yield frame;
      await done.promise;
    }
    const connect = handlers.connect;
    if (!connect) throw new Error("Missing handler");
    await runWithMtlsContext(
      {
        agentId: mode === "unverified" ? null : "grpc-test-agent-1",
        fingerprintSha256: mode === "unverified" ? null : "verified",
      },
      async () => {
        for await (const raw of connect(messages())) {
          const message = raw as ServerMessage;
          if (message.payload.case === "registerResponse") {
            expect(message.payload.value.federationMediaUploadV1Supported).toBe(
              mode === "input" || mode === "result" || independent,
            );
            if (targetOnly) {
              expect(message.payload.value.federationInputCopyV1Supported).toBe(false);
              expect(message.payload.value.federationResultCopyV1Supported).toBe(false);
              expect(
                result
                  ? message.payload.value.federationResultVerifyV1Supported
                  : message.payload.value.federationInputVerifyV1Supported,
              ).toBe(true);
            }
            done.resolve();
          }
        }
      },
    );
  });

  for (const result of [false, true]) {
    test(`target-only RPC ${result ? "result" : "input"} permits upload and verification but rejects source reads`, async () => {
      const { router, handlers } = createMockRouter();
      const replies = [
        Promise.withResolvers<void>(),
        Promise.withResolvers<void>(),
        Promise.withResolvers<void>(),
      ];
      const reported = Promise.withResolvers<void>();
      const grants: string[] = [];
      const response = (request: { requestId: string; verificationJson: string }) => {
        const grantJson = request.verificationJson ? "verify" : "upload";
        grants.push(grantJson);
        return { requestId: request.requestId, grantJson };
      };
      registerAgentHandler(router, {
        agentManager,
        jobService,
        logger: testLogger,
        dispatcher: new AgentDispatcher(),
        ...(result
          ? {
              federationResults: {
                canCopy: false,
                grant: async (_id, request) =>
                  create(FederationResultGrantResponseSchema, response(request)),
                report: async () => {
                  reported.resolve();
                },
              },
            }
          : {
              federationInputs: {
                canCopy: false,
                grant: async (_id, request) =>
                  create(FederationInputGrantResponseSchema, response(request)),
                report: async () => {
                  reported.resolve();
                },
              },
            }),
      });
      await agentManager.register({
        agentId: "grpc-test-agent-1",
        siteName: "test",
        schedulerType: "slurm",
        schedulerVersion: "test",
      });
      const frame = registerFrame();
      if (frame.payload.case !== "register") throw new Error("Expected registration");
      Object.assign(frame.payload.value, {
        federationTargetTransferV1: true,
        federationInputVerifyV1: !result,
        federationResultVerifyV1: result,
        federationInputCopyV1: false,
        federationResultCopyV1: false,
      });
      async function* messages() {
        yield frame;
        for (let i = 0; i < 3; i++) {
          const request = {
            requestId: crypto.randomUUID(),
            bindingJson: i === 1 ? "" : "{}",
            verificationJson: i === 1 ? "{}" : "",
            upload: i === 0,
            ...(i === 0 ? { partNumber: 1 } : {}),
          };
          yield result
            ? create(AgentMessageSchema, {
                payload: {
                  case: "federationResultGrantRequest",
                  value: create(FederationResultGrantRequestSchema, request),
                },
              })
            : create(AgentMessageSchema, {
                payload: {
                  case: "federationInputGrantRequest",
                  value: create(FederationInputGrantRequestSchema, request),
                },
              });
          await replies[i]?.promise;
        }
        const report = { generation: crypto.randomUUID(), verifiedJson: "{}" };
        yield result
          ? create(AgentMessageSchema, {
              payload: {
                case: "federationResultCopyReport",
                value: create(FederationResultCopyReportSchema, report),
              },
            })
          : create(AgentMessageSchema, {
              payload: {
                case: "federationInputCopyReport",
                value: create(FederationInputCopyReportSchema, report),
              },
            });
        await reported.promise;
      }
      const connect = handlers.connect;
      if (!connect) throw new Error("Missing handler");
      const responses: string[] = [];
      await runWithMtlsContext(
        { agentId: "grpc-test-agent-1", fingerprintSha256: "verified" },
        async () => {
          for await (const raw of connect(messages())) {
            const message = raw as ServerMessage;
            if (message.payload.case === "registerResponse") {
              expect(message.payload.value.accepted).toBe(true);
              expect(
                result
                  ? message.payload.value.federationResultCopyV1Supported
                  : message.payload.value.federationInputCopyV1Supported,
              ).toBe(false);
              expect(
                result
                  ? message.payload.value.federationResultVerifyV1Supported
                  : message.payload.value.federationInputVerifyV1Supported,
              ).toBe(true);
            }
            if (
              message.payload.case === "federationResultGrantResponse" ||
              message.payload.case === "federationInputGrantResponse"
            ) {
              responses.push(message.payload.value.grantJson);
              replies[responses.length - 1]?.resolve();
            }
          }
        },
      );
      expect(grants).toEqual(["upload", "verify"]);
      expect(responses).toEqual(["upload", "verify", ""]);
    });
  }

  for (const installation of [false, true]) {
    test.each([
      "grant",
      "denied",
      "retry",
      "authz-unavailable",
      "data-waiting",
      "asset-unavailable",
      "legacy",
      "startup-only",
      ...(installation
        ? ["runtime-install" as const, "worker-only" as const]
        : ["runtime-grant" as const, "runtime-retry" as const]),
      "unverified",
    ] as const)(
      `federation ${installation ? "installation" : "execution"} grant RPC: %s`,
      async (outcome) => {
        const { router, handlers } = createMockRouter();
        const received = Promise.withResolvers<void>();
        const heartbeatDelivered = Promise.withResolvers<void>();
        const calledBy: string[] = [];
        const renew = async (
          agentId: string,
          request: FederationExecutionRequest,
          send: (response: FederationExecutionResponse) => void,
        ) => {
          calledBy.push(agentId);
          if (outcome === "retry" || outcome === "runtime-retry")
            throw new Error("private infrastructure detail");
          if (outcome === "authz-unavailable")
            throw new AuthorizationUnavailableError(
              "Authorization unavailable: private infrastructure detail",
            );
          if (outcome === "data-waiting") throw new FederationError("DATA_WAITING");
          if (outcome === "asset-unavailable") throw new FederationError("ASSET_UNAVAILABLE");
          if (outcome === "denied") return false;
          await heartbeatDelivered.promise;
          send(
            create(FederationExecutionResponseSchema, {
              requestId: request.requestId,
              jobId: request.jobId,
              dispatchEpoch: request.dispatchEpoch,
              operationId: request.operationId,
              runtimeRenewal: request.runtimeRenewal,
              decision: FederationExecutionDecision.GRANTED,
              expiresAtUnixMs: BigInt(Date.now() + 1000),
            }),
          );
          return true;
        };
        registerAgentHandler(router, {
          agentManager,
          jobService,
          logger: testLogger,
          dispatcher: new AgentDispatcher(),
          softwareOperations: installation
            ? { applyAgentResult: async () => {}, renewFederationInstallation: renew }
            : undefined,
          jobDispatches: {
            acknowledge: async () => {},
            redeliver: async () => {},
            renewExecution: installation ? undefined : renew,
          },
        });
        await agentManager.register({
          agentId: "grpc-test-agent-1",
          siteName: "test",
          schedulerType: "slurm",
          schedulerVersion: "test",
        });
        const register = registerFrame();
        if (register.payload.case !== "register") throw new Error("Missing register");
        register.payload.value.federationExecutionV1 = outcome !== "legacy";
        register.payload.value.federationComputeLeaseV1 =
          outcome !== "legacy" && outcome !== "startup-only";
        register.payload.value.federationInstallationV1 = outcome !== "legacy";
        register.payload.value.federationInstallationLeaseV1 =
          outcome !== "legacy" && outcome !== "startup-only";
        register.payload.value.federationInstallationMaterialLeaseV1 = outcome !== "worker-only";
        const request = create(FederationExecutionRequestSchema, {
          requestId: crypto.randomUUID(),
          jobId: testJobId,
          dispatchEpoch: installation ? 0n : 1n,
          operationId: installation ? crypto.randomUUID() : "",
          runtimeRenewal: ["runtime-grant", "runtime-retry", "runtime-install"].includes(outcome),
        });
        async function* messages() {
          yield register;
          yield create(AgentMessageSchema, {
            payload: { case: "federationExecutionRequest", value: request },
          });
          if (outcome === "grant" || outcome === "runtime-grant")
            yield create(AgentMessageSchema, {
              payload: {
                case: "heartbeat",
                value: create(HeartbeatSchema, { agentId: "grpc-test-agent-1", sequence: 1n }),
              },
            });
          await received.promise;
        }
        const connect = handlers.connect;
        if (!connect) throw new Error("Missing connect");
        const responses = await runWithMtlsContext(
          {
            agentId: outcome === "unverified" ? null : "grpc-test-agent-1",
            fingerprintSha256: outcome === "unverified" ? null : "test-verified",
          },
          async () => {
            const output: ServerMessage[] = [];
            for await (const message of connect(messages())) {
              const reply = message as ServerMessage;
              output.push(reply);
              if (reply.payload.case === "heartbeatAck") heartbeatDelivered.resolve();
              if (reply.payload.case === "federationExecutionResponse") received.resolve();
            }
            return output;
          },
        );
        const reply = responses.find(
          (message) => message.payload.case === "federationExecutionResponse",
        );
        if (reply?.payload.case !== "federationExecutionResponse")
          throw new Error("Missing grant response");
        expect(reply.payload.value).toMatchObject({
          requestId: request.requestId,
          jobId: testJobId,
          dispatchEpoch: request.dispatchEpoch,
          operationId: request.operationId,
          runtimeRenewal: request.runtimeRenewal,
          decision:
            outcome === "grant" || outcome === "runtime-grant"
              ? FederationExecutionDecision.GRANTED
              : [
                    "retry",
                    "runtime-retry",
                    "authz-unavailable",
                    "data-waiting",
                    "asset-unavailable",
                  ].includes(outcome)
                ? FederationExecutionDecision.RETRY
                : FederationExecutionDecision.DENIED,
        });
        expect(calledBy).toEqual(
          ["legacy", "startup-only", "unverified", "runtime-install", "worker-only"].includes(
            outcome,
          )
            ? []
            : ["grpc-test-agent-1"],
        );
        expect(
          JSON.stringify(reply, (_key, value: unknown) =>
            typeof value === "bigint" ? value.toString() : value,
          ),
        ).not.toContain("private infrastructure detail");
      },
    );
  }

  test("registers an agent and yields acceptance", async () => {
    const { router, handlers } = createMockRouter();
    registerAgentHandler(router, {
      agentManager,
      jobService,
      logger: testLogger,
      dispatcher: new AgentDispatcher(),
    });

    const registerMsg = create(AgentMessageSchema, {
      payload: {
        case: "register",
        value: create(RegisterRequestSchema, {
          agentId: "grpc-test-agent-1",
          siteName: "grpc-test-site",
          schedulerType: SchedulerType.SLURM,
          schedulerVersion: "23.02.7",
          managedDatasetRootIds: ["00000000-0000-4000-8000-000000000001"],
        }),
      },
    });

    if (!handlers.connect) throw new Error("connect handler not registered");
    const responses = await collect(handlers.connect(iter(registerMsg)));
    expect(responses.length).toBe(1);

    const reply = responses[0] as { payload: { case: string; value: { accepted: boolean } } };
    expect(reply.payload.case).toBe("registerResponse");
    expect(reply.payload.value.accepted).toBe(true);

    // Verify the agent was actually persisted
    const stored = await agentManager.getById("grpc-test-agent-1");
    expect(stored?.topology.managedDatasetRootIds).toEqual([
      "00000000-0000-4000-8000-000000000001",
    ]);
    expect(stored?.siteName).toBe("grpc-test-site");
    expect(stored?.schedulerType).toBe("slurm");
  });

  test("negotiates and persists a v1 compute-health heartbeat", async () => {
    const { router, handlers } = createMockRouter();
    registerAgentHandler(router, {
      agentManager,
      jobService,
      logger: testLogger,
      dispatcher: new AgentDispatcher(),
    });
    const observedAt = BigInt(Date.now());
    const register = create(AgentMessageSchema, {
      payload: {
        case: "register",
        value: create(RegisterRequestSchema, {
          agentId: "grpc-test-agent-1",
          siteName: "grpc-test-site",
          schedulerType: SchedulerType.SLURM,
          schedulerVersion: "23.02.7",
          computeHealthV1: true,
        }),
      },
    });
    const heartbeat = create(AgentMessageSchema, {
      payload: {
        case: "heartbeat",
        value: create(HeartbeatSchema, {
          agentId: "grpc-test-agent-1",
          cpuUsagePercent: 42.5,
          memoryUsedMb: 8_192n,
          memoryTotalMb: 32_768n,
          computeHealth: create(ComputeHealthSchema, {
            state: ComputeHealthState.READY,
            observedAtUnixMs: observedAt,
            nodeCount: 2,
            operationalNodeCount: 2,
          }),
        }),
      },
    });

    if (!handlers.connect) throw new Error("connect handler not registered");
    const responses = await collect(handlers.connect(iter(register, heartbeat)));
    const response = responses[0] as {
      payload: { case: string; value: { accepted: boolean; computeHealthV1Supported: boolean } };
    };
    expect(response.payload.case).toBe("registerResponse");
    expect(response.payload.value.accepted).toBe(true);
    expect(response.payload.value.computeHealthV1Supported).toBe(true);

    const stored = await agentManager.getById("grpc-test-agent-1");
    expect(stored?.computeHealthCapable).toBe(true);
    expect(stored?.computeHealthStatus).toBe("ready");
    expect(stored?.computeHealthObservedAt?.getTime()).toBe(Number(observedAt));
    expect(stored?.computeHealthNodeCount).toBe(2);
    expect(stored?.computeHealthOperationalNodeCount).toBe(2);
  });

  test("negotiates queue inventory and reconciles an additive heartbeat field", async () => {
    const capabilityCalls: Array<{ agentId: string; enabled: boolean }> = [];
    const reconciliationCalls: Array<{ agentId: string; inventory: unknown }> = [];
    const inventory = {
      declareCapability: async (agentId: string, enabled: boolean) => {
        capabilityCalls.push({ agentId, enabled });
      },
      reconcile: async (agentId: string, queueInventory: unknown) => {
        reconciliationCalls.push({ agentId, inventory: queueInventory });
        return { status: "available", reason: null, observedAt: new Date() };
      },
    } as unknown as QueueInventoryService;
    const { router, handlers } = createMockRouter();
    registerAgentHandler(router, {
      agentManager,
      jobService,
      logger: testLogger,
      dispatcher: new AgentDispatcher(),
      queueInventory: inventory,
    });
    const observedAt = BigInt(Date.now());
    const register = create(AgentMessageSchema, {
      payload: {
        case: "register",
        value: create(RegisterRequestSchema, {
          agentId: "grpc-test-agent-1",
          siteName: "grpc-test-site",
          schedulerType: SchedulerType.SLURM,
          schedulerVersion: "23.02.7",
          queueInventoryV1: true,
        }),
      },
    });
    const heartbeat = create(AgentMessageSchema, {
      payload: {
        case: "heartbeat",
        value: create(HeartbeatSchema, {
          agentId: "grpc-test-agent-1",
          cpuUsagePercent: 42.5,
          memoryUsedMb: 8_192n,
          memoryTotalMb: 32_768n,
          sequence: 5n,
          queueInventory: create(QueueInventorySchema, {
            status: QueueInventoryStatus.AVAILABLE,
            defaultQueueName: "batch",
            observedAtUnixMs: observedAt,
            queues: [
              create(SchedulerQueueFactSchema, {
                queueName: "batch",
                queueType: SchedulerQueueType.PARTITION,
                isDefault: true,
                state: SchedulerQueueState.UP,
                acceptsSubmissions: true,
                observedAtUnixMs: observedAt,
              }),
            ],
          }),
        }),
      },
    });

    if (!handlers.connect) throw new Error("connect handler not registered");
    const responses = await collect(handlers.connect(iter(register, heartbeat)));
    const response = responses[0] as {
      payload: { case: string; value: { queueInventoryV1Supported: boolean } };
    };
    expect(response.payload.case).toBe("registerResponse");
    expect(response.payload.value.queueInventoryV1Supported).toBe(true);
    expect(capabilityCalls).toEqual([{ agentId: "grpc-test-agent-1", enabled: true }]);
    expect(reconciliationCalls).toHaveLength(1);
    expect(
      responses.some(
        (item) => (item as { payload?: { case?: string } }).payload?.case === "heartbeatAck",
      ),
    ).toBe(true);
  });

  test("withholds heartbeat acknowledgement when queue inventory persistence fails", async () => {
    const inventory = {
      declareCapability: async () => {},
      reconcile: async () => {
        throw new Error("inventory store unavailable");
      },
    } as unknown as QueueInventoryService;
    const { router, handlers } = createMockRouter();
    registerAgentHandler(router, {
      agentManager,
      jobService,
      logger: testLogger,
      dispatcher: new AgentDispatcher(),
      queueInventory: inventory,
    });
    const observedAt = BigInt(Date.now());
    const register = create(AgentMessageSchema, {
      payload: {
        case: "register",
        value: create(RegisterRequestSchema, {
          agentId: "grpc-test-agent-1",
          siteName: "grpc-test-site",
          schedulerType: SchedulerType.SLURM,
          schedulerVersion: "23.02.7",
          queueInventoryV1: true,
        }),
      },
    });
    const heartbeat = create(AgentMessageSchema, {
      payload: {
        case: "heartbeat",
        value: create(HeartbeatSchema, {
          agentId: "grpc-test-agent-1",
          cpuUsagePercent: 42.5,
          memoryUsedMb: 8_192n,
          memoryTotalMb: 32_768n,
          sequence: 7n,
          queueInventory: create(QueueInventorySchema, {
            status: QueueInventoryStatus.UNAVAILABLE,
            reason: "command_failed",
            observedAtUnixMs: observedAt,
          }),
        }),
      },
    });

    if (!handlers.connect) throw new Error("connect handler not registered");
    const responses = await collect(handlers.connect(iter(register, heartbeat)));

    expect(
      responses.some(
        (response) =>
          (response as { payload?: { case?: string } }).payload?.case === "heartbeatAck",
      ),
    ).toBe(false);
  });

  test("processes heartbeat without yielding a response", async () => {
    // Ensure agent exists first (re-register idempotently)
    await agentManager.register({
      agentId: "grpc-test-agent-1",
      siteName: "grpc-test-site",
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });

    const { router, handlers } = createMockRouter();
    registerAgentHandler(router, {
      agentManager,
      jobService,
      logger: testLogger,
      dispatcher: new AgentDispatcher(),
    });

    const heartbeatMsg = create(AgentMessageSchema, {
      payload: {
        case: "heartbeat",
        value: create(HeartbeatSchema, {
          agentId: "grpc-test-agent-1",
          cpuUsagePercent: 42.5,
          memoryUsedMb: 8192n,
          memoryTotalMb: 32768n,
          runningJobs: 2,
          queuedJobs: 5,
        }),
      },
    });

    if (!handlers.connect) throw new Error("connect handler not registered");
    const responses = await collect(handlers.connect(iter(registerFrame(), heartbeatMsg)));
    // The only response is the register ack; the heartbeat itself yields none.
    expect(responses.length).toBe(1);

    // Verify metrics were applied
    const updated = await agentManager.getById("grpc-test-agent-1");
    expect(updated?.cpuUsagePercent).toBe(43); // Math.round(42.5)
    expect(updated?.memoryUsedMb).toBe(8192);
  });

  test("processes job status update and persists new status", async () => {
    // The job must be owned by the registering agent for the audit's
    // ownership-guarded updateStatus to match (commit a7ed48e).
    await agentManager.register({
      agentId: "grpc-test-agent-1",
      siteName: "grpc-test-site",
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });
    await jobService.assignToAgent(testJobId, "grpc-test-agent-1");

    const { router, handlers } = createMockRouter();
    registerAgentHandler(router, {
      agentManager,
      jobService,
      logger: testLogger,
      dispatcher: new AgentDispatcher(),
    });

    const statusMsg = create(AgentMessageSchema, {
      payload: {
        case: "jobStatus",
        value: create(JobStatusUpdateSchema, {
          jobId: testJobId,
          status: ProtoJobStatus.RUNNING,
          schedulerJobId: "slurm-99999",
          message: "started",
          node: "compute-02",
          reason: "Priority",
          workingDir: `/managed/jobs/${testJobId}`,
        }),
      },
    });

    if (!handlers.connect) throw new Error("connect handler not registered");
    const responses = await collect(handlers.connect(iter(registerFrame(), statusMsg)));
    // The only response is the register ack; the status update yields none.
    expect(responses.length).toBe(1);

    const updated = await jobService.getById(testJobId);
    expect(updated?.status).toBe("running");
    expect(updated?.schedulerJobId).toBe("slurm-99999");
    expect(updated?.node).toBe("compute-02");
    expect(updated?.reason).toBe("Priority");
    expect(updated?.workingDir).toBe(`/managed/jobs/${testJobId}`);
  });

  test("records a scheduler submission failure once for a replayed event id", async () => {
    await agentManager.register({
      agentId: "grpc-test-agent-1",
      siteName: "grpc-test-site",
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });
    const job = await jobService.submit(
      {
        name: "test-grpc-submit-failure",
        command: "echo hi",
        resources: { cpus: 1, memoryMb: 1024 },
      },
      testUserId,
    );
    await jobService.assignToAgent(job.id, "grpc-test-agent-1");
    const queueObservability = createQueueObservability(db);
    const before = (await queueObservability.snapshot()).failures.schedulerSubmitFailures
      .SCHEDULER_SUBMIT_FAILED;
    const { router, handlers } = createMockRouter();
    registerAgentHandler(router, {
      agentManager,
      jobService,
      logger: testLogger,
      dispatcher: new AgentDispatcher(),
      queueObservability,
    });
    const statusMsg = create(AgentMessageSchema, {
      payload: {
        case: "jobStatus",
        value: create(JobStatusUpdateSchema, {
          jobId: job.id,
          status: ProtoJobStatus.FAILED,
          message: "scheduler submit failed",
          failureCode: "SCHEDULER_SUBMIT_FAILED",
          eventId: "grpc-submit-failure-1",
        }),
      },
    });

    if (!handlers.connect) throw new Error("connect handler not registered");
    await collect(handlers.connect(iter(registerFrame(), statusMsg, statusMsg)));

    const after = (await queueObservability.snapshot()).failures.schedulerSubmitFailures
      .SCHEDULER_SUBMIT_FAILED;
    expect(after - before).toBe(1);
    await db.delete(jobs).where(eq(jobs.id, job.id));
  });

  test("withholds the job status ACK until a scheduler failure counter claim succeeds", async () => {
    await agentManager.register({
      agentId: "grpc-test-agent-1",
      siteName: "grpc-test-site",
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });
    const job = await jobService.submit(
      {
        name: "test-grpc-submit-failure-retry",
        command: "echo hi",
        resources: { cpus: 1, memoryMb: 1024 },
      },
      testUserId,
    );
    await jobService.assignToAgent(job.id, "grpc-test-agent-1");
    const queueObservability = createQueueObservability(db);
    const before = (await queueObservability.snapshot()).failures.schedulerSubmitFailures
      .SCHEDULER_SUBMIT_FAILED;
    let recordAttempts = 0;
    const { router, handlers } = createMockRouter();
    registerAgentHandler(router, {
      agentManager,
      jobService,
      logger: testLogger,
      dispatcher: new AgentDispatcher(),
      queueObservability: {
        recordEvent: async (event) => {
          recordAttempts += 1;
          if (recordAttempts === 1) throw new Error("counter store unavailable");
          return queueObservability.recordEvent(event);
        },
      },
    });
    const statusMsg = create(AgentMessageSchema, {
      payload: {
        case: "jobStatus",
        value: create(JobStatusUpdateSchema, {
          jobId: job.id,
          status: ProtoJobStatus.FAILED,
          message: "scheduler submit failed",
          failureCode: "SCHEDULER_SUBMIT_FAILED",
          eventId: "grpc-submit-failure-retry-1",
        }),
      },
    });

    if (!handlers.connect) throw new Error("connect handler not registered");
    const responses = await collect(handlers.connect(iter(registerFrame(), statusMsg, statusMsg)));

    const after = (await queueObservability.snapshot()).failures.schedulerSubmitFailures
      .SCHEDULER_SUBMIT_FAILED;
    const acknowledgements = responses.filter(
      (response) =>
        (response as { payload?: { case?: string; value?: { eventId?: string } } }).payload
          ?.case === "jobStatusAck" &&
        (response as { payload: { value: { eventId?: string } } }).payload.value.eventId ===
          "grpc-submit-failure-retry-1",
    );
    expect(recordAttempts).toBe(2);
    expect(after - before).toBe(1);
    expect(acknowledgements).toHaveLength(1);
    await db.delete(jobs).where(eq(jobs.id, job.id));
  });

  test("acknowledges and records a replayed shadow queue rejection once", async () => {
    await agentManager.register({
      agentId: "grpc-test-agent-1",
      siteName: "grpc-test-site",
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });
    const queueObservability = createQueueObservability(db);
    const before = (await queueObservability.snapshot()).failures.shadowRejections
      .QUEUE_NOT_ACCEPTING;
    const { router, handlers } = createMockRouter();
    registerAgentHandler(router, {
      agentManager,
      jobService,
      logger: testLogger,
      dispatcher: new AgentDispatcher(),
      queueObservability,
    });
    const shadowRejection = create(AgentMessageSchema, {
      payload: {
        case: "queueValidationShadowRejection",
        value: create(QueueValidationShadowRejectionSchema, {
          failureCode: "QUEUE_NOT_ACCEPTING",
          eventId: "grpc-shadow-rejection-1",
        }),
      },
    });

    if (!handlers.connect) throw new Error("connect handler not registered");
    const responses = await collect(
      handlers.connect(iter(registerFrame(), shadowRejection, shadowRejection)),
    );

    const after = (await queueObservability.snapshot()).failures.shadowRejections
      .QUEUE_NOT_ACCEPTING;
    expect(after - before).toBe(1);
    const acknowledgements = responses.filter(
      (response) =>
        (response as { payload?: { case?: string } }).payload?.case ===
        "queueValidationShadowRejectionAck",
    ) as Array<{ payload: { value: { eventId: string } } }>;
    expect(acknowledgements).toHaveLength(2);
    expect(
      acknowledgements.every(
        (response) => response.payload.value.eventId === "grpc-shadow-rejection-1",
      ),
    ).toBe(true);
  });

  test("withholds a shadow rejection ACK when its durable counter claim fails", async () => {
    await agentManager.register({
      agentId: "grpc-test-agent-1",
      siteName: "grpc-test-site",
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });
    const { router, handlers } = createMockRouter();
    registerAgentHandler(router, {
      agentManager,
      jobService,
      logger: testLogger,
      dispatcher: new AgentDispatcher(),
      queueObservability: {
        recordEvent: async () => {
          throw new Error("counter store unavailable");
        },
      },
    });
    const shadowRejection = create(AgentMessageSchema, {
      payload: {
        case: "queueValidationShadowRejection",
        value: create(QueueValidationShadowRejectionSchema, {
          failureCode: "QUEUE_CHANGED",
          eventId: "grpc-shadow-rejection-failed-claim",
        }),
      },
    });

    if (!handlers.connect) throw new Error("connect handler not registered");
    const responses = await collect(handlers.connect(iter(registerFrame(), shadowRejection)));

    expect(
      responses.some(
        (response) =>
          (response as { payload?: { case?: string } }).payload?.case ===
          "queueValidationShadowRejectionAck",
      ),
    ).toBe(false);
  });

  test("legacy nonempty heartbeat replaces the registry before the stream completes", async () => {
    // Make sure the agent exists
    await agentManager.register({
      agentId: "grpc-test-agent-1",
      siteName: "grpc-test-site",
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });

    const installedRegistry = new InstalledRegistry(db);
    const { router, handlers } = createMockRouter();
    registerAgentHandler(router, {
      agentManager,
      jobService,
      logger: testLogger,
      dispatcher: new AgentDispatcher(),
      installedRegistry,
    });

    const hb = create(AgentMessageSchema, {
      payload: {
        case: "heartbeat",
        value: create(HeartbeatSchema, {
          agentId: "grpc-test-agent-1",
          cpuUsagePercent: 10,
          memoryUsedMb: 1n,
          memoryTotalMb: 1n,
          runningJobs: 0,
          queuedJobs: 0,
          installedSoftware: [
            create(InstalledSpecSchema, {
              name: "gromacs",
              version: "2024.1",
              hash: "hash-grpc-1",
              spec: "gromacs@2024.1",
            }),
          ],
        }),
      },
    });

    if (!handlers.connect) throw new Error("connect handler not registered");
    await collect(handlers.connect(iter(registerFrame(), hb)));

    const out = await installedRegistry.listForAgent("grpc-test-agent-1");
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      name: "gromacs",
      version: "2024.1",
      hash: "hash-grpc-1",
      spec: "gromacs@2024.1",
    });
  });

  test("empty heartbeat leaves the previously known installed registry unchanged", async () => {
    await agentManager.register({
      agentId: "grpc-test-agent-1",
      siteName: "grpc-test-site",
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });
    const installedRegistry = new InstalledRegistry(db);
    await installedRegistry.replaceForAgent("grpc-test-agent-1", [
      { name: "hello", version: "2.12.1", hash: "keep-on-empty-hb", spec: "hello@2.12.1" },
    ]);
    const before = await installedRegistry.listForAgent("grpc-test-agent-1");
    const replacements: Array<Parameters<InstalledRegistry["replaceForAgent"]>> = [];
    const replace = installedRegistry.replaceForAgent.bind(installedRegistry);
    installedRegistry.replaceForAgent = async (...args) => {
      replacements.push(args);
      await replace(...args);
    };
    const { router, handlers } = createMockRouter();
    registerAgentHandler(router, {
      agentManager,
      jobService,
      logger: testLogger,
      dispatcher: new AgentDispatcher(),
      installedRegistry,
    });
    const heartbeat = create(AgentMessageSchema, {
      payload: {
        case: "heartbeat",
        value: create(HeartbeatSchema, {
          agentId: "grpc-test-agent-1",
          installedSoftware: [],
        }),
      },
    });

    if (!handlers.connect) throw new Error("connect handler not registered");
    await collect(handlers.connect(iter(registerFrame(), heartbeat)));

    expect(replacements).toEqual([]);
    expect(await installedRegistry.listForAgent("grpc-test-agent-1")).toEqual(before);
  });

  test("explicit empty installed report clears only the registered stream identity", async () => {
    const otherAgentId = `grpc-test-agent-inventory-${crypto.randomUUID()}`;
    const installedRegistry = new InstalledRegistry(db);
    for (const agentId of ["grpc-test-agent-1", otherAgentId]) {
      await agentManager.register({
        agentId,
        siteName: "grpc-test-site",
        schedulerType: "slurm",
        schedulerVersion: "23.02.7",
      });
    }
    try {
      for (const agentId of ["grpc-test-agent-1", otherAgentId]) {
        await installedRegistry.replaceForAgent(agentId, [
          { name: "hello", version: "2.12.1", hash: "before-empty-report", spec: "hello@2.12.1" },
        ]);
      }
      const otherBefore = await installedRegistry.listForAgent(otherAgentId);
      const replacements: Array<Parameters<InstalledRegistry["replaceForAgent"]>> = [];
      const replace = installedRegistry.replaceForAgent.bind(installedRegistry);
      installedRegistry.replaceForAgent = async (...args) => {
        replacements.push(args);
        await replace(...args);
      };
      const { router, handlers } = createMockRouter();
      registerAgentHandler(router, {
        agentManager,
        jobService,
        logger: testLogger,
        dispatcher: new AgentDispatcher(),
        installedRegistry,
      });
      const report = create(AgentMessageSchema, {
        payload: {
          case: "installedSoftwareReport",
          value: create(InstalledSoftwareReportSchema, {
            agentId: otherAgentId,
            installed: [],
          }),
        },
      });

      if (!handlers.connect) throw new Error("connect handler not registered");
      await collect(handlers.connect(iter(registerFrame(), report)));

      expect(replacements).toEqual([["grpc-test-agent-1", []]]);
      expect(await installedRegistry.listForAgent("grpc-test-agent-1")).toEqual([]);
      expect(await installedRegistry.listForAgent(otherAgentId)).toEqual(otherBefore);
    } finally {
      await db
        .delete(agentInstalledSoftware)
        .where(eq(agentInstalledSoftware.agentId, otherAgentId));
      await db.delete(agents).where(eq(agents.agentId, otherAgentId));
    }
  });

  test("installed report before stream registration cannot clear an existing agent", async () => {
    await agentManager.register({
      agentId: "grpc-test-agent-1",
      siteName: "grpc-test-site",
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });
    const installedRegistry = new InstalledRegistry(db);
    await installedRegistry.replaceForAgent("grpc-test-agent-1", [
      { name: "hello", version: "2.12.1", hash: "keep-before-register", spec: "hello@2.12.1" },
    ]);
    const before = await installedRegistry.listForAgent("grpc-test-agent-1");
    const replacements: Array<Parameters<InstalledRegistry["replaceForAgent"]>> = [];
    const replace = installedRegistry.replaceForAgent.bind(installedRegistry);
    installedRegistry.replaceForAgent = async (...args) => {
      replacements.push(args);
      await replace(...args);
    };
    const { router, handlers } = createMockRouter();
    registerAgentHandler(router, {
      agentManager,
      jobService,
      logger: testLogger,
      dispatcher: new AgentDispatcher(),
      installedRegistry,
    });
    const report = create(AgentMessageSchema, {
      payload: {
        case: "installedSoftwareReport",
        value: create(InstalledSoftwareReportSchema, {
          agentId: "grpc-test-agent-1",
          installed: [],
        }),
      },
    });

    if (!handlers.connect) throw new Error("connect handler not registered");
    await collect(handlers.connect(iter(report, registerFrame())));

    expect(replacements).toEqual([]);
    expect(await installedRegistry.listForAgent("grpc-test-agent-1")).toEqual(before);
  });

  test("delayed nonempty replacement finishes before a later empty report on the same stream", async () => {
    const installedRegistry = new InstalledRegistry(db);
    const replace = installedRegistry.replaceForAgent.bind(installedRegistry);
    const barriers: { started?: () => void; release?: () => void } = {};
    const started = new Promise<void>((resolve) => {
      barriers.started = resolve;
    });
    const released = new Promise<void>((resolve) => {
      barriers.release = resolve;
    });
    const events: string[] = [];
    const writes: Promise<void>[] = [];
    installedRegistry.replaceForAgent = (agentId, specs) => {
      const write = (async () => {
        const label = specs.length > 0 ? "nonempty" : "empty";
        events.push(`${label}-started`);
        if (specs.length > 0) {
          barriers.started?.();
          await released;
        }
        await replace(agentId, specs);
        events.push(`${label}-finished`);
      })();
      writes.push(write);
      return write;
    };
    const { router, handlers } = createMockRouter();
    registerAgentHandler(router, {
      agentManager,
      jobService,
      logger: testLogger,
      dispatcher: new AgentDispatcher(),
      installedRegistry,
    });
    const heartbeat = create(AgentMessageSchema, {
      payload: {
        case: "heartbeat",
        value: create(HeartbeatSchema, {
          agentId: "grpc-test-agent-1",
          installedSoftware: [
            create(InstalledSpecSchema, {
              name: "hello",
              version: "2.12.1",
              hash: "delayed-nonempty",
              spec: "hello@2.12.1",
            }),
          ],
        }),
      },
    });
    const report = create(AgentMessageSchema, {
      payload: {
        case: "installedSoftwareReport",
        value: create(InstalledSoftwareReportSchema, {
          agentId: "grpc-test-agent-1",
          installed: [],
        }),
      },
    });
    let reportRequested = false;
    async function* requests() {
      yield registerFrame();
      yield heartbeat;
      reportRequested = true;
      yield report;
    }
    if (!handlers.connect) throw new Error("connect handler not registered");
    const running = collect(handlers.connect(requests()));
    try {
      await Promise.race([
        started,
        running.then(() => {
          throw new Error("Stream ended before the nonempty replacement started");
        }),
      ]);
      // Let an unawaited reader advance; only the explicit barrier releases the write.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(reportRequested).toBe(false);
      expect(events).toEqual(["nonempty-started"]);
    } finally {
      barriers.release?.();
      try {
        await running;
      } finally {
        await Promise.all(writes);
      }
    }

    expect(reportRequested).toBe(true);
    expect(events).toEqual([
      "nonempty-started",
      "nonempty-finished",
      "empty-started",
      "empty-finished",
    ]);
    expect(await installedRegistry.listForAgent("grpc-test-agent-1")).toEqual([]);
  });

  test("heartbeat with gpus + disk + queue records metrics samples", async () => {
    await agentManager.register({
      agentId: "grpc-test-agent-1",
      siteName: "grpc-test-site",
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });

    const recorder = new PgAgentMetricsRecorder(db);
    const { router, handlers } = createMockRouter();
    registerAgentHandler(router, {
      agentManager,
      jobService,
      logger: testLogger,
      dispatcher: new AgentDispatcher(),
      metricsRecorder: recorder,
    });

    const hb = create(AgentMessageSchema, {
      payload: {
        case: "heartbeat",
        value: create(HeartbeatSchema, {
          agentId: "grpc-test-agent-1",
          cpuUsagePercent: 10,
          memoryUsedMb: 1n,
          memoryTotalMb: 1n,
          runningJobs: 0,
          queuedJobs: 0,
          diskUsedPercent: 55,
          schedulerQueuedJobs: 7,
          gpus: [
            create(GpuMetricSchema, {
              index: 0,
              model: "A100",
              memUsedMb: 1024n,
              memTotalMb: 40960n,
              utilPercent: 35,
            }),
          ],
        }),
      },
    });

    if (!handlers.connect) throw new Error("connect handler not registered");
    await collect(handlers.connect(iter(registerFrame(), hb)));

    // Allow the fire-and-forget insert to flush.
    let rows: Array<{ metric: string; value: number }> = [];
    for (let i = 0; i < 50; i++) {
      const data = await db
        .select()
        .from(agentMetrics)
        .where(eq(agentMetrics.agentId, "grpc-test-agent-1"));
      if (data.length >= 3) {
        rows = data.map((r) => ({ metric: r.metric, value: r.value }));
        break;
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    const metricsSeen = rows.map((r) => r.metric).sort();
    expect(metricsSeen).toEqual(["disk_used_percent", "gpu", "scheduler_queued_jobs"]);
  });
});
