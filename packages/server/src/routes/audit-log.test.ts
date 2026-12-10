import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { auditLog, createPgDb, type PgDb } from "@kuintessence/db";
import { testDatabaseUrl } from "@kuintessence/db/testing";
import { Hono } from "hono";
import pino from "pino";
import type { AuthzCheck, AuthzService } from "../authz/service";
import { createErrorHandler } from "../middleware/error-handler";
import { auditLogViewerRole, createAuditLogRoutes } from "./audit-log";

const TEST_DB_URL = testDatabaseUrl();

describe("Audit log routes", () => {
  let db: PgDb;

  function makeApp(
    role: string,
    options: {
      authz?: AuthzService;
      principalRole?: string | null;
      principalUserId?: string | null;
    } = {},
  ) {
    const app = new Hono();
    app.onError(createErrorHandler(pino({ level: "silent" })));
    app.use("*", async (c, next) => {
      c.set("user" as never, { sub: "x", role, email: "x@test" });
      const principalUserId =
        options.principalUserId === undefined ? "audit-test-user" : options.principalUserId;
      if (principalUserId) {
        c.set("principal" as never, {
          sub: "x",
          role: options.principalRole === undefined ? role : options.principalRole,
          email: "x@test",
          userId: principalUserId,
          orgId: null,
          orgIds: [],
          memberships: [],
        });
      }
      await next();
    });
    app.route("/api", createAuditLogRoutes(db, { authz: options.authz }));
    return app;
  }

  beforeAll(async () => {
    db = createPgDb(TEST_DB_URL);
    await db.insert(auditLog).values({
      actor: "audit-test-actor",
      action: "test_action",
      target: "test_target",
    });
  });

  afterAll(async () => {
    const { eq } = await import("drizzle-orm");
    await db.delete(auditLog).where(eq(auditLog.actor, "audit-test-actor"));
  });

  test("rejects regular user", async () => {
    const res = await makeApp("user").request("/api/audit-log");
    expect(res.status).toBe(403);
  });

  test("platform_admin can read entries", async () => {
    const res = await makeApp("platform_admin").request("/api/audit-log?limit=50");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { entries: Array<{ actor: string }> };
    expect(body.entries).toBeInstanceOf(Array);
    expect(body.entries.some((e) => e.actor === "audit-test-actor")).toBe(true);
  });

  test("super_admin also allowed", async () => {
    const res = await makeApp("super_admin").request("/api/audit-log");
    expect(res.status).toBe(200);
  });

  test("operator can read entries through platform view permission", async () => {
    const res = await makeApp("operator").request("/api/audit-log");
    expect(res.status).toBe(200);
  });

  test("SpiceDB platform#view can authorize a non-platform bound user", async () => {
    const calls: Array<AuthzCheck & { localAllowed: boolean }> = [];
    const authz = {
      mode: "enforce",
      requirePermission: async (check: AuthzCheck) => {
        calls.push(check as AuthzCheck & { localAllowed: boolean });
      },
    } as unknown as AuthzService;

    const res = await makeApp("user", { authz, principalUserId: "audit-viewer-1" }).request(
      "/api/audit-log",
    );

    expect(res.status).toBe(200);
    expect(calls).toEqual([
      {
        actorUserId: "audit-viewer-1",
        actorEmail: "x@test",
        resource: { type: "platform", id: "root" },
        permission: "audit_read",
        subject: { type: "user", id: "audit-viewer-1" },
        context: { localAllowed: false, source: "audit-log" },
        localAllowed: false,
      },
    ]);
  });

  test("does not trust JWT platform_admin without a bound principal", async () => {
    const res = await makeApp("platform_admin", { principalUserId: null }).request(
      "/api/audit-log",
    );
    expect(res.status).toBe(403);
  });

  test("desensitization viewer role prefers the bound Server role over stale JWT role", () => {
    expect(
      auditLogViewerRole(
        { role: "platform_admin" },
        {
          role: "user",
        },
      ),
    ).toBe("user");
  });

  test("desensitization viewer role does not trust JWT role without a bound principal", () => {
    expect(auditLogViewerRole({ role: "platform_admin" }, undefined)).toBe("guest");
  });
  test("searches and paginates all matching audit rows with stable totals", async () => {
    const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    await db.insert(auditLog).values(
      ids.map((id, index) => ({
        id,
        actor: "audit-test-actor",
        action: "paged_test_action",
        target: `audit-page-${index}`,
        createdAt: new Date("2026-01-01T12:00:00Z"),
      })),
    );
    const url =
      "/api/audit-log?search=audit-page-&action=paged_test_action&from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z&limit=2";
    const first = await makeApp("platform_admin").request(url);
    expect(first.status).toBe(200);
    const page1 = (await first.json()) as { total: number; entries: { id: string }[] };
    const second = await makeApp("platform_admin").request(`${url}&offset=2`);
    const page2 = (await second.json()) as { total: number; entries: { id: string }[] };
    expect(page1.total).toBe(3);
    expect(page2.total).toBe(3);
    expect(page1.entries).toHaveLength(2);
    expect(page2.entries).toHaveLength(1);
    expect([...page1.entries, ...page2.entries].map((e) => e.id)).toEqual(ids.sort().reverse());
    const literal = await makeApp("platform_admin").request("/api/audit-log?search=audit-page-%25");
    expect(((await literal.json()) as { total: number }).total).toBe(0);
    expect((await makeApp("platform_admin").request("/api/audit-log?limit=NaN")).status).toBe(400);
  });
});
