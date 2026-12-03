import { expect, test } from "bun:test";
import {
  agentModuleInventories,
  agents,
  computeCenters,
  computeClusterAgents,
  computeClusters,
  createPgDb,
  orgs,
} from "@kuintessence/db";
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

test("first scan coalesces and preserves absent modules and external mappings", async () => {
  const db = createPgDb(process.env.DATABASE_URL ?? "postgres://kq:kq@localhost:5432/kuintessence");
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
  const service = new ModuleScanService(
    db,
    {
      onlineAgentIds: () => [id],
      moduleScanCapability: () => "available",
      pushShellExec: (_, requestId, command) => {
        calls++;
        setTimeout(
          () =>
            replies.resolve(
              requestId,
              {
                stdout: command.includes("KQ_PROBES")
                  ? "{}"
                  : command.includes("module show")
                    ? command.includes("module load 'intel/1'")
                      ? "setenv ZLIB_ROOT /site/intel"
                      : "setenv ZLIB_ROOT /site/gcc"
                    : "gcc/1\nzlib/1\n\nKQ_MODULE_LIST_COMPLETE\n",
                stderr: "",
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
      schedulerType: "slurm",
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
      error: "Module command failed",
      names: ["gcc/1", "zlib/1"],
    });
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
});

test("module show hints recognize Tcl and Lmod without exposing unrelated environment values", async () => {
  const { modulePrefixHints } = await import("./module-scan");
  expect(
    modulePrefixHints(
      'setenv TOOL_ROOT /opt/tool\nprepend_path("LD_LIBRARY_PATH","/apps/lib64")\nsetenv SECRET /private/path\nsetenv UNTRUSTED_HOME /etc/../etc',
    ),
  ).toEqual([
    { prefix: "/opt/tool", evidence: "TOOL_ROOT" },
    { prefix: "/apps", evidence: "LD_LIBRARY_PATH" },
  ]);
});
