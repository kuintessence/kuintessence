import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  agents,
  auditLog,
  computeCenters,
  computeClusterAgents,
  computeClusters,
  createPgDb,
  jobs,
  type NativeProfile,
  orgs,
  queueNativeProfiles,
  schedulerQueues,
  users,
} from "@kuintessence/db";
import { eq } from "drizzle-orm";
import { JobService } from "./job-service";
import {
  applyNativeProfile,
  loadQueueProfile,
  nativeHistoryPage,
  nativeProfileHistory,
} from "./native-profiles";

test("queue profiles require an attributed successful receipt; activation and rollback use a queue revision", async () => {
  const db = createPgDb(process.env.DATABASE_URL ?? "postgres://kq:kq@localhost:5432/kuintessence");
  const org = crypto.randomUUID(),
    actor = crypto.randomUUID(),
    id = crypto.randomUUID(),
    zone = crypto.randomUUID(),
    cluster = crypto.randomUUID(),
    q = crypto.randomUUID();
  const base: NativeProfile = {
    orgId: org,
    agentId: id,
    queueId: q,
    spec: "example@1",
    revision: "a".repeat(64),
    manifest: "b".repeat(64),
    lockDigest: "c".repeat(64),
    store: "/site/store",
    modules: [],
    upstream: null,
  };
  async function verify(status: string, p: NativeProfile) {
    const [job] = await db
      .insert(jobs)
      .values({
        name: "verify",
        command: "true",
        agentId: id,
        queueId: q,
        providerOrgId: org,
        cpus: 1,
        memoryMb: 500,
        workingDir: "/site/job",
        status,
        exitCode: status === "completed" ? 0 : 1,
        schedulerJobId: "23",
        nativeProfile: p,
        collectedOutputs: {
          profile: JSON.stringify({
            jobId: "23",
            revision: p.revision,
            dag: "a".repeat(32),
            prefix: `${p.upstream ?? p.store}/example`,
            packages: createHash("sha256").update('{"packages":{}}\n').digest("hex"),
            upstreams: createHash("sha256")
              .update(
                `${JSON.stringify({ upstreams: p.upstream ? { site: { install_tree: p.upstream } } : {} })}\n`,
              )
              .digest("hex"),
          }),
        },
      })
      .returning({ id: jobs.id });
    if (!job) throw new Error("Missing verification job");
    return job.id;
  }
  try {
    await db.insert(orgs).values({ id: org, name: org });
    await db.insert(users).values({ id: actor, email: `${actor}@example.test` });
    await db.insert(agents).values({
      agentId: id,
      siteName: id,
      schedulerType: "slurm",
      schedulerVersion: "1",
      providerOrgId: org,
    });
    await db.insert(computeCenters).values({
      id: zone,
      orgId: org,
      metadata: {
        name: zone,
        status: "unknown",
        city: "",
        province: "",
        country: "Test",
        latitude: null,
        longitude: null,
      },
    });
    await db.insert(computeClusters).values({
      id: cluster,
      centerId: zone,
      metadata: {
        name: cluster,
        status: "unknown",
        computeTypes: [],
        storageTypes: [],
        applications: [],
        cpuCores: null,
        storageBytes: null,
      },
    });
    await db.insert(computeClusterAgents).values({ agentId: id, clusterId: cluster });
    await db.insert(schedulerQueues).values({
      queueId: q,
      name: q,
      queueName: "cn",
      providerOrgId: org,
      agentId: id,
      schedulerType: "slurm",
    });
    const first = await verify("completed", base),
      failed = await verify("failed", base);
    await expect(applyNativeProfile(db, org, id, failed, 0, actor)).rejects.toThrow("receipt");
    await expect(applyNativeProfile(db, crypto.randomUUID(), id, first, 0, actor)).rejects.toThrow(
      "receipt",
    );
    await applyNativeProfile(db, org, id, first, 0, actor);
    const pinned = await db.transaction((tx) => loadQueueProfile(tx, q, first));
    expect(pinned.command).toContain("/site/store/example/bin");
    const second = await verify("completed", {
      ...base,
      upstream: "/site/upstream",
      revision: "e".repeat(64),
    });
    await expect(applyNativeProfile(db, org, id, second, 0, actor)).rejects.toThrow("changed");
    await applyNativeProfile(db, org, id, second, 1, actor);
    expect(
      (await nativeProfileHistory(db, org, id)).filter((p) => p.active).map((p) => p.jobId),
    ).toEqual([second]);
    await expect(db.transaction((tx) => loadQueueProfile(tx, q, first))).rejects.toThrow("active");
    await expect(db.transaction((tx) => loadQueueProfile(tx, "other", second))).rejects.toThrow(
      "queue",
    );
    const trial = await db.transaction((tx) =>
      loadQueueProfile(tx, q, first, { orgId: org, agentId: id }),
    );
    expect(trial).toEqual(pinned);
    await expect(
      db.transaction((tx) =>
        loadQueueProfile(tx, q, first, { orgId: crypto.randomUUID(), agentId: id }),
      ),
    ).rejects.toThrow("scope");
    await expect(
      db.transaction((tx) => loadQueueProfile(tx, q, failed, { orgId: org, agentId: id })),
    ).rejects.toThrow();
    expect(
      (await nativeProfileHistory(db, org, id)).filter((p) => p.active).map((p) => p.jobId),
    ).toEqual([second]);
    for (let i = 0; i < 50; i++) await verify("completed", base);
    const page = await nativeHistoryPage(db, org, id, undefined, {
      offset: 0,
      queue: q,
      verified: true,
    });
    expect(page.more).toBe(true);
    const older = await nativeHistoryPage(db, org, id, undefined, {
      offset: 50,
      queue: q,
      verified: true,
    });
    expect(older.items.map((p) => p.jobId)).toContain(first);
    expect(older.items.some((p) => p.jobId === failed)).toBe(false);
    expect(older.more).toBe(false);
    const service = new JobService(db);
    for (const [actual, passed] of [
      ["6", false],
      ["5", true],
    ] as const) {
      const [job] = await db
        .insert(jobs)
        .values({
          name: "trial",
          command: "true",
          agentId: id,
          queueId: q,
          cpus: 1,
          memoryMb: 512,
          trialProfileJobId: first,
          envVars: { KQ_TRIAL_SAMPLE: JSON.stringify({ label: "sum", expected: "5" }) },
          status: "running",
        })
        .returning({ id: jobs.id });
      if (!job) throw new Error("Missing trial job");
      const outputs = {
        sample: JSON.stringify({ sample: "sum", expected: "5", actual, passed, jobId: "42" }),
      };
      const result = await service.updateStatus(
        job.id,
        "completed",
        "42",
        id,
        undefined,
        0,
        outputs,
      );
      expect(result.status).toBe(passed ? "completed" : "failed");
      expect(result.exitCode).toBe(0);
      expect(result.collectedOutputs).toEqual(outputs);
    }
    await applyNativeProfile(db, org, id, first, 2, actor);
    expect(await db.transaction((tx) => loadQueueProfile(tx, q, first))).toEqual(pinned);
  } finally {
    await db.delete(queueNativeProfiles).where(eq(queueNativeProfiles.queueId, q));
    await db.delete(jobs).where(eq(jobs.agentId, id));
    await db.delete(auditLog).where(eq(auditLog.actor, actor));
    await db.delete(agents).where(eq(agents.agentId, id));
    await db.delete(computeClusters).where(eq(computeClusters.id, cluster));
    await db.delete(computeCenters).where(eq(computeCenters.id, zone));
    await db.delete(orgs).where(eq(orgs.id, org));
    await db.delete(users).where(eq(users.id, actor));
    await db.$client.end();
  }
});
