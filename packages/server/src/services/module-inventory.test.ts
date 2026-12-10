import { expect, test } from "bun:test";
import { agentModuleScans, agents, createPgDb, orgs, users } from "@kuintessence/db";
import { testDatabaseUrl } from "@kuintessence/db/testing";
import { eq, inArray } from "drizzle-orm";
import { ModuleInventoryService } from "./module-inventory";

test("module inventory serializes competing imports and isolates provider transfers", async () => {
  const db = createPgDb(testDatabaseUrl());
  const agentId = crypto.randomUUID(),
    provider = crypto.randomUUID(),
    other = crypto.randomUUID(),
    actor = crypto.randomUUID();
  const scope = {
    orgIds: [provider],
    isPlatformWide: false,
    activeOrganizationId: provider,
    principal: { sub: actor, role: "org_admin" },
  };
  const service = new ModuleInventoryService(db);
  try {
    await db.insert(orgs).values([
      { id: provider, name: provider },
      { id: other, name: other },
    ]);
    await db.insert(users).values({ id: actor, email: `${actor}@example.invalid`, role: "user" });
    await db.insert(agents).values({
      agentId,
      providerOrgId: provider,
      siteName: "test",
      schedulerType: "slurm",
      schedulerVersion: "test",
      status: "online",
    });
    const write = { revision: 0, modules: [{ name: "foo/1" }], actor };
    const outcomes = await Promise.allSettled([
      service.snapshot(scope, agentId, write),
      service.snapshot(scope, agentId, { ...write, modules: [{ name: "foo/2" }] }),
    ]);
    expect(outcomes.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.find((r) => r.status === "rejected")?.reason.statusCode).toBe(409);
    expect((await service.snapshot(scope, agentId)).revision).toBe(1);
    const lastAttempt = new Date();
    await db.insert(agentModuleScans).values({ agentId, providerOrgId: provider, lastAttempt });
    const fresh = { ...write, revision: 1, scanAttempt: lastAttempt.toISOString() };
    await expect(
      service.snapshot(scope, agentId, { ...fresh, scanAttempt: new Date(0).toISOString() }),
    ).rejects.toMatchObject({ statusCode: 409 });
    const binding = { name: "zlib/1", external: { spec: "zlib@1", prefix: "/opt/zlib" } };
    const attempt = lastAttempt.toISOString();
    await db
      .update(agentModuleScans)
      .set({
        scopes: [["gcc"]],
        observations: [
          { scope: [], names: [binding.name], observedAt: attempt, error: null },
          { scope: ["gcc"], names: [binding.name], observedAt: attempt, error: "offline" },
          { scope: ["intel"], names: [binding.name], observedAt: attempt, error: null },
        ],
      })
      .where(eq(agentModuleScans.agentId, agentId));
    for (const layer of ["gcc", "intel"]) {
      await expect(
        service.snapshot(scope, agentId, {
          ...fresh,
          modules: [binding, { ...binding, scope: [layer] }],
        }),
      ).rejects.toMatchObject({ statusCode: 409 });
    }
    expect(
      (await service.snapshot(scope, agentId, { ...fresh, modules: [binding] })).revision,
    ).toBe(2);
    await db.update(agents).set({ providerOrgId: other }).where(eq(agents.agentId, agentId));
    await expect(service.snapshot(scope, agentId)).rejects.toMatchObject({ statusCode: 403 });
    expect(
      await service.snapshot({ ...scope, orgIds: [other], activeOrganizationId: other }, agentId),
    ).toEqual({ revision: 0, modules: [] });
  } finally {
    await db.delete(agents).where(eq(agents.agentId, agentId));
    await db.delete(users).where(eq(users.id, actor));
    await db.delete(orgs).where(inArray(orgs.id, [provider, other]));
  }
});
