import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  agentModuleInventories,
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
import { testDatabaseUrl } from "@kuintessence/db/testing";
import { hpcSchedulers } from "@kuintessence/shared";
import { eq } from "drizzle-orm";
import { JobService } from "./job-service";
import {
  applyNativeProfile,
  loadQueueProfile,
  nativeHistoryPage,
  nativeProfileHistory,
} from "./native-profiles";
import { type NativeBuild, profileForBuild } from "./native-spack-builds";
import { nativeTrialHistory } from "./native-trial";

test.each(hpcSchedulers)(
  "%s profiles require an attributed receipt and a queue revision",
  testProfile,
);

async function testProfile(schedulerType: (typeof hpcSchedulers)[number]) {
  const allocation = schedulerType === "slurm" ? "23" : "23.pbs";
  const db = createPgDb(testDatabaseUrl());
  const org = crypto.randomUUID(),
    actor = crypto.randomUUID(),
    id = crypto.randomUUID(),
    zone = crypto.randomUUID(),
    cluster = crypto.randomUUID(),
    q = crypto.randomUUID();
  const plan: NativeBuild = {
    queueId: q,
    spec: "example@1",
    manifest: "b".repeat(64),
    lockDigest: "c".repeat(64),
    store: "/site/store",
    workRoot: "/work",
    releaseRoot: "/release",
    modules: [{ name: "tool/1" }],
    files: ["native-build.py"],
    resources: { cpus: 1, memoryMb: 512 },
    profileTools: { trees: ["/site/upstream"], spack: "/bin/spack", probe: ["bin/check"] },
  };
  const base = profileForBuild(plan, org, id, null);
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
        schedulerJobId: allocation,
        nativeProfile: p,
        collectedOutputs: {
          profile: JSON.stringify({
            jobId: allocation,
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
      schedulerType,
      schedulerVersion: "1",
      providerOrgId: org,
    });
    await db
      .insert(agentModuleInventories)
      .values({ agentId: id, providerOrgId: org, revision: 1, modules: plan.modules });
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
      schedulerType,
    });
    const first = await verify("completed", base),
      failed = await verify("failed", base);
    await expect(applyNativeProfile(db, org, id, failed, 0, actor, [plan])).rejects.toThrow(
      "receipt",
    );
    await expect(
      applyNativeProfile(db, crypto.randomUUID(), id, first, 0, actor, [plan]),
    ).rejects.toThrow("receipt");
    await applyNativeProfile(db, org, id, first, 0, actor, [plan]);
    const pinned = await db.transaction((tx) => loadQueueProfile(tx, q, first));
    expect(pinned.command).toContain("/site/store/example/bin");
    const cwd = await mkdtemp(join(tmpdir(), "kq-profile-"));
    try {
      const init = join(cwd, "modules.sh");
      await writeFile(init, 'module() { export LOADEDMODULES="$2"; }');
      expect(
        await Bun.spawn(
          [
            "bash",
            "--noprofile",
            "--norc",
            "-c",
            `unset -f module
${pinned.command}
test "$LOADEDMODULES" = tool/1`,
          ],
          { cwd, env: { PATH: "/usr/bin:/bin", KQ_MODULE_INIT: init } },
        ).exited,
      ).toBe(0);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
    const second = await verify("completed", {
      ...base,
      upstream: "/site/upstream",
      revision: profileForBuild(plan, org, id, "/site/upstream").revision,
    });
    await expect(applyNativeProfile(db, org, id, second, 0, actor, [plan])).rejects.toThrow(
      "changed",
    );
    await applyNativeProfile(db, org, id, second, 1, actor, [plan]);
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
    const request = { id: crypto.randomUUID(), digest: "a".repeat(64) };
    const spec = {
      name: "native",
      command: "true",
      resources: { cpus: 1, memoryMb: 512 },
      schedulingStrategy: { queueId: q },
    };
    await db
      .update(agentModuleInventories)
      .set({ modules: [] })
      .where(eq(agentModuleInventories.agentId, id));
    await expect(db.transaction((tx) => loadQueueProfile(tx, q, second))).rejects.toThrow(
      "mapping changed",
    );
    await expect(
      db.transaction((tx) => loadQueueProfile(tx, q, first, { orgId: org, agentId: id })),
    ).rejects.toThrow("mapping changed");
    await expect(
      service.submitNativeOnce(spec, actor, { nativeProfile: base }, request),
    ).rejects.toThrow("mapping changed");
    const stale = (await nativeProfileHistory(db, org, id, [plan])).find((r) => r.jobId === second);
    expect(stale).toMatchObject({
      active: true,
      verified: true,
      canApply: false,
      samples: [],
      activation: null,
    });
    await db
      .update(agentModuleInventories)
      .set({ modules: plan.modules })
      .where(eq(agentModuleInventories.agentId, id));
    const parallel = await Promise.all(
      [1, 2].map(() => service.submitNativeOnce(spec, actor, { nativeProfile: base }, request)),
    );
    expect(new Set(parallel.map((r) => r.job.id)).size).toBe(1);
    expect(parallel.filter((r) => r.replay)).toHaveLength(1);
    await expect(
      service.submitNativeOnce(
        spec,
        actor,
        { nativeProfile: base },
        { ...request, digest: "b".repeat(64) },
      ),
    ).rejects.toThrow("different native inputs");
    const trialRequest = { id: crypto.randomUUID(), digest: "c".repeat(64) };
    const retried = await Promise.all(
      [1, 2].map(() =>
        service.submitNativeOnce(
          { ...spec, nativeProfileJobId: first },
          actor,
          { trial: { orgId: org, agentId: id } },
          trialRequest,
        ),
      ),
    );
    expect(retried[0]?.job.id).toBe(retried[1]?.job.id);
    expect(retried[0]?.job.trialProfileJobId).toBe(first);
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
          providerOrgId: org,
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
    const archived = await nativeTrialHistory(db, org, id, first);
    expect(archived.items.filter((r) => r.sample).map((r) => r.sample?.passed)).toEqual([
      true,
      false,
    ]);
    expect((await nativeTrialHistory(db, org, id, first, 1)).items[0]?.id).toBe(
      archived.items[1]?.id,
    );
    expect((await nativeTrialHistory(db, crypto.randomUUID(), id, first)).items).toEqual([]);
    expect((await nativeTrialHistory(db, org, id, second)).items).toEqual([]);
    await expect(applyNativeProfile(db, org, id, first, 2, actor, [])).rejects.toThrow("Site plan");
    await applyNativeProfile(db, org, id, first, 2, actor, [plan]);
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
}
