import { expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  agentModuleInventories,
  agentModuleScans,
  agents,
  computeCenters,
  computeClusterAgents,
  computeClusters,
  createPgDb,
  orgs,
} from "@kuintessence/db";
import { testDatabaseUrl } from "@kuintessence/db/testing";
import { hpcSchedulers } from "@kuintessence/shared";
import { eq } from "drizzle-orm";
import { layerCommand, ModuleScanService, moduleScanCommand, scannedNames } from "./module-scan";
import { ShellExecRegistry } from "./shell-exec-registry";

test("scan requires a complete name-only listing and literal module identifiers", () => {
  expect(scannedNames("gcc/1\n\nKQ_MODULE_LIST_COMPLETE\n")).toEqual(["gcc/1"]);
  expect(() => scannedNames("gcc/1")).toThrow();
  expect(() => scannedNames("zlib/1\tzlib@1\t/site\n\nKQ_MODULE_LIST_COMPLETE\n")).toThrow();
  expect(() => moduleScanCommand(["-t"])).toThrow();
  expect(moduleScanCommand(["gcc/1"])).toContain("module load 'gcc/1'");
});

test("scan uses the configured init even when the login shell defines module", async () => {
  const dir = await mkdtemp(join(tmpdir(), "module scan "));
  try {
    const init = join(dir, "site init");
    const run = (scope: string[] = []) =>
      Bun.spawnSync(["bash", "-c", `module() { echo wrong; };\n${moduleScanCommand(scope)}`], {
        env: { PATH: "/usr/bin:/bin", KQ_MODULE_INIT: init },
      });
    expect(run().exitCode).not.toBe(0);
    expect(run().stderr.toString()).toContain("KQ_MODULE_INIT_FAILED");
    await writeFile(init, 'echo "loading modules"; module() { test "$1" != load && echo gcc/1; }');
    const result = run();
    expect(result.exitCode).toBe(0);
    expect(scannedNames(result.stdout.toString())).toEqual(["gcc/1"]);
    expect(run(["missing"]).stderr.toString()).toContain("KQ_MODULE_SCOPE_FAILED");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("layer inspection reports Tcl and Lua child paths, leaf modules and failed inspections", async () => {
  const names = ["toolchain/1", "mpi/1", "application/1", "broken/1"];
  const script = `module() { case "$2" in
    toolchain/1) echo 'prepend-path MODULEPATH /opt/children';;
    mpi/1) echo 'prepend_path("MODULEPATH", "/opt/mpi")';;
    application/1) echo 'prepend-path PATH /opt/bin';;
    *) return 1;;
  esac; }`;
  const proc = Bun.spawn(["bash", "-c", `${script}\n${layerCommand([], names)}`], {
    stdout: "pipe",
  });
  expect(await new Response(proc.stdout).text()).toBe(
    "layer\ttoolchain/1\nlayer\tmpi/1\nleaf\tapplication/1\nerror\tbroken/1\n",
  );
  expect(await proc.exited).toBe(0);
  expect(() => layerCommand([], ["-invalid"])).toThrow();
});

test.each(hpcSchedulers)("%s scans coalesce and preserve module mappings", testScan);

async function testScan(schedulerType: (typeof hpcSchedulers)[number]) {
  const db = createPgDb(testDatabaseUrl());
  const org = crypto.randomUUID(),
    id = crypto.randomUUID(),
    center = crypto.randomUUID(),
    cluster = crypto.randomUUID();
  const scope = {
    orgIds: [org],
    isPlatformWide: false,
    activeOrganizationId: org,
    principal: { sub: org, role: "org_admin" },
  };
  const replies = new ShellExecRegistry();
  let calls = 0;
  let broken = false;
  let hold: ((requestId: string) => void) | undefined;
  const service = new ModuleScanService(
    db,
    {
      onlineAgentIds: () => [id],
      moduleScanCapability: () => "available",
      pushShellExec: (_, requestId, command) => {
        calls++;
        if (hold) {
          hold(requestId);
          hold = undefined;
          return true;
        }
        setTimeout(
          () =>
            replies.resolve(
              requestId,
              {
                stdout:
                  `Login welcome\nKQ_MODULE_OUTPUT_${requestId}\n` +
                  (command.includes("KQ_PROBES")
                    ? "{}"
                    : command.includes("module show")
                      ? command.includes("module load 'intel/1'")
                        ? "setenv ZLIB_ROOT /site/intel"
                        : "setenv ZLIB_ROOT /site/gcc"
                      : "gcc/1\nzlib/1\n\nKQ_MODULE_LIST_COMPLETE\n"),
                stderr: broken ? "KQ_MODULE_UNAVAILABLE\n" : "",
                error: "",
                exitCode: broken ? 1 : 0,
              },
              id,
            ),
          10,
        );
        return true;
      },
    },
    replies,
  );
  const old = [
    { name: "old" },
    { name: "zlib/1", external: { spec: "zlib@1", prefix: "/site/zlib" } },
  ];
  try {
    await db.insert(orgs).values({ id: org, name: org });
    await db.insert(agents).values({
      agentId: id,
      providerOrgId: org,
      siteName: id,
      status: "online",
      schedulerType,
      schedulerVersion: "1",
    });
    await db.insert(computeCenters).values({
      id: center,
      orgId: org,
      metadata: {
        name: center,
        country: "Test",
        province: "",
        city: "",
        status: "unknown",
        latitude: null,
        longitude: null,
      },
    });
    await db.insert(computeClusters).values({
      id: cluster,
      centerId: center,
      metadata: {
        name: cluster,
        applications: [],
        status: "unknown",
        computeTypes: [],
        storageTypes: [],
        storageBytes: null,
        cpuCores: null,
      },
    });
    await db.insert(computeClusterAgents).values({ agentId: id, clusterId: cluster });
    await db
      .insert(agentModuleInventories)
      .values({ agentId: id, providerOrgId: org, revision: 1, modules: old });
    await Promise.all([service.tick(), service.tick()]);
    expect(calls).toBe(1);
    expect((await service.control(scope, id)).observations[0]?.names).toEqual(["gcc/1", "zlib/1"]);
    expect(
      (
        await db.select().from(agentModuleInventories).where(eq(agentModuleInventories.agentId, id))
      )[0]?.modules,
    ).toEqual([...old, { name: "gcc/1" }]);
    await service.control(scope, id, "schedule", undefined, {
      revision: 0,
      intervalHours: 24,
      scopes: [["intel/1"]],
    });
    await service.tick();
    await expect(service.inspect(scope, id, "zlib/1")).rejects.toMatchObject({ statusCode: 409 });
    expect((await service.inspect(scope, id, "zlib/1", ["intel/1"])).hints[0]?.prefix).toBe(
      "/site/intel",
    );
    expect((await service.inspect(scope, id, "zlib/1", [])).hints[0]?.prefix).toBe("/site/gcc");
    broken = true;
    await service.control(scope, id, "request");
    await service.tick();
    expect((await service.control(scope, id)).observations[0]).toMatchObject({
      error: null,
      unavailable: true,
      names: ["gcc/1", "zlib/1"],
    });
    await expect(service.inspect(scope, id, "zlib/1", [])).rejects.toMatchObject({
      statusCode: 409,
    });
    broken = false;
    await service.control(scope, id, "request");
    const delayed = Promise.withResolvers<string>();
    hold = delayed.resolve;
    const oldRun = service.tick();
    const delayedId = await delayed.promise;
    await db
      .update(agentModuleScans)
      .set({ leaseUntil: new Date(0) })
      .where(eq(agentModuleScans.agentId, id));
    const edited = await service.control(scope, id, "schedule", undefined, {
      revision: 1,
      intervalHours: 0,
      scopes: [],
    });
    expect(edited.observations.map((o) => o.scope)).toEqual([[]]);
    replies.resolve(
      delayedId,
      {
        stdout: `\nKQ_MODULE_OUTPUT_${delayedId}\nobsolete/1\n\nKQ_MODULE_LIST_COMPLETE\n`,
        stderr: "",
        error: "",
        exitCode: 0,
      },
      id,
    );
    await oldRun;
    expect(await service.control(scope, id)).toMatchObject({
      pending: true,
      lastAttempt: edited.lastAttempt,
      scopes: [],
    });
    await service.tick();
    expect((await service.control(scope, id)).pending).toBe(false);
    const [saved] = await db
      .select()
      .from(agentModuleInventories)
      .where(eq(agentModuleInventories.agentId, id));
    expect(saved?.modules.some((m) => m.name === "obsolete/1")).toBe(false);
    await expect(
      service.control({ ...scope, activeOrganizationId: crypto.randomUUID() }, id),
    ).rejects.toMatchObject({ statusCode: 403 });
  } finally {
    await db.delete(agents).where(eq(agents.agentId, id));
    await db.delete(computeClusters).where(eq(computeClusters.id, cluster));
    await db.delete(computeCenters).where(eq(computeCenters.id, center));
    await db.delete(orgs).where(eq(orgs.id, org));
    await db.$client.end();
  }
}

test("module show hints recognize Tcl and Lmod without exposing unrelated environment values", async () => {
  const { modulePrefixHints } = await import("./module-scan");
  expect(
    modulePrefixHints(
      'setenv TOOL_ROOT /opt/tool\nprepend_path("LD_LIBRARY_PATH","/apps/lib64")\nappend_path("PATH", "/apps/tool/bin")\nprepend-path PATH /opt/withoutbin\nsetenv SECRET /private/path\nsetenv UNTRUSTED_HOME /etc/../etc',
    ),
  ).toEqual([
    { prefix: "/opt/tool", evidence: "TOOL_ROOT" },
    { prefix: "/apps", evidence: "LD_LIBRARY_PATH" },
    { prefix: "/apps/tool", evidence: "PATH" },
  ]);
});

test("external probe candidates are usable files within the prefix and fit the request", async () => {
  const root = await mkdtemp(join(tmpdir(), "kq-probes-"));
  try {
    const bin = join(root, "bin");
    await mkdir(bin);
    await mkdir(join(root, "lib"));
    await writeFile(join(root, "lib/libok.so.1"), "");
    for (const name of ["ok", "notes", "x".repeat(198)]) {
      await writeFile(join(bin, name), "", { mode: 0o600 });
      if (name !== "notes") await chmod(join(bin, name), 0o700);
    }
    await symlink("/bin/true", join(bin, "outside"));
    const proc = Bun.spawn(["python3", "-I", join(import.meta.dir, "module-probes.py"), root], {
      stdout: "pipe",
    });
    expect(await new Response(proc.stdout).json()).toEqual({
      [root]: ["bin/ok", "lib/libok.so.1"],
    });
    expect(await proc.exited).toBe(0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
