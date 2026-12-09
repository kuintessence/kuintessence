import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { chmod, lstat, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { loadAgentConfig } from "../config";
import {
  SPACK_WORKER_FAILURE_MESSAGES,
  type SpackAuditProcess,
  SpackProcessNotStartedError,
} from "./audit-process";
import { installWorkerExecution } from "./execution-identity";
import { SPACK_INSTALL_RESULT_PREFIX } from "./install-contract";
import { buildSpackInstallCommand, IsolatedSpackInstallRunner } from "./install-runner";
import { SpackInstallStore } from "./install-store";
import { installMemoryFixture, installRuntime, makeInstallFixture } from "./install-test-fixture";
import { SpackWorkerUncertainError } from "./slurm-process";
import { SpackProcessStoppedError } from "./supervised-process";

const fixtures: Awaited<ReturnType<typeof makeInstallFixture>>[] = [];

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((fixture) => fixture.dispose()));
});

test.each(["offline", "revoked", "unknown-stop"] as const)(
  "running install stops on authority loss and preserves uncertain worker state: %s",
  async (kind) => {
    const f = await fixture();
    let authorizations = 0;
    let started = false;
    let stopped = false;
    const r = runner({
      async run(_command, options) {
        started = true;
        try {
          await delay(10000, undefined, { signal: options.signal });
        } catch {
          if (kind === "unknown-stop") throw new Error("transport lost");
          throw new SpackProcessStoppedError("worker stopped");
        }
        throw new Error("worker outlived authority");
      },
    });
    const operation = installWorkerExecution.run(
      {
        start: async () => {},
        finish: async () => {
          stopped = true;
        },
      },
      () =>
        r.run(
          "install",
          f.prepared,
          {
            ...f.input,
            authorizeInstallation: async (signal) => {
              if (++authorizations === 1) return Date.now() + 200;
              if (kind === "revoked") throw new Error("denied");
              await delay(10000, undefined, { signal });
              throw new Error("unexpected renewal");
            },
          },
          f.site,
          f.path,
        ),
    );
    await expect(operation).rejects.toThrow(
      kind === "revoked" ? "renewal failed" : "authorization expired",
    );
    expect(started).toBe(true);
    expect(stopped).toBe(kind !== "unknown-stop");
    expect(await readdir(join(f.cacheDir, "installs"))).toHaveLength(
      kind === "unknown-stop" ? 1 : 0,
    );
  },
);

async function fixture() {
  const f = await makeInstallFixture();
  fixtures.push(f);
  const store = new SpackInstallStore(f.site.profile.storeRoot);
  await store.initialize();
  const record = await store.withLock(() =>
    store.create({
      manifestDigest: f.input.manifestDigest,
      manifestSize: f.prepared.manifestSize,
      siteProfileDigest: f.site.digest,
      spec: f.input.spec,
      rootHash: "a".repeat(32),
    }),
  );
  return { ...f, path: store.path(record.id) };
}

async function retainedDiagnostic(f: Awaited<ReturnType<typeof fixture>>) {
  const runs = await readdir(join(f.cacheDir, "installs"));
  expect(runs).toHaveLength(1);
  const directory = join(f.cacheDir, "installs", runs[0] ?? "missing");
  const path = join(directory, "diagnostic.json");
  expect((await lstat(path)).mode & 0o777).toBe(0o600);
  const bytes = await readFile(path, "utf8");
  expect(Buffer.byteLength(bytes)).toBeLessThan(100_000);
  expect(bytes).not.toContain(f.input.ticket);
  return { directory, diagnostic: JSON.parse(bytes) };
}

const runtimeDeps = {
  platform: "linux",
  uid: 1000,
  readFile: installMemoryFixture().readFile,
  inspect: async (path: string) => ({
    canonicalPath: path,
    uid: 0,
    mode: path === installRuntime.apptainerPath ? 0o100755 : 0o100444,
    regular: true,
    symlink: false,
    protectedParents: true,
    sha256:
      path === installRuntime.apptainerPath
        ? installRuntime.apptainerSha256
        : installRuntime.sifSha256,
  }),
};

