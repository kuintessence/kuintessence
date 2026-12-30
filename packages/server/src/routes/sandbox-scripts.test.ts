import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  auditLog,
  createPgDb,
  orgs,
  type PgDb,
  sandboxRuntimeProfiles,
  softwareAssetGrants,
  softwareAssetRevisions,
  softwareAssets,
  users,
} from "@kuintessence/db";
import { testDatabaseUrl } from "@kuintessence/db/testing";
import { eq, like } from "drizzle-orm";
import { Hono } from "hono";
import pino from "pino";
import type { AuthzService } from "../authz/service";
import { createErrorHandler } from "../middleware/error-handler";
import { createSandboxScriptRoutes, type SandboxScriptRoutesDeps } from "./sandbox-scripts";

const TEST_DB_URL = testDatabaseUrl();
const USER_ID = "71d6e8e0-4517-4f2f-9a9d-a1eab07a0011";
const OTHER_USER_ID = "71d6e8e0-4517-4f2f-9a9d-a1eab07a0022";
const RUNTIME_ID = "71d6e8e0-4517-4f2f-9a9d-a1eab07a0033";
const ORG_ID = "71d6e8e0-4517-4f2f-9a9d-a1eab07a0044";
const RUN_ID = "71d6e8e0-4517-4f2f-9a9d-a1eab07a0055";
const NAME_PREFIX = "sandbox-route-test-";

function makeApp(
  db: PgDb,
  userId = USER_ID,
  authz?: AuthzService,
  submitTestRun?: SandboxScriptRoutesDeps["submitTestRun"],
) {
  const app = new Hono();
  app.onError(createErrorHandler(pino({ level: "silent" })));
  app.use("*", async (c, next) => {
    c.set("principal" as never, {
      sub: userId,
      role: "user",
      email: `${userId}@example.test`,
      userId,
      orgId: ORG_ID,
      orgIds: [ORG_ID],
      memberships: [],
    });
    await next();
  });
  app.route("/api", createSandboxScriptRoutes({ db, authz, submitTestRun }));
  return app;
}

function scriptBody(name: string) {
  return {
    name,
    version: "0.1.0",
    language: "python",
    runtimeProfileId: RUNTIME_ID,
    entrypoint: "main.py",
    content: "print('ok')",
    inputs: {},
    outputs: {},
  };
}

async function cleanup(db: PgDb) {
  await db.delete(auditLog).where(like(auditLog.action, "sandbox.script.%"));
  await db.delete(softwareAssets).where(like(softwareAssets.name, `${NAME_PREFIX}%`));
}

