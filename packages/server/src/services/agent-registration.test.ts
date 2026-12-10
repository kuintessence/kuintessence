import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateCsr } from "@kuintessence/agent/auth";
import {
  agentCerts,
  agentRegistrationIntents,
  agents,
  authzOutbox,
  computeCenters,
  computeClusterAgents,
  computeClusters,
  createPgDb,
  orgs,
  type PgDb,
  users,
} from "@kuintessence/db";
import { testDatabaseUrl } from "@kuintessence/db/testing";
import { eq, like } from "drizzle-orm";
import { ensureCa } from "../auth/ca";
import type { AuthzService, AuthzTuple } from "../authz/service";
import { AgentRegistrationService } from "./agent-registration";

const TEST_DB_URL = testDatabaseUrl();
const PROVIDER_ID = "00000000-0000-4000-8000-00000000b001";
const USER_ID = "00000000-0000-4000-8000-00000000b002";
const AGENT_ID = "agent-registration-test-agent";

function capturingAuthz(enqueued: AuthzTuple[]): AuthzService {
  return {
    mode: "enforce",
    enqueueMany: async (tuples: AuthzTuple[]) => {
      enqueued.push(...tuples);
    },
  } as unknown as AuthzService;
}

describe("AgentRegistrationService", () => {
  let db: PgDb;
  const centerId = crypto.randomUUID(),
    clusterId = crypto.randomUUID();
  let caDir: string;
  let service: AgentRegistrationService;
  let enqueued: AuthzTuple[];

  beforeAll(async () => {
    db = createPgDb(TEST_DB_URL);
    caDir = mkdtempSync(join(tmpdir(), "kq-agent-registration-ca-"));
    const ca = await ensureCa(caDir);
    enqueued = [];
    service = new AgentRegistrationService(db, ca, capturingAuthz(enqueued));
  });

  beforeEach(async () => {
    enqueued.length = 0;
    await db.delete(agentCerts).where(eq(agentCerts.agentId, AGENT_ID));
    await db
      .delete(agentRegistrationIntents)
      .where(like(agentRegistrationIntents.agentId, `${AGENT_ID}%`));
    await db.delete(agents).where(like(agents.agentId, `${AGENT_ID}%`));
    await db.delete(authzOutbox).where(eq(authzOutbox.resourceId, AGENT_ID));
    await db
      .insert(orgs)
      .values({ id: PROVIDER_ID, name: "agent-registration-provider" })
      .onConflictDoNothing();
    await db
      .insert(computeCenters)
      .values({
        id: centerId,
        orgId: PROVIDER_ID,
        metadata: {
          name: "test",
          country: "test",
          province: "",
          city: "",
          latitude: null,
          longitude: null,
          status: "unknown",
        },
      })
      .onConflictDoNothing();
    await db
      .insert(computeClusters)
      .values({
        id: clusterId,
        centerId,
        metadata: {
          name: "test",
          status: "unknown",
          computeTypes: [],
          cpuCores: null,
          storageBytes: null,
          storageTypes: [],
          applications: [],
        },
      })
      .onConflictDoNothing();
    await db
      .insert(users)
      .values({ id: USER_ID, email: "agent-registration@test.example", role: "platform_admin" })
      .onConflictDoNothing();
  });

  afterAll(async () => {
    await db.delete(agentCerts).where(eq(agentCerts.agentId, AGENT_ID));
    await db
      .delete(agentRegistrationIntents)
      .where(like(agentRegistrationIntents.agentId, `${AGENT_ID}%`));
    await db.delete(agents).where(like(agents.agentId, `${AGENT_ID}%`));
    await db.delete(users).where(eq(users.id, USER_ID));
    await db.delete(computeClusters).where(eq(computeClusters.id, clusterId));
    await db.delete(computeCenters).where(eq(computeCenters.id, centerId));
    await db.delete(orgs).where(eq(orgs.id, PROVIDER_ID));
    rmSync(caDir, { recursive: true, force: true });
  });

  test("metadata does not consume token and complete binds provider plus cert", async () => {
    const token = await service.createToken({
      resourceClusterId: clusterId,
      agentId: AGENT_ID,
      siteName: "registration-site",
      providerOrgId: PROVIDER_ID,
      expiresInSec: 3600,
      createdBy: USER_ID,
    });

    const firstMetadata = await service.metadata(token.token);
    const secondMetadata = await service.metadata(token.token);
    expect(firstMetadata.agentId).toBe(AGENT_ID);
    expect(secondMetadata.agentId).toBe(AGENT_ID);

    const csr = generateCsr({ agentId: AGENT_ID });
    const completed = await service.complete({
      token: token.token,
      csrPem: csr.csrPem,
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });
    expect(completed.certPem).toContain("BEGIN CERTIFICATE");
    expect(completed.caCertPem).toContain("BEGIN CERTIFICATE");

    const [agent] = await db.select().from(agents).where(eq(agents.agentId, AGENT_ID)).limit(1);
    expect(agent?.providerOrgId).toBe(PROVIDER_ID);
    expect(agent?.status).toBe("offline");
    expect(
      await db
        .select()
        .from(computeClusterAgents)
        .where(eq(computeClusterAgents.agentId, AGENT_ID)),
    ).toEqual([{ agentId: AGENT_ID, clusterId }]);

    const [cert] = await db
      .select()
      .from(agentCerts)
      .where(eq(agentCerts.agentId, AGENT_ID))
      .limit(1);
    expect(cert?.fingerprintSha256).toBe(completed.fingerprintSha256);

    const [intent] = await db
      .select()
      .from(agentRegistrationIntents)
      .where(eq(agentRegistrationIntents.id, token.id))
      .limit(1);
    expect(intent?.usedAt).toBeInstanceOf(Date);
    expect(intent?.tokenHash).not.toBe(token.token);
    expect(enqueued).toEqual([
      {
        operation: "create",
        resource: { type: "agent", id: AGENT_ID },
        relation: "platform",
        subject: { type: "platform", id: "root" },
      },
      {
        operation: "create",
        resource: { type: "agent", id: AGENT_ID },
        relation: "provider",
        subject: { type: "provider", id: PROVIDER_ID },
      },
    ]);
  });

  test("a legacy token requires an in-provider target and concurrent redemption creates one binding", async () => {
    const token = await service.createToken({
      resourceClusterId: clusterId,
      agentId: AGENT_ID,
      siteName: "legacy",
      providerOrgId: PROVIDER_ID,
      createdBy: USER_ID,
      expiresInSec: 3600,
    });
    await db
      .update(agentRegistrationIntents)
      .set({ resourceClusterId: null })
      .where(eq(agentRegistrationIntents.id, token.id));
    const input = {
      token: token.token,
      csrPem: generateCsr({ agentId: AGENT_ID }).csrPem,
      schedulerType: "slurm" as const,
      schedulerVersion: "1",
    };
    await expect(service.complete(input)).rejects.toThrow("resource cluster");
    const binding = {
      id: token.id,
      providerOrgId: PROVIDER_ID,
      resourceClusterId: clusterId,
      actor: USER_ID,
    };
    await expect(
      service.bindTarget({ ...binding, providerOrgId: crypto.randomUUID() }),
    ).rejects.toThrow("outside");
    await service.bindTarget(binding);
    const results = await Promise.allSettled([service.complete(input), service.complete(input)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(
      await db
        .select()
        .from(computeClusterAgents)
        .where(eq(computeClusterAgents.agentId, AGENT_ID)),
    ).toHaveLength(1);
    await expect(service.bindTarget(binding)).rejects.toThrow("no longer");
  });

  test("complete cannot replay a used token", async () => {
    const token = await service.createToken({
      resourceClusterId: clusterId,
      agentId: AGENT_ID,
      siteName: "registration-site",
      providerOrgId: PROVIDER_ID,
      expiresInSec: 3600,
      createdBy: USER_ID,
    });
    const csr = generateCsr({ agentId: AGENT_ID });
    await service.complete({
      token: token.token,
      csrPem: csr.csrPem,
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });

    await expect(
      service.complete({
        token: token.token,
        csrPem: csr.csrPem,
        schedulerType: "slurm",
        schedulerVersion: "23.02.7",
      }),
    ).rejects.toThrow(/used/i);
  });

  test("invalid and expired tokens are rejected before registration", async () => {
    await expect(service.metadata("kqagt-invalid")).rejects.toThrow(/invalid/i);

    const token = await service.createToken({
      resourceClusterId: clusterId,
      agentId: AGENT_ID,
      siteName: "registration-site",
      providerOrgId: PROVIDER_ID,
      expiresInSec: -1,
      createdBy: USER_ID,
    });

    await expect(service.metadata(token.token)).rejects.toThrow(/expired/i);
    const csr = generateCsr({ agentId: AGENT_ID });
    await expect(
      service.complete({
        token: token.token,
        csrPem: csr.csrPem,
        schedulerType: "slurm",
        schedulerVersion: "23.02.7",
      }),
    ).rejects.toThrow(/expired/i);
  });

  test("agent id can only have one active registration intent", async () => {
    await service.createToken({
      resourceClusterId: clusterId,
      agentId: AGENT_ID,
      siteName: "registration-site",
      providerOrgId: PROVIDER_ID,
      expiresInSec: 3600,
      createdBy: USER_ID,
    });

    await expect(
      service.createToken({
        resourceClusterId: clusterId,
        agentId: AGENT_ID,
        siteName: "registration-site-2",
        providerOrgId: PROVIDER_ID,
        expiresInSec: 3600,
        createdBy: USER_ID,
      }),
    ).rejects.toThrow(/active registration token/i);
  });

  test("expired or revoked unused intents release the agent id for reissue", async () => {
    const expired = await service.createToken({
      resourceClusterId: clusterId,
      agentId: AGENT_ID,
      siteName: "registration-site-expired",
      providerOrgId: PROVIDER_ID,
      expiresInSec: -1,
      createdBy: USER_ID,
    });
    await expect(service.metadata(expired.token)).rejects.toThrow(/expired/i);

    const reissuedAfterExpiry = await service.createToken({
      resourceClusterId: clusterId,
      agentId: AGENT_ID,
      siteName: "registration-site-reissued",
      providerOrgId: PROVIDER_ID,
      expiresInSec: 3600,
      createdBy: USER_ID,
    });
    expect(reissuedAfterExpiry.agentId).toBe(AGENT_ID);

    await service.revoke({
      id: reissuedAfterExpiry.id,
      providerOrgIds: [PROVIDER_ID],
      isPlatformWide: false,
      revokedBy: USER_ID,
    });
    const reissuedAfterRevoke = await service.createToken({
      resourceClusterId: clusterId,
      agentId: AGENT_ID,
      siteName: "registration-site-revoked-reissue",
      providerOrgId: PROVIDER_ID,
      expiresInSec: 3600,
      createdBy: USER_ID,
    });
    expect(reissuedAfterRevoke.agentId).toBe(AGENT_ID);
  });

  test("registered agents cannot receive a new registration token", async () => {
    const token = await service.createToken({
      resourceClusterId: clusterId,
      agentId: AGENT_ID,
      siteName: "registration-site",
      providerOrgId: PROVIDER_ID,
      expiresInSec: 3600,
      createdBy: USER_ID,
    });
    const csr = generateCsr({ agentId: AGENT_ID });
    await service.complete({
      token: token.token,
      csrPem: csr.csrPem,
      schedulerType: "slurm",
      schedulerVersion: "23.02.7",
    });

    await expect(
      service.createToken({
        resourceClusterId: clusterId,
        agentId: AGENT_ID,
        siteName: "registration-site-2",
        providerOrgId: PROVIDER_ID,
        expiresInSec: 3600,
        createdBy: USER_ID,
      }),
    ).rejects.toThrow(/already registered/i);
  });

  test("CSR common name must match pre-created agent id", async () => {
    const token = await service.createToken({
      resourceClusterId: clusterId,
      agentId: AGENT_ID,
      siteName: "registration-site",
      providerOrgId: PROVIDER_ID,
      expiresInSec: 3600,
      createdBy: USER_ID,
    });
    const csr = generateCsr({ agentId: `${AGENT_ID}-other` });

    await expect(
      service.complete({
        token: token.token,
        csrPem: csr.csrPem,
        schedulerType: "slurm",
        schedulerVersion: "23.02.7",
      }),
    ).rejects.toThrow(/CN mismatch/i);

    const [intent] = await db
      .select()
      .from(agentRegistrationIntents)
      .where(eq(agentRegistrationIntents.id, token.id))
      .limit(1);
    expect(intent?.usedAt).toBeNull();
  });

  test("revoked token cannot be used", async () => {
    const token = await service.createToken({
      resourceClusterId: clusterId,
      agentId: AGENT_ID,
      siteName: "registration-site",
      providerOrgId: PROVIDER_ID,
      expiresInSec: 3600,
      createdBy: USER_ID,
    });
    await service.revoke({
      id: token.id,
      providerOrgIds: [PROVIDER_ID],
      isPlatformWide: false,
      revokedBy: USER_ID,
    });

    await expect(service.metadata(token.token)).rejects.toThrow(/revoked/i);
  });
});
