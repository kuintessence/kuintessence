import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type NativeBuild,
  nativeBuildJob,
  nativeBuildRevision,
  nativeBuilds,
} from "./native-spack-builds";

test("native jobs verify the approved inputs, lock and job receipt before reporting success", async () => {
  const root = await mkdtemp(join(tmpdir(), "kq-native-"));
  const hash = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
  const lock = JSON.stringify({
    roots: [{ hash: "h", spec: "example@1" }],
    concrete_specs: { h: { name: "example", version: "1" } },
  });
  const canonical =
    '{"concrete_specs":{"h":{"name":"example","version":"1"}},"roots":[{"hash":"h","spec":"example@1"}]}';
  const worker = `import json,os
open("spack.lock","w").write('${lock}')
json.dump({"jobId":os.environ["KQ_NATIVE_JOB_ID"],"lockSha256":"${hash(lock)}"},open("result.json","w"))
`;
  const files = [
    ["agent", "agent"],
    ["cli", "cli"],
    ["tool", "native-build.py"],
  ].map(([role, name]) => ({
    role,
    name,
    sha256: hash(worker),
    size: worker.length,
    executable: true,
  }));
  const manifest = Buffer.from(
    JSON.stringify({
      version: 1,
      sequence: 1,
      serverRevision: "a".repeat(40),
      stateFormat: "1",
      architecture: "x86_64",
      minGlibc: "2.34",
      cpuFlags: [],
      redistribution: "unrestricted",
      files,
    }),
  );
  const plan: NativeBuild = {
    spec: "example@1",
    manifest: hash(manifest),
    files: ["native-build.py"],
    lockDigest: hash(canonical),
    releaseRoot: root,
    store: join(root, "store"),
    workRoot: root,
    queueId: "test",
    resources: { cpus: 1, memoryMb: 512 },
    modules: [],
  };
  const run = async (
    p: NativeBuild,
    allocation: Record<string, string> = { SLURM_JOB_ID: "123" },
  ) => {
    const job = nativeBuildJob(p, manifest, []);
    const cwd = job.workingDir ?? "";
    await mkdir(cwd);
    const proc = Bun.spawn(["bash", "-c", job.command], {
      cwd,
      env: { ...process.env, ...job.envVars, ...allocation },
      stdout: "ignore",
      stderr: "ignore",
    });
    return { exit: await proc.exited, cwd };
  };
  try {
    const org = "8b971ce6-8b94-4f28-8609-430631456c2e";
    const planDir = join(root, "native-builds", org);
    await mkdir(planDir, { recursive: true });
    const config = join(planDir, "site.json");
    const second = { ...plan, queueId: "other" };
    await writeFile(config, JSON.stringify([plan, second]));
    const approved = await nativeBuilds(root, org, "site");
    expect(
      approved.map((p) => nativeBuildJob(p, manifest, []).schedulingStrategy?.queueId),
    ).toEqual(["test", "other"]);
    expect(new Set(approved.map(nativeBuildRevision)).size).toBe(2);
    await writeFile(config, JSON.stringify([plan, plan]));
    await expect(nativeBuilds(root, org, "site")).rejects.toThrow("Duplicate");
    const { firstSitePlan, firstSiteRequest } = await import("./native-access");
    const recipe = { spec: plan.spec, lockDigest: plan.lockDigest, files: plan.files, modules: [] };
    const catalog = JSON.stringify([recipe]);
    const release = JSON.parse(manifest.toString());
    release.files.push({
      name: "native-recipes.json",
      role: "tool",
      size: catalog.length,
      sha256: hash(catalog),
      executable: false,
    });
    const bytes = JSON.stringify(release);
    const digest = hash(bytes);
    const releaseDir = join(root, "releases", digest);
    await mkdir(releaseDir, { recursive: true });
    await writeFile(join(releaseDir, "manifest.json"), bytes);
    await writeFile(join(releaseDir, "native-recipes.json"), catalog);
    const binding = {
      releaseRoot: root,
      workRoot: root,
      store: plan.store,
      queueId: "test",
      siteEnv: join(root, "site.env"),
      resources: plan.resources,
    };
    const proposal = firstSiteRequest.parse({
      kind: "site",
      target: `${digest}/example@1`,
      siteBinding: binding,
    });
    expect(await firstSitePlan(root, proposal)).toEqual({
      ...binding,
      ...recipe,
      manifest: digest,
    });
    expect(
      firstSiteRequest.safeParse({ ...proposal, siteBinding: { ...binding, files: ["custom"] } })
        .success,
    ).toBe(false);
    await expect(firstSitePlan(root, { ...proposal, target: `${digest}/other@1` })).rejects.toThrow(
      "published release",
    );
    const dir = join(root, plan.manifest);
    await mkdir(dir);
    await writeFile(join(dir, "native-build.py"), worker);
    const good = await run(plan);
    expect(good.exit).toBe(0);
    expect(JSON.parse(await readFile(join(good.cwd, "result.json"), "utf8")).jobId).toBe("123");
    const pbs = await run(plan, { PBS_JOBID: "45.pbs" });
    expect(pbs.exit).toBe(0);
    expect(JSON.parse(await readFile(join(pbs.cwd, "result.json"), "utf8")).jobId).toBe("45.pbs");
    expect((await run(plan, {})).exit).not.toBe(0);
    expect((await run({ ...plan, lockDigest: hash("wrong") })).exit).not.toBe(0);
    await writeFile(join(dir, "native-build.py"), "raise SystemExit(0)");
    expect((await run(plan)).exit).not.toBe(0);
    expect(() => nativeBuildJob({ ...plan, modules: [{ name: "site/1" }] }, manifest, [])).toThrow(
      "Module mapping changed",
    );
    expect(() => nativeBuildJob(plan, Buffer.from("{}"), [])).toThrow("digest mismatch");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 15000);

test("external checks only accept configured modules, confined prefixes and relative probes", async () => {
  const { ExternalChecks, externalVerification } = await import("./native-externals");
  const plan: NativeBuild = {
    spec: "example@1",
    queueId: "cpu",
    modules: [],
    files: ["native-build.py"],
    manifest: "a".repeat(64),
    lockDigest: "b".repeat(64),
    releaseRoot: "/site/releases",
    workRoot: "/site/jobs",
    store: "/site/store",
    externalRoots: ["/opt/modules"],
    resources: { cpus: 1, memoryMb: 256 },
  };
  const checks = ExternalChecks.parse([{ name: "x/1", probe: "lib/libx.so.1" }]);
  const modules = [{ name: "x/1", external: { spec: "x@1", prefix: "/opt/modules/x" } }];
  const result = externalVerification(plan, "org", "agent", modules, checks);
  expect(() =>
    externalVerification(plan, "org", "agent", modules, [
      { name: "x/1", probe: "bin/check", external: { spec: "x@1", prefix: "/opt/modules/old" } },
    ]),
  ).toThrow("mapping changed");
  const originalRevision = createHash("sha256")
    .update(JSON.stringify([nativeBuildRevision(plan), modules, checks]))
    .digest("hex");
  expect(result.profile.revision).toBe(originalRevision);
  const confirmed = ExternalChecks.parse([{ ...checks[0], external: modules[0]?.external }]);
  expect(externalVerification(plan, "org", "agent", modules, confirmed).profile.revision).toBe(
    originalRevision,
  );
  const scoped = ["gcc/12", "intel/1"].map((compiler, i) => ({
    name: "x/1",
    scope: [compiler],
    external: { spec: "x@1", prefix: `/opt/modules/x${i}` },
  }));
  for (const m of scoped) {
    const verified = externalVerification(plan, "org", "agent", scoped, [
      { ...checks[0], name: m.name, scope: m.scope, probe: "lib/libx.so" },
    ]);
    expect(verified.job.command).toContain(`module load ${m.scope[0]} x/1`);
    expect(verified.profile.modules).toEqual([m]);
    expect(verified.job.envVars?.KQ_EXTERNAL_PREFIX).toBe(m.external.prefix);
  }
  expect(() => externalVerification(plan, "org", "agent", scoped, checks)).toThrow("mapping");
  const work = await mkdtemp(join(tmpdir(), "kq-scoped-module-"));
  try {
    const init = join(work, "module-init");
    await writeFile(
      init,
      'module() { test "$1" = load || return 1; shift; local IFS=:; export LOADEDMODULES="$*"; }',
    );
    for (const m of scoped) {
      const compiler = m.scope[0] ?? "";
      const prefix = join(work, compiler, "x");
      await mkdir(join(prefix, "bin"), { recursive: true });
      await writeFile(
        join(prefix, "bin/check"),
        `#!/bin/sh\ntest "$LOADEDMODULES" = "${compiler}:x/1"\n`,
        { mode: 0o700 },
      );
      const jobDir = join(prefix, "job");
      await mkdir(jobDir);
      const { job } = externalVerification(
        { ...plan, externalRoots: [work] },
        "org",
        "agent",
        [{ ...m, external: { ...m.external, prefix } }],
        [{ name: m.name, scope: m.scope, probe: "bin/check" }],
      );
      const proc = Bun.spawn(["bash", "-c", job.command], {
        cwd: jobDir,
        env: { ...process.env, ...job.envVars, KQ_MODULE_INIT: init, PBS_JOBID: "42.pbs" },
        stderr: "pipe",
        stdout: "pipe",
      });
      expect(await proc.exited).toBe(0);
      expect(JSON.parse(await readFile(join(jobDir, "profile-result.json"), "utf8"))).toMatchObject(
        { prefix, jobId: "42.pbs" },
      );
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  expect(result.profile.kind).toBe("externals");
  expect(result.job.envVars?.KQ_EXTERNAL_PREFIX).toBe("/opt/modules/x");
  expect(() => externalVerification(plan, "org", "agent", [], checks)).toThrow("mapping");
  expect(() =>
    externalVerification(
      { ...plan, externalRoots: ["/opt/module"] },
      "org",
      "agent",
      modules,
      checks,
    ),
  ).toThrow("roots");
  expect(() => ExternalChecks.parse([{ name: "x/1", probe: "bin/../bin/x" }])).toThrow();
});

test("directory approval stays in its site plan; a candidate sample preserves its own expected result", async () => {
  const { grantPlan, NativeAccessInput } = await import("./native-access");
  const { currentNativePlan, trialJob, trialPlan } = await import("./native-trial");
  const { externalVerification } = await import("./native-externals");
  const root = await mkdtemp(join(tmpdir(), "kq-candidate-"));
  try {
    const prefix = join(root, "example");
    const plan: NativeBuild = {
      queueId: "cpu",
      spec: "example@1",
      store: root,
      workRoot: root,
      releaseRoot: root,
      manifest: "a".repeat(64),
      lockDigest: "b".repeat(64),
      modules: [],
      files: ["native-build.py"],
      resources: { cpus: 1, memoryMb: 512 },
      samples: [{ label: "sum", spec: "example@1", program: "bin/sum", args: [], expected: "5" }],
    };
    const grant = NativeAccessInput.parse({
      kind: "directory",
      base: nativeBuildRevision(plan),
      target: root,
    });
    expect(NativeAccessInput.safeParse({ ...grant, target: `${root}/..` }).success).toBe(false);
    await expect(grantPlan({ ...plan, queueId: "other" }, grant, root)).rejects.toThrow("changed");
    const allowed = await grantPlan(plan, grant, root);
    const { profile, job: verification } = externalVerification(
      allowed,
      "org",
      "agent",
      [{ name: "example/1", external: { spec: "example@1", prefix } }],
      [{ name: "example/1", probe: "bin/sum" }],
    );
    const recorded = verification.envVars?.KQ_EXTERNAL_CHECKS;
    const other = { ...allowed, workRoot: join(root, "other") };
    expect(trialPlan(profile, [plan], recorded)).toBeUndefined();
    expect(trialPlan(profile, [other, allowed], recorded)).toBe(allowed);
    expect(trialPlan(profile, [other], recorded)).toBeUndefined();
    for (const missing of [undefined, "invalid", "[]"])
      expect(trialPlan(profile, [allowed], missing)).toBeUndefined();
    expect(currentNativePlan(profile, [allowed], profile.modules, recorded)).toBe(allowed);
    expect(() =>
      currentNativePlan(
        profile,
        [allowed],
        [{ name: "example/1", external: { spec: "example@1", prefix: "/changed" } }],
        recorded,
      ),
    ).toThrow("example/1");

    await mkdir(join(prefix, "bin"), { recursive: true });
    for (const value of ["5", "6"]) {
      await writeFile(join(prefix, "bin/sum"), `#!/bin/sh\necho ${value}\n`, { mode: 0o700 });
      const job = trialJob(crypto.randomUUID(), profile, allowed, prefix, "sum");
      const dir = job.workingDir ?? root;
      await mkdir(dir);
      expect(
        await Bun.spawn(["bash", "-c", job.command], {
          cwd: dir,
          env: { ...process.env, ...job.envVars, PBS_JOBID: "11.pbs" },
        }).exited,
      ).toBe(0);
      expect(JSON.parse(await readFile(join(dir, "sample-result.json"), "utf8"))).toMatchObject({
        passed: value === "5",
        actual: value,
        expected: "5",
        jobId: "11.pbs",
      });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("sample evidence must identify the same Slurm allocation", async () => {
  const { readTrialReceipt } = await import("./native-trial");
  const json = JSON.stringify({
    jobId: "41",
    sample: "sum",
    expected: "5",
    actual: "5",
    passed: true,
  });
  expect(readTrialReceipt(json, "42")).toBeNull();
  expect(readTrialReceipt(json, "41")?.actual).toBe("5");
});