function runner(
  process: SpackAuditProcess,
  options: Partial<ConstructorParameters<typeof IsolatedSpackInstallRunner>[0]> = {},
) {
  return new IsolatedSpackInstallRunner({
    runtime: installRuntime,
    process,
    runtimeDeps,
    runtimeContext: async () => ({ hostNetworkNamespace: "net:[1]", hostPidNamespace: "pid:[2]" }),
    ...options,
  });
}

describe("isolated persistent Spack worker", () => {
  test("partial verification must run through Slurm and bind the interrupted prefix read-only", async () => {
    const f = await fixture();
    let runs = 0;
    const process: SpackAuditProcess = {
      async run(command, options) {
        runs++;
        expect(command).toContain(`${f.path}:${f.path}:ro`);
        expect(
          JSON.parse(await readFile(join(options.cwd, "input/request.json"), "utf8")).action,
        ).toBe("verify-partial");
        return {
          exitCode: 0,
          stdout:
            SPACK_INSTALL_RESULT_PREFIX +
            JSON.stringify({
              ...f.report("verify-partial", f.path),
              installedHashes: [],
              dependencyEvidence: [],
            }),
          stderr: "",
        };
      },
    };
    await expect(
      runner(process).run("verify-partial", f.prepared, f.input, f.site, f.path),
    ).rejects.toThrow("requires Slurm");
    expect(runs).toBe(0);
    const report = await runner(process, { scheduled: true }).run(
      "verify-partial",
      f.prepared,
      f.input,
      f.site,
      f.path,
    );
    expect(report.installedHashes).toEqual([]);
    expect(runs).toBe(1);
  });
  test("Slurm terminal receipt is durable before successful staging is removed", async () => {
    const f = await fixture();
    const store = new SpackInstallStore(f.site.profile.storeRoot);
    await store.withLock(async () => {
      const record = await store.create({
        manifestDigest: f.input.manifestDigest,
        manifestSize: f.prepared.manifestSize,
        siteProfileDigest: f.site.digest,
        spec: f.input.spec,
        rootHash: "a".repeat(32),
      });
      const path = store.path(record.id);
      await runner(
        {
          async run() {
            return {
              exitCode: 0,
              stdout: SPACK_INSTALL_RESULT_PREFIX + JSON.stringify(f.report("install", path)),
              stderr: "",
              slurmTerminal: {
                jobId: "123",
                name: "kq-build-12345678-1234-4123-8123-123456789012",
                binding: "a".repeat(64),
                state: "COMPLETED",
                noRequeue: true,
              },
            };
          },
        },
        { scheduled: true },
      ).run("install", f.prepared, f.input, f.site, path);
      const generations = join(f.site.profile.storeRoot, ".writer-lock/generations");
      const latest = (await readdir(generations)).sort().at(-1);
      if (!latest) throw new Error("Missing writer generation");
      const receipt = JSON.parse(
        await readFile(join(generations, latest, "worker-finished.json"), "utf8"),
      );
      expect(receipt.proof).toMatchObject({
        schedulerJobId: "123",
        schedulerState: "COMPLETED",
        noRequeue: true,
        storePath: path,
        manifestDigest: f.input.manifestDigest,
        siteProfileDigest: f.site.digest,
      });
      expect(receipt.worker.recordId).toBe(record.id);
      expect(await readdir(join(f.cacheDir, "installs"))).toEqual([]);
    }, f.input.operationId);
  });
  test.each([
    { "/proc/meminfo": "MemTotal: 3812352 kB\nMemAvailable: 3000000 kB\nSwapFree: 9999999 kB\n" },
    { "/proc/meminfo": "MemTotal: 8388608 kB\nMemAvailable: 4718591 kB\n" },
    { "/proc/meminfo": "MemTotal: 8388608 kB\n" },
    { "/proc/meminfo": "MemTotal: 8388608 kB\nMemAvailable: NaN kB\n" },
    {
      "/proc/meminfo": "MemTotal: 8388608 kB\nMemAvailable: 6291456 kB\nMemAvailable: 6291456 kB\n",
    },
    { "/proc/meminfo": undefined },
  ])("rejects insufficient or invalid memory before spawn: %j", async (overrides) => {
    const f = await fixture();
    let invoked = false;
    const r = runner(
      {
        async run() {
          invoked = true;
          throw new Error("unexpected spawn");
        },
      },
      {
        runtimeDeps: { ...runtimeDeps, readFile: installMemoryFixture(overrides).readFile },
      },
    );
    await expect(r.run("install", f.prepared, f.input, f.site, f.path)).rejects.toThrow(
      "Managed Spack memory admission",
    );
    expect(invoked).toBe(false);
    expect(await readdir(join(f.cacheDir, "installs"))).toEqual([]);
  });
  test.each(["install", "verify", "load"] as const)(
    "passes configured 1024 MiB through admission and private worker input for %s",
    async (action) => {
      const f = await fixture();
      const config = loadAgentConfig({
        SERVER_GRPC_URL: "http://localhost:3001",
        AGENT_ID: "fixture",
        AGENT_SITE_NAME: "fixture",
        AGENT_SPACK_MANAGED_MEMORY_MIB: "1024",
      });
      let invoked = false;
      const r = runner(
        {
          async run(command, options) {
            invoked = true;
            for (const flag of ["--memory", "--memory-swap"]) {
              expect(command).not.toContain(flag);
            }
            const path = join(options.cwd, "input", "managed-memory.json");
            expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ memoryMib: 1024 });
            expect((await lstat(path)).mode & 0o777).toBe(0o400);
            expect((await lstat(join(options.cwd, "input"))).mode & 0o777).toBe(0o700);
            expect(command).toContain(`${options.cwd}/input:/kq/input:ro`);
            return {
              exitCode: 0,
              stdout: SPACK_INSTALL_RESULT_PREFIX + JSON.stringify(f.report(action, f.path)),
              stderr: "",
            };
          },
        },
        {
          managedMemoryMib: config.AGENT_SPACK_MANAGED_MEMORY_MIB,
          runtimeDeps: {
            ...runtimeDeps,
            readFile: installMemoryFixture({
              "/proc/meminfo": "MemTotal: 3812352 kB\nMemAvailable: 1572864 kB\n",
            }).readFile,
          },
        },
      );
      await r.run(action, f.prepared, f.input, f.site, f.path);
      expect(invoked).toBe(true);
    },
  );
  test.each([0, 1023, 1048577, 1024.5, NaN, Infinity])(
    "rejects invalid runner memory budget %s before spawn",
    async (managedMemoryMib) => {
      const f = await fixture();
      let invoked = false;
      const r = runner(
        {
          async run() {
            invoked = true;
            throw new Error("unexpected spawn");
          },
        },
        { managedMemoryMib },
      );
      await expect(r.run("install", f.prepared, f.input, f.site, f.path)).rejects.toThrow(
        "Invalid managed Spack memory budget",
      );
      expect(invoked).toBe(false);
    },
  );
  test.each(["read-error", "cancel-read"])(
    "does not spawn and cleans staging on %s",
    async (kind) => {
      const f = await fixture();
      const controller = new AbortController();
      let invoked = false;
      const r = runner(
        {
          async run() {
            invoked = true;
            throw new Error("unexpected spawn");
          },
        },
        {
          runtimeDeps: {
            ...runtimeDeps,
            readFile: async (path) => {
              if (kind === "read-error") throw new Error("read failure");
              controller.abort(new Error("memory read cancelled"));
              return installMemoryFixture().readFile(path);
            },
          },
        },
      );
      await expect(
        r.run("install", f.prepared, { ...f.input, signal: controller.signal }, f.site, f.path),
      ).rejects.toThrow(kind === "read-error" ? "metadata" : "memory read cancelled");
      expect(invoked).toBe(false);
      expect(await readdir(join(f.cacheDir, "installs"))).toEqual([]);
    },
  );
  test.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 24 * 60 * 60_000 + 1])(
    "rejects invalid direct runner timeout %s before spawn",
    async (installTimeoutMs) => {
      const f = await fixture();
      let invoked = false;
      const r = runner(
        {
          async run() {
            invoked = true;
            throw new Error("unexpected spawn");
          },
        },
        { installTimeoutMs },
      );
      await expect(r.run("install", f.prepared, f.input, f.site, f.path)).rejects.toThrow(
        "Invalid managed Spack install timeout",
      );
      expect(invoked).toBe(false);
    },
  );
  test.each([
    ["install", undefined, 6 * 60 * 60_000],
    ["install", 24 * 60 * 60_000, 24 * 60 * 60_000],
    ["verify", 24 * 60 * 60_000, 30 * 60_000],
    ["load", 24 * 60 * 60_000, 30 * 60_000],
  ] as const)(
    "%s uses only its remaining budget (%s)",
    async (action, installTimeoutMs, budget) => {
      const f = await fixture();
      let elapsed = 0;
      const now = spyOn(performance, "now").mockImplementation(() => elapsed);
      let invoked = false;
      try {
        const r = runner(
          {
            async run(_command, options) {
              invoked = true;
              expect(options.timeoutMs).toBe(budget - 12_345);
              expect(options.signal?.aborted).toBe(false);
              return {
                exitCode: 0,
                stdout: SPACK_INSTALL_RESULT_PREFIX + JSON.stringify(f.report(action, f.path)),
                stderr: "",
              };
            },
          },
          {
            installTimeoutMs,
            runtimeContext: async () => {
              elapsed = 12_345;
              return { hostNetworkNamespace: "net:[1]", hostPidNamespace: "pid:[2]" };
            },
          },
        );
        await r.run(action, f.prepared, f.input, f.site, f.path);
        expect(invoked).toBe(true);
      } finally {
        now.mockRestore();
      }
    },
  );
  test.each(["expired", "cancelled", "already-cancelled"])(
    "does not spawn when %s",
    async (kind) => {
      const f = await fixture();
      const controller = new AbortController();
      if (kind === "already-cancelled") controller.abort();
      let elapsed = 0;
      const now = spyOn(performance, "now").mockImplementation(() => elapsed);
      let invoked = false;
      try {
        const r = runner(
          {
            async run() {
              invoked = true;
              throw new Error("unexpected spawn");
            },
          },
          {
            installTimeoutMs: 60_000,
            runtimeContext: async () => {
              if (kind === "expired") elapsed = 60_000;
              else controller.abort();
              return { hostNetworkNamespace: "net:[1]", hostPidNamespace: "pid:[2]" };
            },
          },
        );
        await expect(
          r.run("install", f.prepared, { ...f.input, signal: controller.signal }, f.site, f.path),
        ).rejects.toThrow();
        expect(invoked).toBe(false);
      } finally {
        now.mockRestore();
      }
    },
  );
  test.each(["timeout", "cancel"])(
    "propagates %s while retaining staging without positive stop proof",
    async (kind) => {
      const f = await fixture();
      const controller = new AbortController();
      let invoked = false;
      const r = runner(
        {
          async run(_command, options) {
            invoked = true;
            const signal = options.signal;
            if (!signal) throw new Error("Missing signal");
            const stopped = new Promise<never>((_resolve, reject) => {
              signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            });
            if (kind === "cancel") controller.abort();
            return stopped;
          },
        },
        { installTimeoutMs: kind === "timeout" ? 1_000 : undefined },
      );
      await expect(
        r.run("install", f.prepared, { ...f.input, signal: controller.signal }, f.site, f.path),
      ).rejects.toThrow();
      expect(invoked).toBe(true);
      expect(await readdir(join(f.cacheDir, "installs"))).toHaveLength(1);
    },
  );
  test.each(["install", "verify", "load"] as const)(
    "binds only one exact persistent prefix for %s with private inputs and fixed env",
    async (action) => {
      const f = await fixture();
      let invoked = false;
      const r = runner({
        async run(command, options) {
          invoked = true;
          const binds = command.flatMap((value, index) =>
            value === "--bind" ? [command[index + 1]] : [],
          );
          expect(binds).toEqual([
            `${options.cwd}/input:/kq/input:ro`,
            "/sys/fs/cgroup:/sys/fs/cgroup:ro",
            `${f.path}:${f.path}:${action === "install" ? "rw" : "ro"}`,
          ]);
          expect(command).toContain("bind-paths,hostfs,cwd,home,sys");
          for (const [flag, expected] of [
            ["--network", "none"],
            ["--security", "no-new-privs"],
          ]) {
            expect(
              command.flatMap((value, index) => (value === flag ? [command[index + 1]] : [])),
            ).toEqual([expected]);
          }
          expect(command.filter((argument) => argument === "--underlay")).toHaveLength(1);
          expect(command.indexOf("--underlay")).toBeLessThan(
            command.indexOf(installRuntime.sifPath),
          );
          expect(command).not.toContain("--writable-tmpfs");
          expect(command).not.toContain("--writable");
          expect(command).not.toContain("--overlay");
          expect(command).not.toContain("--workdir");
          expect(
            command.flatMap((value, index) => (value === "--scratch" ? [command[index + 1]] : [])),
          ).toEqual(["/kq/work"]);
          expect(command.slice(-4)).toEqual([
            installRuntime.sifPath,
            "/opt/spack/bin/spack",
            "python",
            "/kq/input/install_worker.py",
          ]);
          expect(command.join(" ")).not.toContain(f.input.ticket);
          expect(Object.keys(options.env).sort()).toEqual([
            "DBUS_SESSION_BUS_ADDRESS",
            "HOME",
            "LANG",
            "LC_ALL",
            "PATH",
            "XDG_RUNTIME_DIR",
          ]);
          const inputs = join(options.cwd, "input");
          expect(JSON.parse(await readFile(join(inputs, "managed-memory.json"), "utf8"))).toEqual({
            memoryMib: 4096,
          });
          expect(JSON.parse(await readFile(join(inputs, "request.json"), "utf8"))).toEqual({
            version: 1,
            action,
            manifestDigest: f.input.manifestDigest,
            siteProfileDigest: f.site.digest,
            storePath: f.path,
            siteProfile: f.site.profile,
          });
          expect(await readFile(join(inputs, "site-profile.json"))).toEqual(
            Buffer.from(f.site.bytes),
          );
          expect((await readdir(join(inputs, "blobs"))).sort()).toEqual(
            f.prepared.blobs.map((ref) => ref.digest.slice(7)).sort(),
          );
          const report = f.report(action, f.path);
          return {
            exitCode: 0,
            stdout: `${SPACK_INSTALL_RESULT_PREFIX}${JSON.stringify(report)}\n`,
            stderr: "",
          };
        },
      });
      expect(await r.run(action, f.prepared, f.input, f.site, f.path)).toEqual(
        f.report(action, f.path),
      );
      expect(invoked).toBe(true);
      expect(await readdir(join(f.cacheDir, "installs"))).toEqual([]);
    },
  );
  test.each([
    { manifestDigest: `sha256:${"f".repeat(64)}` },
    { siteProfileDigest: `sha256:${"f".repeat(64)}` },
    { action: "install" },
    { storePath: "/srv/another/store" },
    { prefix: "/kq/work/hello" },
    { installedHashes: ["b".repeat(32)] },
    { installedHashes: ["a".repeat(32), "b".repeat(32)] },
    { unknown: true },
  ])("rejects forged report %j before publication", async (changed) => {
    const f = await fixture();
    const r = runner({
      async run() {
        return {
          exitCode: 0,
          stdout:
            SPACK_INSTALL_RESULT_PREFIX +
            JSON.stringify({ ...f.report("verify", f.path), ...changed }),
          stderr: "",
        };
      },
    });
    await expect(r.run("verify", f.prepared, f.input, f.site, f.path)).rejects.toThrow();
    await retainedDiagnostic(f);
  });
  test.each(["exit", "no-report", "throw", "cancel"] as const)(
    "retains private staging on %s without exposing worker output",
    async (kind) => {
      const f = await fixture();
      const controller = new AbortController();
      const r = runner({
        async run() {
          if (kind === "throw") throw new Error("fixture transport");
          if (kind === "cancel") controller.abort();
          return {
            exitCode: kind === "exit" ? 1 : 0,
            stdout:
              kind === "no-report"
                ? "private upstream text"
                : SPACK_INSTALL_RESULT_PREFIX + JSON.stringify(f.report("verify", f.path)),
            stderr: "private upstream text",
          };
        },
      });
      await expect(
        r.run("verify", f.prepared, { ...f.input, signal: controller.signal }, f.site, f.path),
      ).rejects.toThrow();
      if (kind === "throw") {
        const runs = await readdir(join(f.cacheDir, "installs"));
        expect(runs).toHaveLength(1);
        expect(await readdir(join(f.cacheDir, "installs", runs[0] ?? "missing"))).not.toContain(
          "diagnostic.json",
        );
      } else await retainedDiagnostic(f);
    },
  );
  test.each([
    { reason: "out-of-memory", state: "OUT_OF_MEMORY", code: "0:9" },
    { reason: "killed", state: "FAILED", code: "137:0" },
  ] as const)(
    "finishes the stopped worker before reporting safe %s diagnostics",
    async ({ reason, state, code }) => {
      const f = await fixture();
      const events: string[] = [];
      const scheduler = { state, exitCode: code };
      const r = runner({
        async run() {
          events.push("spawn");
          return {
            exitCode: 1,
            stdout: "",
            stderr: "private resource detail /secret",
            terminationReason: reason,
            scheduler,
          };
        },
      });
      await expect(
        installWorkerExecution.run(
          {
            start: async () => {
              events.push("start");
            },
            finish: async () => {
              events.push("finish");
            },
          },
          () => r.run("install", f.prepared, f.input, f.site, f.path),
        ),
      ).rejects.toThrow(SPACK_WORKER_FAILURE_MESSAGES[reason]);
      expect(events).toEqual(["start", "spawn", "finish"]);
      const { diagnostic } = await retainedDiagnostic(f);
      expect(diagnostic.exitCode).toBe(1);
      expect(diagnostic.terminationReason).toBe(reason);
      expect(diagnostic.scheduler).toEqual(scheduler);
    },
  );
  test("does not infer a resource failure from arbitrary stderr", async () => {
    const f = await fixture();
    const r = runner({
      async run() {
        return { exitCode: 1, stdout: "", stderr: "OUT_OF_MEMORY killed 137 /private" };
      },
    });
    await expect(r.run("install", f.prepared, f.input, f.site, f.path)).rejects.toThrow(
      /^Managed Spack worker did not complete successfully$/,
    );
    expect((await retainedDiagnostic(f)).diagnostic.terminationReason).toBeUndefined();
  });
  test("preserves failed scheduler logs and bounds private report diagnostics", async () => {
    const f = await fixture();
    const stderr = `private worker detail${"\u0000".repeat(20_000)}`;
    const r = runner({
      async run(_command, options) {
        await writeFile(join(options.cwd, "slurm.stderr"), stderr, { mode: 0o600 });
        return { exitCode: 1, stdout: "", stderr };
      },
    });
    await expect(r.run("install", f.prepared, f.input, f.site, f.path)).rejects.toThrow(
      /^Managed Spack worker did not complete successfully$/,
    );
    const { directory, diagnostic } = await retainedDiagnostic(f);
    expect(diagnostic.phase).toBe("report");
    expect(diagnostic.exitCode).toBe(1);
    expect(diagnostic.stderrBytes).toBe(Buffer.byteLength(stderr));
    expect(diagnostic.stderr).toBe(stderr.slice(0, 8192));
    expect(await readFile(join(directory, "slurm.stderr"), "utf8")).toBe(stderr);
  });
  test("retains process rejection without copying arbitrary exception text", async () => {
    const f = await fixture();
    const failure = new Error("private transport credentials");
    const r = runner({
      async run() {
        throw failure;
      },
    });
    await expect(r.run("install", f.prepared, f.input, f.site, f.path)).rejects.toBe(failure);
    const runs = await readdir(join(f.cacheDir, "installs"));
    expect(runs).toHaveLength(1);
    expect(await readdir(join(f.cacheDir, "installs", runs[0] ?? "missing"))).not.toContain(
      "diagnostic.json",
    );
  });
  test("leaves an uncertain worker directory untouched", async () => {
    const f = await fixture();
    const failure = new SpackWorkerUncertainError("fixture worker status uncertain");
    const r = runner({
      async run(_command, options) {
        await writeFile(join(options.cwd, "worker-journal.json"), "fixture journal");
        throw failure;
      },
    });
    await expect(r.run("install", f.prepared, f.input, f.site, f.path)).rejects.toBe(failure);
    const runs = await readdir(join(f.cacheDir, "installs"));
    expect(runs).toHaveLength(1);
    const directory = join(f.cacheDir, "installs", runs[0] ?? "missing");
    expect((await readdir(directory)).sort()).toEqual(["input", "worker-journal.json"]);
    expect(await readFile(join(directory, "worker-journal.json"), "utf8")).toBe("fixture journal");
  });
  test("refuses replaced source bytes and a symlinked output prefix before starting a worker", async () => {
    const f = await fixture();
    let invoked = false;
    const r = runner({
      async run() {
        invoked = true;
        throw new Error("unexpected");
      },
    });
    const blob = f.prepared.blobs.find(
      (value) => value.digest === f.prepared.manifest.sources[0]?.blob.digest,
    );
    if (!blob) throw new Error("Missing source fixture");
    await chmod(blob.path, 0o600);
    await writeFile(blob.path, "tampered");
    await expect(r.run("install", f.prepared, f.input, f.site, f.path)).rejects.toThrow();
    expect(invoked).toBe(false);
    const g = await fixture();
    await rm(g.path, { recursive: true });
    const outside = join(g.root, "outside");
    await mkdir(outside);
    await symlink(outside, g.path);
    await expect(r.run("install", g.prepared, g.input, g.site, g.path)).rejects.toThrow();
    expect(invoked).toBe(false);
  });
  test("cannot bind store parents, siblings, traversal, arbitrary UUIDs or system paths", async () => {
    const f = await fixture();
    for (const path of [
      f.site.profile.storeRoot,
      "/etc",
      `${f.path}/..`,
      `${f.path}:rw`,
      `${f.site.profile.storeRoot}/releases/not-a-uuid`,
    ]) {
      expect(() =>
        buildSpackInstallCommand(
          installRuntime,
          "/srv/kq/input",
          f.input.manifestDigest,
          f.site.profile,
          path,
          "install",
        ),
      ).toThrow();
    }
  });

  test.each(["install", "verify", "load"] as const)(
    "passes configured 1024 MiB through admission, command and private worker input for %s",
    async (action) => {
      const f = await fixture();
      const config = loadAgentConfig({
        SERVER_GRPC_URL: "http://localhost:3001",
        AGENT_ID: "fixture",
        AGENT_SITE_NAME: "fixture",
        AGENT_SPACK_MANAGED_MEMORY_MIB: "1024",
      });
      let invoked = false;
      const r = runner(
        {
          async run(command, options) {
            invoked = true;
            for (const flag of ["--memory", "--memory-swap"]) {
              expect(command).not.toContain(flag);
            }
            const path = join(options.cwd, "input", "managed-memory.json");
            expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ memoryMib: 1024 });
            expect((await lstat(path)).mode & 0o777).toBe(0o400);
            expect((await lstat(join(options.cwd, "input"))).mode & 0o777).toBe(0o700);
            expect(command).toContain(`${options.cwd}/input:/kq/input:ro`);
            return {
              exitCode: 0,
              stdout: SPACK_INSTALL_RESULT_PREFIX + JSON.stringify(f.report(action, f.path)),
              stderr: "",
            };
          },
        },
        {
          managedMemoryMib: config.AGENT_SPACK_MANAGED_MEMORY_MIB,
          runtimeDeps: {
            ...runtimeDeps,
            readFile: installMemoryFixture({
              "/proc/meminfo": "MemTotal: 3812352 kB\nMemAvailable: 1572864 kB\n",
            }).readFile,
          },
        },
      );
      await r.run(action, f.prepared, f.input, f.site, f.path);
      expect(invoked).toBe(true);
    },
  );

  test.each(["timeout", "cancel"])(
    "propagates %s to the running transport and retains staging",
    async (kind) => {
      const f = await fixture();
      const controller = new AbortController();
      let invoked = false;
      const r = runner(
        {
          async run(_command, options) {
            invoked = true;
            const signal = options.signal;
            if (!signal) throw new Error("Missing signal");
            const stopped = new Promise<never>((_resolve, reject) => {
              signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            });
            if (kind === "cancel") controller.abort();
            return stopped;
          },
        },
        { installTimeoutMs: kind === "timeout" ? 1_000 : undefined },
      );
      await expect(
        r.run("install", f.prepared, { ...f.input, signal: controller.signal }, f.site, f.path),
      ).rejects.toThrow();
      expect(invoked).toBe(true);
      expect(await readdir(join(f.cacheDir, "installs"))).toHaveLength(1);
    },
  );
});