describe("sandbox script routes", () => {
  let db: PgDb;

  beforeAll(async () => {
    db = createPgDb(TEST_DB_URL);
    await cleanup(db);
    await db
      .insert(orgs)
      .values({ id: ORG_ID, name: "Sandbox route test organization" })
      .onConflictDoNothing();
    await db
      .insert(users)
      .values([
        { id: USER_ID, email: `${USER_ID}@example.test`, role: "user" },
        { id: OTHER_USER_ID, email: `${OTHER_USER_ID}@example.test`, role: "user" },
      ])
      .onConflictDoNothing();
    await db
      .insert(sandboxRuntimeProfiles)
      .values({
        id: RUNTIME_ID,
        name: "Sandbox route test Python",
        language: "python",
        languageVersion: "3.12",
        ociDigest: `sha256:${"c".repeat(64)}`,
        signature: "sandbox-route-test-signature",
        dependencies: [],
        documentation: {},
        adapters: ["slurm"],
        securityRequirements: {
          networkDisabled: true,
          readOnlyRootFilesystem: true,
          runAsNonRoot: true,
          seccompRequired: true,
          signatureVerificationRequired: true,
        },
        lifecycle: "active",
      })
      .onConflictDoUpdate({
        target: sandboxRuntimeProfiles.id,
        set: { lifecycle: "active" },
      });
  });

  beforeEach(async () => cleanup(db));

  afterAll(async () => {
    await cleanup(db);
    await db.delete(sandboxRuntimeProfiles).where(eq(sandboxRuntimeProfiles.id, RUNTIME_ID));
    await db.delete(users).where(eq(users.id, USER_ID));
    await db.delete(users).where(eq(users.id, OTHER_USER_ID));
    await db.delete(orgs).where(eq(orgs.id, ORG_ID));
  });

  test("revision atomically persists the edited asset name and version", async () => {
    const app = makeApp(db);
    const createResponse = await app.request("/api/sandbox/scripts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(scriptBody(`${NAME_PREFIX}original`)),
    });
    expect(createResponse.status).toBe(201);
    const created = (await createResponse.json()) as { data: { asset: { id: string } } };

    const revisionResponse = await app.request(
      `/api/sandbox/scripts/${created.data.asset.id}/revisions`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...scriptBody(`${NAME_PREFIX}renamed`),
          version: "0.2.0",
          changelog: "rename",
        }),
      },
    );
    expect(revisionResponse.status).toBe(201);

    const detailResponse = await app.request(`/api/sandbox/scripts/${created.data.asset.id}`);
    expect(detailResponse.status).toBe(200);
    const detail = (await detailResponse.json()) as {
      data: { asset: { name: string; version: string }; revisions: unknown[] };
    };
    expect(detail.data.asset.name).toBe(`${NAME_PREFIX}renamed`);
    expect(detail.data.asset.version).toBe("0.2.0");
    expect(detail.data.revisions).toHaveLength(2);
  });

  test("checks the Git blob before storing private drafts and preserves per-revision provenance", async () => {
    const app = makeApp(db);
    const body = scriptBody(`${NAME_PREFIX}git`);
    const source = {
      repository: "https://git.example.test/team/tools.git",
      commit: "e".repeat(40),
      path: "tools/main.py",
      blob: createHash("sha1")
        .update(`blob ${Buffer.byteLength(body.content)}\0${body.content}`)
        .digest("hex"),
    };
    const write = (path: string, value: object) =>
      app.request(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(value),
      });
    const root = "/api/sandbox/scripts";
    const created = await write(root, { ...body, gitSource: source });
    expect(created.status).toBe(201);
    type Asset = typeof softwareAssets.$inferSelect;
    type Revision = typeof softwareAssetRevisions.$inferSelect;
    const { data } = (await created.json()) as { data: { asset: Asset; revision: Revision } };
    expect(data.asset).toMatchObject({
      visibility: "private",
      lifecycle: "draft",
      trustedForGlobalUse: false,
    });
    expect(data.revision.provenance).toEqual({ source: "git", ...source });
    const revisions = `${root}/${data.asset.id}/revisions`;
    expect(
      (await write(revisions, { ...body, content: "changed", gitSource: source })).status,
    ).toBe(400);
    expect(
      (await write(revisions, { ...body, gitSource: { ...source, repository: "invalid" } })).status,
    ).toBe(400);
    const renewed = await Promise.all([
      write(revisions, { ...body, gitSource: source }),
      write(revisions, body),
    ]);
    expect(renewed.map((r) => r.status)).toEqual([201, 201]);
    const detail = (await (await app.request(`${root}/${data.asset.id}`)).json()) as {
      data: { asset: Asset; revisions: Revision[] };
    };
    expect(detail.data.revisions.map((r) => r.revision)).toEqual([3, 2, 1]);
    expect(detail.data.asset.provenance.source).toBe(detail.data.revisions[0]?.provenance.source);
    expect(detail.data.revisions[2]?.provenance).toEqual(data.revision.provenance);
  });

  test("catalog omits retired scripts while owners retain historical access and drafts", async () => {
    const app = makeApp(db);
    const ids: string[] = [];
    for (const name of ["current", "historical"]) {
      const response = await app.request("/api/sandbox/scripts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(scriptBody(`${NAME_PREFIX}${name}`)),
      });
      expect(response.status).toBe(201);
      const body = (await response.json()) as { data: { asset: { id: string } } };
      ids.push(body.data.asset.id);
    }
    const [current, historical] = ids as [string, string];
    for (const lifecycle of ["forked", "hidden", "deprecated", "revoked", "archived"]) {
      await db.update(softwareAssets).set({ lifecycle }).where(eq(softwareAssets.id, historical));
      const response = await app.request("/api/sandbox/scripts");
      expect(response.status).toBe(200);
      const body = (await response.json()) as { data: Array<{ id: string }> };
      expect(body.data.map((row) => row.id)).toContain(current);
      expect(body.data.map((row) => row.id)).not.toContain(historical);
      expect((await app.request(`/api/sandbox/scripts/${historical}`)).status).toBe(200);
    }
  });

  test("owner can read a newly created script while its Authz relationship is pending", async () => {
    let permissionChecks = 0;
    const authz = {
      mode: "enforce",
      enqueueMany: async () => {},
      hasPendingRelationship: async () => true,
      requirePermission: async () => {
        permissionChecks += 1;
        throw new Error("SpiceDB relationship is not visible yet");
      },
    } as unknown as AuthzService;
    const app = makeApp(db, USER_ID, authz);
    const createResponse = await app.request("/api/sandbox/scripts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(scriptBody(`${NAME_PREFIX}read-after-write`)),
    });
    const created = (await createResponse.json()) as { data: { asset: { id: string } } };

    const detailResponse = await app.request(`/api/sandbox/scripts/${created.data.asset.id}`);

    expect(detailResponse.status).toBe(200);
    expect(permissionChecks).toBe(0);
  });

  test("test run synchronously registers workflow authorization in enforce mode", async () => {
    const writes: unknown[][] = [];
    const enqueues: unknown[][] = [];
    const authz = {
      mode: "enforce",
      hasPendingRelationship: async () => true,
      writeRelationships: async (tuples: unknown[]) => writes.push(tuples),
      enqueueMany: async (tuples: unknown[]) => enqueues.push(tuples),
    } as unknown as AuthzService;
    const app = makeApp(db, USER_ID, authz, async (input) => {
      await input.authorizeRun(RUN_ID);
      return { runId: RUN_ID };
    });
    const createResponse = await app.request("/api/sandbox/scripts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(scriptBody(`${NAME_PREFIX}test-run-authz`)),
    });
    const created = (await createResponse.json()) as { data: { asset: { id: string } } };

    const response = await app.request(`/api/sandbox/scripts/${created.data.asset.id}/test-runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fixtures: {} }),
    });

    expect(response.status).toBe(202);
    const workflowWrites = writes.at(-1) as Array<{
      relation: string;
      resource: { id: string };
      subject: { id: string };
    }>;
    expect(workflowWrites).toEqual([
      expect.objectContaining({
        relation: "owner",
        resource: { type: "workflow", id: RUN_ID },
        subject: { type: "user", id: USER_ID },
      }),
      expect.objectContaining({
        relation: "platform",
        resource: { type: "workflow", id: RUN_ID },
        subject: { type: "platform", id: "root" },
      }),
      expect.objectContaining({
        relation: "consumer_org",
        resource: { type: "workflow", id: RUN_ID },
        subject: { type: "organization", id: ORG_ID },
      }),
    ]);
    expect(enqueues.at(-1)).toEqual(workflowWrites);
  });

  test("draft deletion is owner-only, cascades revisions and grants, and removes authz tuples", async () => {
    const enqueued: Array<Array<{ operation: string }>> = [];
    const authz = {
      mode: "off",
      enqueueMany: async (tuples: Array<{ operation: string }>) => enqueued.push(tuples),
    } as unknown as AuthzService;
    const ownerApp = makeApp(db, USER_ID, authz);
    const createResponse = await ownerApp.request("/api/sandbox/scripts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(scriptBody(`${NAME_PREFIX}delete`)),
    });
    const created = (await createResponse.json()) as { data: { asset: { id: string } } };
    const assetId = created.data.asset.id;

    const denied = await makeApp(db, OTHER_USER_ID).request(`/api/sandbox/scripts/${assetId}`, {
      method: "DELETE",
    });
    expect(denied.status).toBe(403);

    const deleted = await ownerApp.request(`/api/sandbox/scripts/${assetId}`, {
      method: "DELETE",
    });
    expect(deleted.status).toBe(200);
    expect(
      enqueued.some(
        (batch) => batch.length > 0 && batch.every((tuple) => tuple.operation === "delete"),
      ),
    ).toBe(true);
    expect(
      await db
        .select()
        .from(softwareAssetRevisions)
        .where(eq(softwareAssetRevisions.assetId, assetId)),
    ).toHaveLength(0);
    expect(
      await db.select().from(softwareAssetGrants).where(eq(softwareAssetGrants.assetId, assetId)),
    ).toHaveLength(0);
  });

  test("published scripts cannot be hard deleted", async () => {
    const app = makeApp(db);
    const createResponse = await app.request("/api/sandbox/scripts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(scriptBody(`${NAME_PREFIX}published`)),
    });
    const created = (await createResponse.json()) as { data: { asset: { id: string } } };
    await db
      .update(softwareAssets)
      .set({ lifecycle: "published" })
      .where(eq(softwareAssets.id, created.data.asset.id));

    const response = await app.request(`/api/sandbox/scripts/${created.data.asset.id}`, {
      method: "DELETE",
    });
    expect(response.status).toBe(400);
  });
});
