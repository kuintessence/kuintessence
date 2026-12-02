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
json.dump({"jobId":os.environ["SLURM_JOB_ID"],"lockSha256":"${hash(lock)}"},open("result.json","w"))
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
  const run = async (p: NativeBuild) => {
    const job = nativeBuildJob(p, manifest, []);
    const cwd = job.workingDir ?? "";
    await mkdir(cwd);
    const proc = Bun.spawn(["bash", "-c", job.command], {
      cwd,
      env: { ...process.env, ...job.envVars, SLURM_JOB_ID: "123" },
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
    const dir = join(root, plan.manifest);
    await mkdir(dir);
    await writeFile(join(dir, "native-build.py"), worker);
    const good = await run(plan);
    expect(good.exit).toBe(0);
    expect(JSON.parse(await readFile(join(good.cwd, "result.json"), "utf8")).jobId).toBe("123");
    expect((await run({ ...plan, lockDigest: hash("wrong") })).exit).not.toBe(0);
    await writeFile(join(dir, "native-build.py"), "raise SystemExit(0)");
    expect((await run(plan)).exit).not.toBe(0);
    expect(() => nativeBuildJob({ ...plan, modules: [{ name: "site/1" }] }, manifest, [])).toThrow(
      "Module configuration",
    );
    expect(() => nativeBuildJob(plan, Buffer.from("{}"), [])).toThrow("digest mismatch");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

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
