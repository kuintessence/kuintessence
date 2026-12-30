import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, open, rename, rm, unlink } from "node:fs/promises";
import { dirname, isAbsolute, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { type DataDeliveryBinding, sameDataDeliveryIntent } from "@kuintessence/proto";
import type { Spawner } from "../adapters/base";
import type { AgentDataRoots } from "./local-data-security";

export interface TrustedReadonlyMountDriver {
  readonly trusted: true;
  mountReadonly(sourcePath: string, targetPath: string): Promise<void>;
  unmount(targetPath: string): Promise<void>;
}

export class LinuxBindReadonlyMountDriver implements TrustedReadonlyMountDriver {
  readonly trusted = true as const;

  constructor(private readonly spawner: Spawner) {}

  async mountReadonly(sourcePath: string, targetPath: string): Promise<void> {
    await runChecked(this.spawner, ["mount", "--bind", sourcePath, targetPath], "bind mount");
    try {
      await runChecked(
        this.spawner,
        ["mount", "-o", "remount,bind,ro", targetPath],
        "readonly bind remount",
      );
    } catch (error) {
      await this.unmount(targetPath).catch(() => undefined);
      throw error;
    }
  }

  async unmount(targetPath: string): Promise<void> {
    try {
      await runChecked(this.spawner, ["umount", targetPath], "bind unmount");
    } catch (error) {
      const state = await this.spawner.run(["mountpoint", "-q", "--", targetPath], {
        timeoutMs: 10_000,
      });
      // util-linux mountpoint uses 32 only for a path that is not a mount point.
      if (state.exitCode !== 32) throw error;
    }
  }
}

export interface PreparedDataDelivery {
  bindingId: string;
  targetPath: string;
  method: "object-download" | "stage-copy" | "readonly-mount";
  protectedPath: boolean;
}

type ObjectDownload = (url: string, init: RequestInit) => Promise<Response>;

export interface DataDeliveryExecutorOptions {
  roots: AgentDataRoots;
  readonlyMountDriver?: TrustedReadonlyMountDriver;
  fetchImpl?: ObjectDownload;
  now?: () => number;
}

export interface DataDeliveryPrepareOptions {
  beforeSideEffect?: (delivery: PreparedDataDelivery) => Promise<void>;
  renew?: (binding: DataDeliveryBinding) => Promise<DataDeliveryBinding>;
  signal?: AbortSignal;
}

/**
 * Materializes immutable Data Market bindings below an Agent-owned job root.
 * It deliberately accepts only Server-resolved wire bindings; user paths never
 * become filesystem paths without both root and relative-path validation.
 */
export class DataDeliveryExecutor {
  private readonly fetchImpl: ObjectDownload;
  private readonly preparedMounts = new Map<
    string,
    { jobRoot: string; items: PreparedDataDelivery[] }
  >();
  private readonly now: () => number;

  constructor(private readonly options: DataDeliveryExecutorOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
  }

  async prepare(
    jobId: string,
    bindings: readonly DataDeliveryBinding[],
    options: DataDeliveryPrepareOptions = {},
  ): Promise<PreparedDataDelivery[]> {
    options.signal?.throwIfAborted();
    const jobRoot = await this.options.roots.prepareJobRoot(jobId);
    const prepared: PreparedDataDelivery[] = [];
    try {
      for (const binding of bindings) {
        const current = await this.currentBinding(binding, options);
        await this.prepareOne(jobRoot, current, options, prepared);
      }
      const previous = this.preparedMounts.get(jobId);
      this.preparedMounts.set(jobId, {
        jobRoot,
        items: [...(previous?.items ?? []), ...prepared],
      });
      return prepared;
    } catch (error) {
      try {
        await this.releasePrepared(jobRoot, prepared);
      } catch (cleanupError) {
        const previous = this.preparedMounts.get(jobId);
        this.preparedMounts.set(jobId, {
          jobRoot,
          items: [...(previous?.items ?? []), ...prepared],
        });
        throw new AggregateError([error, cleanupError], "Data preparation and cleanup failed");
      }
      throw error;
    }
  }

  async release(jobId: string): Promise<void> {
    const prepared = this.preparedMounts.get(jobId);
    if (prepared) {
      await this.releasePrepared(prepared.jobRoot, prepared.items);
      this.preparedMounts.delete(jobId);
    }
  }

  async recover(
    jobId: string,
    protectedDeliveries: readonly PreparedDataDelivery[],
  ): Promise<void> {
    const jobRoot = await this.options.roots.prepareJobRoot(jobId);
    const recovered: PreparedDataDelivery[] = [];
    for (const delivery of protectedDeliveries) {
      assertInside(jobRoot, delivery.targetPath, "Persisted protected data path");
      recovered.push({ ...delivery, protectedPath: true });
    }
    if (recovered.length > 0) this.preparedMounts.set(jobId, { jobRoot, items: recovered });
  }

  private async prepareOne(
    jobRoot: string,
    binding: DataDeliveryBinding,
    options: DataDeliveryPrepareOptions,
    prepared: PreparedDataDelivery[],
  ): Promise<void> {
    const method = deliveryMethod(binding);
    const stageRoot =
      method === "object-download" && binding.stagePath === "."
        ? jobRoot
        : resolveTarget(jobRoot, binding.stagePath);
    if (!binding.bindingId || !binding.versionId || !binding.manifestDigest) {
      throw new Error("Data delivery binding is missing immutable identifiers");
    }
    this.assertLeaseValid(binding);
    if (binding.selectedEntries.length === 0)
      throw new Error("Data delivery binding has no manifest entries");
    if (method === "object-download") {
      if (binding.managedRootId || binding.relativePath) {
        throw new Error("Object data delivery must not contain CP-local path fields");
      }
      for (const original of binding.selectedEntries) {
        let entry = original;
        if (!entry.objectDownloadUrl) {
          throw new Error("Object data delivery entry is missing a presigned URL");
        }
        const target = resolveTarget(stageRoot, entry.path);
        const cleanup: PreparedDataDelivery = {
          bindingId: binding.bindingId,
          targetPath: target,
          method,
          protectedPath: binding.restricted,
        };
        await options.beforeSideEffect?.(cleanup);
        binding = await this.currentBinding(binding, options);
        const renewedEntry = binding.selectedEntries.find((item) => item.path === original.path);
        if (!renewedEntry) throw new Error("Renewed data delivery is missing its entry");
        entry = renewedEntry;
        await downloadVerified(
          this.fetchImpl,
          entry.objectDownloadUrl,
          target,
          entry.sha256,
          entry.sizeBytes,
          options.signal,
        );
        prepared.push(cleanup);
        binding = await this.currentBinding(binding, options);
      }
      return;
    }
    if (!binding.managedRootId || !binding.relativePath) {
      throw new Error("CP-local data delivery is missing its managed root selector");
    }
    const sourceRoot = await this.options.roots.resolveManagedDataPath(
      binding.managedRootId,
      binding.relativePath,
    );
    for (const entry of binding.selectedEntries) {
      const source = resolveTarget(sourceRoot, entry.path);
      await verifyLocalEntry(source, entry.sha256, entry.sizeBytes, options.signal);
      const target = resolveTarget(stageRoot, entry.path);
      const cleanup: PreparedDataDelivery = {
        bindingId: binding.bindingId,
        targetPath: target,
        method,
        protectedPath: method === "readonly-mount",
      };
      if (method === "stage-copy") {
        if (binding.restricted)
          throw new Error("Restricted CP-local data requires a readonly mount");
        await options.beforeSideEffect?.(cleanup);
        binding = await this.currentBinding(binding, options);
        await copyManagedData(source, target, options.signal);
        prepared.push(cleanup);
        await verifyLocalEntry(target, entry.sha256, entry.sizeBytes, options.signal);
        binding = await this.currentBinding(binding, options);
        continue;
      }
      if (method !== "readonly-mount") throw new Error("Unsupported data delivery method");
      const driver = this.options.readonlyMountDriver;
      if (!driver?.trusted)
        throw new Error("Readonly data delivery requires a trusted mount driver");
      await options.beforeSideEffect?.(cleanup);
      binding = await this.currentBinding(binding, options);
      prepared.push(cleanup);
      await createMountTarget(source, target);
      options.signal?.throwIfAborted();
      await driver.mountReadonly(source, target);
      await verifyLocalEntry(source, entry.sha256, entry.sizeBytes, options.signal);
      binding = await this.currentBinding(binding, options);
    }
  }

  private assertLeaseValid(binding: DataDeliveryBinding): void {
    if (!binding.leaseId || !/^[a-f0-9-]{36}$/i.test(binding.leaseId)) {
      throw new Error("Data delivery lease is missing or invalid");
    }
    if (binding.leaseExpiresAtUnixMs <= BigInt(this.now())) {
      throw new Error("Data delivery lease has expired");
    }
  }

  private async currentBinding(
    binding: DataDeliveryBinding,
    options: DataDeliveryPrepareOptions,
  ): Promise<DataDeliveryBinding> {
    options.signal?.throwIfAborted();
    const current = options.renew ? await options.renew(binding) : binding;
    options.signal?.throwIfAborted();
    if (!sameDataDeliveryIntent(binding, current))
      throw new Error("Renewed data delivery changed immutable intent");
    this.assertLeaseValid(current);
    return current;
  }

  private async releasePrepared(
    jobRoot: string,
    prepared: readonly PreparedDataDelivery[],
  ): Promise<void> {
    const driver = this.options.readonlyMountDriver;
    const results = await Promise.allSettled(
      [...prepared].reverse().map(async (item) => {
        if (item.method === "readonly-mount") {
          if (!driver) throw new Error("Readonly data mount driver is unavailable during cleanup");
          const target = await lstat(item.targetPath).catch((error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return undefined;
            throw error;
          });
          if (target) await driver.unmount(item.targetPath);
        }
        await removeDeliveryTarget(jobRoot, item.targetPath);
      }),
    );
    const failures = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (failures.length > 0) {
      throw new AggregateError(failures, "Data delivery cleanup failed");
    }
  }
}

function deliveryMethod(binding: DataDeliveryBinding): PreparedDataDelivery["method"] {
  switch (binding.method) {
    case 1:
      return "object-download";
    case 2:
      return "stage-copy";
    case 3:
      return "readonly-mount";
    default:
      throw new Error("Data delivery binding method is unspecified");
  }
}

function resolveTarget(root: string, path: string): string {
  if (
    !path ||
    isAbsolute(path) ||
    path.includes("\\") ||
    path.split("/").some((segment) => segment.length === 0 || segment === "." || segment === "..")
  ) {
    throw new Error("Data delivery target path must be relative without parent traversal");
  }
  const target = resolve(root, path);
  assertInside(root, target, "Data delivery target path");
  return target;
}

function assertInside(root: string, target: string, label: string): void {
  if (target !== root && !target.startsWith(`${root}${sep}`)) {
    throw new Error(`${label} escapes the Agent job root`);
  }
}

async function downloadVerified(
  fetchImpl: ObjectDownload,
  url: string,
  target: string,
  expectedSha256: string,
  expectedSize: bigint,
  signal?: AbortSignal,
): Promise<void> {
  if (!/^https?:\/\//.test(url)) throw new Error("Data object URL must be HTTP(S)");
  if (!/^[a-f0-9]{64}$/i.test(expectedSha256)) throw new Error("Data delivery digest is invalid");
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  await assertNoSymlinkAncestor(dirname(target));
  const temporary = `${target}.part-${randomUUID()}`;
  try {
    const response = await fetchImpl(url, { redirect: "error", signal });
    if (!response.ok || !response.body) {
      throw new Error(`Data object download failed with HTTP ${response.status}`);
    }
    const contentLength = response.headers.get("content-length");
    if (contentLength !== null && BigInt(contentLength) !== expectedSize) {
      await response.body.cancel();
      throw new Error("Downloaded data content length does not match");
    }
    const hash = createHash("sha256");
    let size = 0n;
    const reader = response.body.getReader();
    const abort = () => {
      void reader.cancel(signal?.reason).catch(() => undefined);
    };
    signal?.addEventListener("abort", abort, { once: true });
    try {
      signal?.throwIfAborted();
      const handle = await open(temporary, "wx", 0o600);
      try {
        while (true) {
          const next = await reader.read();
          signal?.throwIfAborted();
          if (next.done) break;
          size += BigInt(next.value.byteLength);
          if (size > expectedSize)
            throw new Error("Downloaded data exceeds the frozen manifest size");
          hash.update(next.value);
          await handle.writeFile(next.value);
        }
      } finally {
        await handle.close();
      }
    } finally {
      signal?.removeEventListener("abort", abort);
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
    const digest = hash.digest("hex");
    if (digest !== expectedSha256.toLowerCase())
      throw new Error("Downloaded data digest does not match");
    if (size !== expectedSize) throw new Error("Downloaded data size does not match");
    signal?.throwIfAborted();
    await rename(temporary, target);
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

async function copyManagedData(
  source: string,
  target: string,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const sourceStat = await lstat(source);
  if (!sourceStat.isFile() || sourceStat.isSymbolicLink())
    throw new Error("CP-local selected data entry must be a regular non-symlink file");
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  await assertNoSymlinkAncestor(dirname(target));
  const existing = await lstat(target).catch(() => undefined);
  if (existing) throw new Error("CP-local delivery target must not already exist");
  const temporary = `${target}.part-${randomUUID()}`;
  try {
    await pipeline(
      createReadStream(source),
      createWriteStream(temporary, { flags: "wx", mode: 0o600 }),
      { signal },
    );
    signal?.throwIfAborted();
    await rename(temporary, target);
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

async function verifyLocalEntry(
  source: string,
  expectedSha256: string,
  expectedSize: bigint,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  if (!/^[a-f0-9]{64}$/i.test(expectedSha256)) throw new Error("Data delivery digest is invalid");
  const sourceStat = await lstat(source);
  if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) {
    throw new Error("CP-local selected data entry must be a regular non-symlink file");
  }
  if (BigInt(sourceStat.size) !== expectedSize)
    throw new Error("CP-local data size does not match");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(source, { signal })) hash.update(chunk);
  const digest = hash.digest("hex");
  if (digest !== expectedSha256.toLowerCase())
    throw new Error("CP-local data digest does not match");
}

async function createMountTarget(source: string, target: string): Promise<void> {
  const sourceStat = await lstat(source);
  if (sourceStat.isSymbolicLink())
    throw new Error("Readonly mount source cannot be a symbolic link");
  if (sourceStat.isDirectory()) {
    await mkdir(target, { recursive: true, mode: 0o700 });
    await assertNoSymlinkAncestor(target);
    return;
  }
  if (!sourceStat.isFile()) throw new Error("Readonly mount source must be regular data");
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  await assertNoSymlinkAncestor(dirname(target));
  await Bun.write(target, new Uint8Array());
}

async function runChecked(spawner: Spawner, argv: string[], label: string): Promise<void> {
  const result = await spawner.run(argv, { timeoutMs: 10_000 });
  if (result.exitCode !== 0) {
    throw new Error(
      `${label} failed: ${result.stderr.trim() || result.stdout.trim() || result.exitCode}`,
    );
  }
}

async function assertNoSymlinkAncestor(path: string): Promise<void> {
  let current = path;
  while (true) {
    const stat = await lstat(current);
    if (stat.isSymbolicLink())
      throw new Error("Data delivery target ancestor cannot be a symbolic link");
    const parent = dirname(current);
    if (parent === current) return;
    current = parent;
  }
}

async function removeDeliveryTarget(jobRoot: string, targetPath: string): Promise<void> {
  assertInside(jobRoot, targetPath, "Data delivery cleanup target");
  const target = await lstat(targetPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!target) return;
  if (target.isSymbolicLink()) {
    throw new Error("Data delivery cleanup refuses a symbolic link target");
  }
  await rm(targetPath, { recursive: target.isDirectory(), force: true });
}