test.each([SpackProcessNotStartedError, SpackProcessStoppedError, Error])(
  "worker lifecycle distinguishes stop evidence: %s",
  async (Failure) => {
    const provenStopped = Failure !== Error;
    const f = await fixture();
    const events: string[] = [];
    const r = runner({
      async run() {
        events.push("spawn");
        throw new Failure("fixture process failure");
      },
    });
    await expect(
      installWorkerExecution.run(
        {
          start: async () => {
            events.push("persist");
          },
          finish: async () => {
            events.push("stopped");
          },
        },
        () => r.run("install", f.prepared, f.input, f.site, f.path),
      ),
    ).rejects.toThrow("fixture");
    expect(events).toEqual(provenStopped ? ["persist", "spawn", "stopped"] : ["persist", "spawn"]);
    expect(await readdir(join(f.cacheDir, "installs"))).toHaveLength(provenStopped ? 0 : 1);
  },
);

test.each(["granted", "denied", "expired", "invalid"] as const)(
  "installation worker obeys fresh authority after preparation: %s",
  async (decision) => {
    const f = await fixture();
    let authorized = false;
    let started = false;
    const r = runner({
      async run() {
        expect(authorized).toBe(true);
        started = true;
        return {
          exitCode: 0,
          stdout: SPACK_INSTALL_RESULT_PREFIX + JSON.stringify(f.report("install", f.path)),
          stderr: "",
        };
      },
    });
    const input = {
      ...f.input,
      authorizeInstallation: async () => {
        authorized = true;
        if (decision === "denied") throw new Error("authorization denied");
        if (decision === "invalid") return Number.NaN;
        return Date.now() + (decision === "expired" ? -1 : 10_000);
      },
    };
    const operation = r.run("install", f.prepared, input, f.site, f.path);
    if (decision === "granted") await operation;
    else
      await expect(operation).rejects.toThrow(
        decision === "expired"
          ? "SPACK_AUTHORIZATION_PENDING"
          : decision === "invalid"
            ? "Invalid federation installation grant expiry"
            : "authorization denied",
      );
    expect(authorized).toBe(true);
    expect(started).toBe(decision === "granted");
    expect(await readdir(join(f.cacheDir, "installs"))).toEqual([]);
  },
);

test.each([true, false])(
  "worker lifecycle distinguishes proven spawn failure: %s",
  async (neverStarted) => {
    const f = await fixture();
    const events: string[] = [];
    const r = runner({
      async run() {
        events.push("spawn");
        throw neverStarted
          ? new SpackProcessNotStartedError("fixture")
          : new Error("fixture uncertain worker");
      },
    });
    await expect(
      installWorkerExecution.run(
        {
          start: async () => {
            events.push("persist");
          },
          finish: async () => {
            events.push("stopped");
          },
        },
        () => r.run("install", f.prepared, f.input, f.site, f.path),
      ),
    ).rejects.toThrow("fixture");
    expect(events).toEqual(neverStarted ? ["persist", "spawn", "stopped"] : ["persist", "spawn"]);
  },
);
