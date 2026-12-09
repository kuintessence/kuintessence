import { afterEach, describe, expect, test } from "bun:test";
import { createHash, generateKeyPairSync } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { SpackMaterialManifest } from "@kuintessence/shared";
import { SpackInstallationPending } from "./execution-identity";
import { SpackMaterialCache } from "./material-cache";
import {
  configureSpackMaterialClient,
  SpackMaterialClient,
  type SpackMaterialFetch,
} from "./material-client";

const digest = (value: string) => `sha256:${createHash("sha256").update(value).digest("hex")}`;

const body = "verified archive bytes";

const blob = { digest: digest(body), size: Buffer.byteLength(body) };

const manifest: SpackMaterialManifest = {
  version: 1,
  repository: "public/test",
  spec: "zlib@1.3.1",
  spackVersion: "0.22.1",
  target: "linux-x86_64",
  redistribution: "unrestricted",
  recipes: [{ repositoryId: "a".repeat(64), commit: "b".repeat(40), roots: ["."], archive: blob }],
  sources: [{ path: "source/zlib.tar.gz", blob }],
  lockfile: blob,
};

const manifestBytes = JSON.stringify(manifest, null, 2);

const input = {
  operationId: "00000000-0000-4000-8000-000000000001",
  ticket: "test-ticket",
  manifestDigest: digest(manifestBytes),
  spec: manifest.spec,
  spackVersion: manifest.spackVersion,
};

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture(fetchBlob: () => Response = () => new Response(body), text = manifestBytes) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "spack-materials-")));
  roots.push(root);
  const cacheDir = join(root, "cache");
  const calls: string[] = [];
  const fetch: SpackMaterialFetch = async (url, init) => {
    calls.push(url);
    expect(init?.redirect).toBe("error");
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer test-ticket");
    return url.endsWith("/manifest") ? new Response(text) : fetchBlob();
  };
  const client = new SpackMaterialClient({ serverUrl: "https://server.example", cacheDir, fetch });
  return { root, cacheDir, calls, fetch, client };
}

describe("SpackMaterialClient", () => {
  test.each([false, true])(
    "resumes a clean truncated EOF (Content-Length=%s) using pinned range identity",
    async (withLength) => {
      const f = await fixture();
      let requests = 0;
      const client = new SpackMaterialClient({
        serverUrl: "https://server.example",
        cacheDir: f.cacheDir,
        fetch: async (url, init) => {
          if (url.endsWith("/manifest")) return new Response(manifestBytes);
          const headers = new Headers(init.headers);
          if (++requests === 1) {
            expect(headers.has("Range")).toBe(false);
            return new Response(body.slice(0, 7), {
              headers: withLength ? { "Content-Length": String(blob.size) } : {},
            });
          }
          expect(headers.get("Range")).toBe("bytes=7-");
          expect(headers.get("If-Range")).toBe(`"${blob.digest}"`);
          return new Response(body.slice(7), {
            status: 206,
            headers: {
              ETag: `"${blob.digest}"`,
              "Content-Range": `bytes 7-${blob.size - 1}/${blob.size}`,
            },
          });
        },
      });
      const prepared = await client.prepare(input);
      expect(requests).toBe(2);
      expect(await readFile(prepared.blobs[0]?.path ?? "", "utf8")).toBe(body);
    },
  );
  test.each([false, true])(
    "persisted partial survives ticket expiry and renewal preserves manifest pin (changed=%s)",
    async (changed) => {
      const f = await fixture();
      const cache = new SpackMaterialCache(f.cacheDir);
      await cache.initialize();
      await expect(
        cache.store(
          blob,
          AbortSignal.timeout(1000),
          async (write) => {
            await write(Buffer.from(body.slice(0, 7)));
            throw new Error("interrupted before restart");
          },
          true,
        ),
      ).rejects.toThrow("interrupted");
      const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
      let blobCalls = 0;
      const client = new SpackMaterialClient({
        serverUrl: "https://server.example",
        cacheDir: f.cacheDir,
        identity: {
          certPem: "certificate",
          keyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
        },
        fetch: async (url, init) => {
          if (url.endsWith("/manifest")) return new Response(manifestBytes);
          if (url.endsWith("/ticket")) {
            expect(JSON.parse(String(init.body)).manifestDigest).toBe(input.manifestDigest);
            return Response.json({
              spackMaterialTicket: "renewed-ticket",
              spackManifestDigest: changed ? digest("changed") : input.manifestDigest,
            });
          }
          const headers = new Headers(init.headers);
          expect(headers.get("Range")).toBe("bytes=7-");
          expect(headers.get("If-Range")).toBe(`"${blob.digest}"`);
          if (++blobCalls === 1) return new Response(null, { status: 401 });
          expect(headers.get("Authorization")).toBe("Bearer renewed-ticket");
          return new Response(body.slice(7), {
            status: 206,
            headers: {
              ETag: `"${blob.digest}"`,
              "Content-Range": `bytes 7-${blob.size - 1}/${blob.size}`,
            },
          });
        },
      });
      if (changed) {
        await expect(client.prepare(input)).rejects.toThrow("binding mismatch");
        expect(blobCalls).toBe(1);
      } else {
        const prepared = await client.prepare(input);
        expect(await readFile(prepared.blobs[0]?.path ?? "", "utf8")).toBe(body);
        expect(blobCalls).toBe(2);
      }
    },
  );
  test.each(["fetch", "body"])(
    "ticket renewal bounds an uncooperative %s by the request deadline",
    async (phase) => {
      const f = await fixture();
      const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
      let renewals = 0;
      const client = new SpackMaterialClient({
        serverUrl: "https://server.example",
        cacheDir: f.cacheDir,
        requestTimeoutMs: 20,
        identity: {
          certPem: "certificate",
          keyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
        },
        fetch: async (url) => {
          if (!url.endsWith("/ticket")) return new Response(null, { status: 401 });
          renewals++;
          if (phase === "fetch") return new Promise<Response>(() => {});
          return new Response(new ReadableStream({ start() {} }));
        },
      });
      await expect(client.prepare(input)).rejects.toThrow("timed out");
      expect(renewals).toBe(1);
      expect(client.status).toEqual({ state: "failed", active: 0 });
    },
  );
  test("platform configuration preserves Agent startup without permitting legacy HTTP tickets", () => {
    expect(
      configureSpackMaterialClient({ enabled: false, serverUrl: "invalid", cacheDir: "/" }),
    ).toEqual({});
    const legacy = configureSpackMaterialClient({
      enabled: true,
      serverUrl: "http://server:3000",
      cacheDir: "/var/lib/kuintessence/spack-materials",
    });
    expect(legacy.client).toBeUndefined();
    expect(legacy.unavailableReason).toContain("unavailable");
    expect(configureSpackMaterialClient({ enabled: true }).unavailableReason).toContain("requires");
    expect(
      configureSpackMaterialClient({
        enabled: true,
        serverUrl: "https://server.example",
        cacheDir: "/var/lib/kuintessence/spack-materials",
      }).client,
    ).toBeInstanceOf(SpackMaterialClient);
  });
  test("verifies exact manifest bytes, deduplicates blobs, and reuses a durable cache after restart", async () => {
    const f = await fixture();
    const result = await f.client.prepare(input);
    expect(result.manifest).toEqual(manifest);
    expect(result.blobs).toHaveLength(1);
    expect(await readFile(result.manifestPath, "utf8")).toBe(manifestBytes);
    expect(await readFile(result.blobs[0]?.path ?? "", "utf8")).toBe(body);
    expect(f.calls).toEqual([
      `https://server.example/api/agent/spack/operations/${input.operationId}/manifest`,
      `https://server.example/api/agent/spack/operations/${input.operationId}/blobs/${blob.digest}`,
    ]);
    const restarted = new SpackMaterialClient({
      serverUrl: "https://server.example",
      cacheDir: f.cacheDir,
      fetch: f.fetch,
    });
    await restarted.prepare(input);
    expect(f.calls.filter((url) => url.includes("/blobs/"))).toHaveLength(1);
  });
  test("publishes Agent-only directories and read-only 0400 manifest/blob files", async () => {
    const f = await fixture();
    const prepared = await f.client.prepare(input);
    for (const path of [f.cacheDir, join(f.cacheDir, "sha256")]) {
      const stat = await lstat(path);
      expect(stat.mode & 0o777).toBe(0o700);
      expect(stat.uid).toBe(process.getuid?.() ?? -1);
    }
    for (const path of [prepared.manifestPath, ...prepared.blobs.map((entry) => entry.path)]) {
      const stat = await lstat(path);
      expect(stat.mode & 0o777).toBe(0o400);
      expect(stat.uid).toBe(process.getuid?.() ?? -1);
    }
  });
  test.each(["cache", "sha256"])(
    "rejects preexisting %s directories with any group/other permissions",
    async (directory) => {
      const f = await fixture();
      await mkdir(f.cacheDir, { mode: 0o700 });
      const path = directory === "cache" ? f.cacheDir : join(f.cacheDir, "sha256");
      if (directory === "sha256") await mkdir(path, { mode: 0o700 });
      for (const mode of [0o755, 0o740, 0o710, 0o704, 0o701, 0o720, 0o702]) {
        await chmod(path, mode);
        await expect(f.client.prepare(input)).rejects.toThrow("group/other permissions");
        expect((await lstat(path)).mode & 0o777).toBe(mode);
      }
      expect(f.calls).toEqual([]);
    },
  );
  test.each(["manifest", "blob"])(
    "rejects reusable %s files with group/other permissions without repairing or redownloading",
    async (kind) => {
      const f = await fixture();
      const prepared = await f.client.prepare(input);
      const path = kind === "manifest" ? prepared.manifestPath : (prepared.blobs[0]?.path ?? "");
      for (const mode of [0o444, 0o640, 0o604, 0o410, 0o401, 0o620, 0o602]) {
        await chmod(path, mode);
        await expect(f.client.prepare(input)).rejects.toThrow("group/other permissions");
        expect((await lstat(path)).mode & 0o777).toBe(mode);
      }
      expect(f.calls.filter((url) => url.includes("/blobs/"))).toHaveLength(1);
    },
  );
  test.each([
    "https://user:pass@server.example",
    "https://server.example/path",
    "https://server.example/?query=1",
    "https://server.example/#fragment",
    "https://server.example/a/..",
    "https://@server.example",
    "http://server.example",
    "file:///tmp/materials",
  ])("rejects unsafe Server origin %s", (serverUrl) => {
    expect(() => new SpackMaterialClient({ serverUrl, cacheDir: "/tmp/cache" })).toThrow();
  });
  test.each([
    "https://server.example",
    "http://localhost:8080",
    "http://127.0.0.1",
    "http://[::1]",
  ])("accepts controlled Server origin %s", (serverUrl) => {
    expect(() => new SpackMaterialClient({ serverUrl, cacheDir: "/tmp/cache" })).not.toThrow();
  });
  test.each(["/", "relative", "/tmp/../cache", "/tmp/./cache"])(
    "rejects non-dedicated or noncanonical cache path %s",
    (cacheDir) => {
      expect(
        () => new SpackMaterialClient({ serverUrl: "https://server.example", cacheDir }),
      ).toThrow();
    },
  );
  test("rejects missing ticket/digest and operation path injection without fetching", async () => {
    const f = await fixture();
    for (const invalid of [
      { ticket: "" },
      { ticket: "bad\r\nticket" },
      { manifestDigest: "" },
      { operationId: "../other" },
    ]) {
      await expect(f.client.prepare({ ...input, ...invalid })).rejects.toThrow();
    }
    expect(f.calls).toEqual([]);
  });
  test("rejects manifest checksum before parsing or fetching blobs", async () => {
    const f = await fixture();
    await expect(f.client.prepare({ ...input, manifestDigest: digest("wrong") })).rejects.toThrow(
      "SHA-256",
    );
    expect(f.calls).toHaveLength(1);
  });
  test.each([{ spec: "zlib@1.2" }, { spackVersion: "0.23.0" }])(
    "requires the exact requested spec and Spack version",
    async (mismatch) => {
      const f = await fixture();
      await expect(f.client.prepare({ ...input, ...mismatch })).rejects.toThrow("binding");
      expect(f.calls).toHaveLength(1);
    },
  );
  test("rejects manifest URLs and invalid schema despite a valid digest", async () => {
    const text = JSON.stringify({ ...manifest, url: "https://outside.example/archive" });
    const f = await fixture(undefined, text);
    await expect(f.client.prepare({ ...input, manifestDigest: digest(text) })).rejects.toThrow();
    expect(f.calls).toHaveLength(1);
  });
  test("bounds manifest bytes to 2 MiB", async () => {
    const text = " ".repeat(2 * 1024 ** 2 + 1);
    const f = await fixture(undefined, text);
    await expect(f.client.prepare({ ...input, manifestDigest: digest(text) })).rejects.toThrow(
      "size",
    );
    expect(f.calls).toHaveLength(1);
  });
  test.each([
    ["checksum", () => new Response("x".repeat(blob.size)), "SHA-256"],
    ["oversize", () => new Response(`${body}!`), "size"],
    ["partial", () => new Response(body.slice(1)), "HTTP 200"],
    ["missing", () => new Response(null, { status: 404 }), "404"],
    [
      "redirect",
      () => new Response(null, { status: 302, headers: { Location: "https://outside.example" } }),
      "redirect",
    ],
  ] as const)("rejects %s blobs and cleans temporary files", async (_name, response, error) => {
    const f = await fixture(response);
    await expect(f.client.prepare(input)).rejects.toThrow(error);
    const files = await readdir(join(f.cacheDir, "sha256"));
    expect(files.some((name) => name.endsWith(".tmp"))).toBe(false);
    expect(files).not.toContain(blob.digest.slice(7));
  });
  test("rejects manifest redirects before any blob request", async () => {
    const f = await fixture();
    const client = new SpackMaterialClient({
      serverUrl: "https://server.example",
      cacheDir: f.cacheDir,
      fetch: async () => new Response(null, { status: 307 }),
    });
    await expect(client.prepare(input)).rejects.toThrow("redirect");
  });
  test("reverifies cached content and never replaces corrupt immutable entries", async () => {
    const f = await fixture();
    const prepared = await f.client.prepare(input);
    const path = prepared.blobs[0]?.path ?? "";
    await chmod(path, 0o600);
    await writeFile(path, "x".repeat(blob.size));
    await expect(f.client.prepare(input)).rejects.toThrow("SHA-256");
    expect(f.calls.filter((url) => url.includes("/blobs/"))).toHaveLength(1);
  });
  test("rejects cached-file and cache-directory symlinks", async () => {
    const f = await fixture();
    const prepared = await f.client.prepare(input);
    const path = prepared.blobs[0]?.path ?? "";
    await rm(path);
    const outside = join(f.root, "outside");
    await writeFile(outside, body);
    await symlink(outside, path);
    await expect(f.client.prepare(input)).rejects.toThrow();
    await rm(f.cacheDir, { recursive: true });
    await symlink(f.root, f.cacheDir);
    await expect(f.client.prepare(input)).rejects.toThrow("symlink");
  });
  test("aborts a stalled body and cleans its temporary file", async () => {
    const controller = new AbortController();
    const f = await fixture(
      () =>
        new Response(
          new ReadableStream({
            start(stream) {
              stream.enqueue(new TextEncoder().encode(body.slice(0, 2)));
              setTimeout(() => controller.abort(), 10);
            },
          }),
        ),
    );
    await expect(f.client.prepare({ ...input, signal: controller.signal })).rejects.toThrow();
    expect((await readdir(join(f.cacheDir, "sha256"))).some((p) => p.endsWith(".tmp"))).toBe(false);
  });
  test("times out stalled fetch and body implementations even if they ignore AbortSignal", async () => {
    const f = await fixture();
    for (const stalledBody of [false, true]) {
      const client = new SpackMaterialClient({
        serverUrl: "https://server.example",
        cacheDir: f.cacheDir,
        requestTimeoutMs: 10,
        fetch: async (url) => {
          if (stalledBody && url.endsWith("/manifest")) return new Response(manifestBytes);
          if (stalledBody) return new Response(new ReadableStream());
          return new Promise<Response>(() => {});
        },
      });
      await expect(client.prepare(input)).rejects.toThrow("timed out");
      expect((await readdir(join(f.cacheDir, "sha256"))).some((p) => p.endsWith(".tmp"))).toBe(
        false,
      );
    }
  });
  test("rejects expired tickets even with a fully populated cache and never retries", async () => {
    const f = await fixture();
    await f.client.prepare(input);
    let requests = 0;
    const restarted = new SpackMaterialClient({
      serverUrl: "https://server.example",
      cacheDir: f.cacheDir,
      fetch: async () => {
        requests++;
        return new Response(null, { status: 401 });
      },
    });
    await expect(restarted.prepare(input)).rejects.toThrow("401");
    expect(requests).toBe(1);
  });
  test("downloads distinct recipe archive, lockfile, and source blobs without extraction", async () => {
    const lock = "opaque lockfile bytes, not a concretization claim";
    const source = "source archive bytes";
    const text = JSON.stringify({
      ...manifest,
      lockfile: { digest: digest(lock), size: Buffer.byteLength(lock) },
      sources: [
        {
          path: "_source-cache/source.tar.gz",
          blob: { digest: digest(source), size: Buffer.byteLength(source) },
        },
      ],
    });
    const f = await fixture(undefined, text);
    const values = new Map([
      [blob.digest, body],
      [digest(lock), lock],
      [digest(source), source],
    ]);
    const client = new SpackMaterialClient({
      serverUrl: "https://server.example",
      cacheDir: f.cacheDir,
      fetch: async (url) =>
        new Response(url.endsWith("/manifest") ? text : values.get(url.split("/").at(-1) ?? "")),
    });
    const prepared = await client.prepare({ ...input, manifestDigest: digest(text) });
    expect(prepared.blobs).toHaveLength(3);
    for (const cached of prepared.blobs) {
      const expected = values.get(cached.digest);
      if (expected === undefined) throw new Error("Unexpected cached digest");
      expect(await readFile(cached.path, "utf8")).toBe(expected);
    }
    expect((await readdir(join(f.cacheDir, "sha256"))).length).toBe(4);
  });
  test("bounds concurrent preparations and releases slots after cancellation", async () => {
    const f = await fixture();
    const controller = new AbortController();
    const client = new SpackMaterialClient({
      serverUrl: "https://server.example",
      cacheDir: f.cacheDir,
      fetch: async () => new Promise<Response>(() => {}),
    });
    const first = client.prepare({ ...input, signal: controller.signal });
    const second = client.prepare({ ...input, signal: controller.signal });
    await expect(client.prepare(input)).rejects.toThrow("concurrency limit");
    controller.abort();
    const outcomes = await Promise.allSettled([first, second]);
    expect(outcomes.every((outcome) => outcome.status === "rejected")).toBe(true);
    await expect(client.prepare({ ...input, signal: AbortSignal.abort() })).rejects.toThrow();
  });
  test("two independent clients atomically publish identical immutable entries", async () => {
    const f = await fixture();
    const other = new SpackMaterialClient({
      serverUrl: "https://server.example",
      cacheDir: f.cacheDir,
      fetch: f.fetch,
    });
    const results = await Promise.all([f.client.prepare(input), other.prepare(input)]);
    expect(results[0]).toEqual(results[1]);
    const files = await readdir(join(f.cacheDir, "sha256"));
    expect(files.sort()).toEqual([input.manifestDigest.slice(7), blob.digest.slice(7)].sort());
  });
  test("rejects digest aliases with inconsistent declared sizes before blob downloads", async () => {
    const text = JSON.stringify({ ...manifest, lockfile: { ...blob, size: blob.size + 1 } });
    const f = await fixture(undefined, text);
    await expect(f.client.prepare({ ...input, manifestDigest: digest(text) })).rejects.toThrow(
      "conflicting declared sizes",
    );
    expect(f.calls).toHaveLength(1);
  });
  test("rejects stream errors after partial writes and cleans the tempfile", async () => {
    const f = await fixture(
      () =>
        new Response(
          new ReadableStream({
            start(stream) {
              stream.enqueue(new TextEncoder().encode(body.slice(0, 2)));
            },
            pull(stream) {
              stream.error(new Error("connection interrupted"));
            },
          }),
        ),
    );
    await expect(f.client.prepare(input)).rejects.toThrow("connection interrupted");
    expect((await readdir(join(f.cacheDir, "sha256"))).some((p) => p.endsWith(".tmp"))).toBe(false);
  });
  test("rejects oversized Content-Length without reading and non-200 partial responses", async () => {
    for (const response of [
      () => new Response(body, { headers: { "Content-Length": String(blob.size + 1) } }),
      () => new Response(body, { status: 206 }),
    ]) {
      const f = await fixture(response);
      await expect(f.client.prepare(input)).rejects.toThrow();
      expect((await readdir(join(f.cacheDir, "sha256"))).some((p) => p.endsWith(".tmp"))).toBe(
        false,
      );
    }
  });
});

test("v2 evidence is downloaded and a corrupt notice is rejected by the Agent cache", async () => {
  const notice = "license-notice";
  const attachment = { digest: digest(notice), size: Buffer.byteLength(notice) };
  const text = JSON.stringify({
    ...manifest,
    version: 2,
    evidence: {
      version: 1,
      materials: [
        {
          subject: blob,
          license: { expression: "MIT", status: "pending" },
          provenance: [{ origin: "fixture", original: blob, evidence: attachment }],
          attachments: [{ path: "NOTICE", kind: "notice", blob: attachment }],
        },
      ],
    },
  });
  const f = await fixture(undefined, text);
  let corrupt = false;
  const client = new SpackMaterialClient({
    serverUrl: "https://server.example",
    cacheDir: f.cacheDir,
    fetch: async (url) =>
      new Response(
        url.endsWith("/manifest")
          ? text
          : url.endsWith(attachment.digest)
            ? corrupt
              ? "bad-notice!!!"
              : notice
            : body,
      ),
  });
  const prepared = await client.prepare({ ...input, manifestDigest: digest(text) });
  expect(prepared.blobs).toHaveLength(2);
  const cached = prepared.blobs.find((entry) => entry.digest === attachment.digest);
  if (!cached) throw new Error("Notice was not cached");
  expect(await readFile(cached.path, "utf8")).toBe(notice);
  await rm(f.cacheDir, { recursive: true, force: true });
  corrupt = true;
  await expect(client.prepare({ ...input, manifestDigest: digest(text) })).rejects.toThrow();
});

test.each(["renewed", "offline", "denied", "cancelled", "invalid-ticket"] as const)(
  "Spack material transfer renews its original ticket and handles %s",
  async (mode) => {
    const f = await fixture();
    const parent = new AbortController();
    let grants = 0;
    let resumed = false;
    const headers: string[] = [];
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const server = Bun.serve({
      port: 0,
      fetch: (request) => {
        headers.push(request.headers.get("authorization") ?? "");
        const isManifest = request.url.endsWith("/manifest");
        const content = isManifest ? manifestBytes : body;
        if (resumed) {
          const offset = Number(
            /^bytes=(\d+)-$/.exec(request.headers.get("range") ?? "")?.[1] ?? 0,
          );
          return new Response(
            content.slice(offset),
            offset
              ? {
                  status: 206,
                  headers: {
                    "Content-Range": `bytes ${offset}-${content.length - 1}/${content.length}`,
                    ETag: `"${isManifest ? input.manifestDigest : blob.digest}"`,
                  },
                }
              : undefined,
          );
        }
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(Buffer.from(content.slice(0, 1)));
              if (!isManifest && mode === "cancelled") parent.abort(new Error("cancelled"));
              const timer = setTimeout(
                () => {
                  timers.delete(timer);
                  controller.enqueue(Buffer.from(content.slice(1)));
                  controller.close();
                },
                isManifest ? 300 : 900,
              );
              timers.add(timer);
              request.signal.addEventListener(
                "abort",
                () => {
                  clearTimeout(timer);
                  timers.delete(timer);
                },
                { once: true },
              );
            },
          }),
        );
      },
    });
    const client = new SpackMaterialClient({
      serverUrl: `http://127.0.0.1:${server.port}`,
      cacheDir: f.cacheDir,
    });
    const authorizeMaterialTransfer = async (signal: AbortSignal) => {
      grants++;
      if (!resumed && grants > 1) {
        if (mode === "offline") await delay(10_000, undefined, { signal });
        if (mode === "denied") throw new Error("permission withdrawn");
        if (mode === "invalid-ticket") return { ticket: "bad ticket", expiresAt: Date.now() + 400 };
      }
      return { ticket: `ticket-${grants}`, expiresAt: Date.now() + 400 };
    };
    try {
      const preparing = client.prepare({
        ...input,
        signal: parent.signal,
        authorizeMaterialTransfer,
      });
      if (mode === "renewed") {
        const prepared = await preparing;
        expect(await readFile(prepared.blobs[0]?.path ?? "", "utf8")).toBe(body);
        expect(grants).toBeGreaterThan(3);
        expect(headers[0]).toBe("Bearer ticket-1");
        expect(headers[1]).not.toBe(headers[0]);
      } else {
        if (mode === "offline")
          await expect(preparing).rejects.toBeInstanceOf(SpackInstallationPending);
        else {
          let failure: unknown;
          try {
            await preparing;
          } catch (error) {
            failure = error;
          }
          expect(failure).toBeInstanceOf(Error);
          expect(failure).not.toBeInstanceOf(SpackInstallationPending);
        }
        expect(await Bun.file(join(f.cacheDir, "sha256", blob.digest.slice(7))).exists()).toBe(
          false,
        );
        expect(
          (await readdir(join(f.cacheDir, "sha256"))).some((name) => name.endsWith(".tmp")),
        ).toBe(false);
        if (mode === "offline") {
          resumed = true;
          const recovered = await client.prepare({ ...input, authorizeMaterialTransfer });
          expect(recovered.manifestDigest).toBe(input.manifestDigest);
          expect(await readFile(recovered.blobs[0]?.path ?? "", "utf8")).toBe(body);
          expect(headers.at(-1)).toBe(`Bearer ticket-${grants}`);
        }
      }
    } finally {
      for (const timer of timers) clearTimeout(timer);
      parent.abort();
      server.stop(true);
    }
  },
);

test("federation installation cannot silently use an unrenewable material client", async () => {
  const f = await fixture();
  await expect(
    f.client.prepare({ ...input, authorizeInstallation: async () => Date.now() + 1000 }),
  ).rejects.toThrow("transfer authorization is unavailable");
  expect(f.calls).toEqual([]);
});

test("a progressing material body can outlast the request idle timeout", async () => {
  const f = await fixture();
  let producing: ReturnType<typeof setInterval> | undefined;
  const client = new SpackMaterialClient({
    serverUrl: "https://server.example",
    cacheDir: f.cacheDir,
    requestTimeoutMs: 200,
    fetch: async (url) =>
      url.endsWith("/manifest")
        ? new Response(manifestBytes)
        : new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                let offset = 0;
                producing = setInterval(() => {
                  controller.enqueue(Buffer.from(body.slice(offset, offset + 5)));
                  offset += 5;
                  if (offset >= body.length) {
                    clearInterval(producing);
                    controller.close();
                  }
                }, 80);
              },
              cancel() {
                clearInterval(producing);
              },
            }),
          ),
  });
  try {
    const result = await client.prepare(input);
    expect(await readFile(result.blobs[0]?.path ?? "", "utf8")).toBe(body);
  } finally {
    clearInterval(producing);
  }
});

test("material capacity admission fails before producer IO and keeps interrupted partials", async () => {
  const f = await fixture();
  const cache = new SpackMaterialCache(f.cacheDir);
  await cache.initialize();
  await expect(
    cache.store(
      blob,
      new AbortController().signal,
      async (write) => {
        await write(Buffer.from(body.slice(0, 7)));
        throw new Error("interrupted");
      },
      true,
    ),
  ).rejects.toThrow("interrupted");
  const additions: number[] = [];
  const resumed = new SpackMaterialCache(f.cacheDir, async (request) => {
    additions.push(request.additionalBytes);
    if (request.additionalBytes === blob.size - 7) throw new Error("STORAGE_CAPACITY_BYTES");
  });
  let produced = false;
  await expect(
    resumed.store(
      blob,
      new AbortController().signal,
      async () => {
        produced = true;
      },
      true,
    ),
  ).rejects.toThrow("STORAGE_CAPACITY_BYTES");
  expect(produced).toBe(false);
  expect(additions).toContain(blob.size);
  expect(additions).toContain(blob.size - 7);
  expect(
    (await readdir(join(f.cacheDir, "sha256"))).filter((name) => name.endsWith(".part")).length,
  ).toBeGreaterThan(0);
});

test("audit-only mode comes from the authorized Server response and survives material verification", async () => {
  const f = await fixture();
  const client = new SpackMaterialClient({
    serverUrl: "https://server.example",
    cacheDir: f.cacheDir,
    fetch: async (url) =>
      url.endsWith("/manifest")
        ? new Response(manifestBytes, { headers: { "X-Kq-Spack-Mode": "source-audit" } })
        : new Response(body),
  });
  const prepared = await client.prepare(input);
  expect(prepared.auditOnly).toBe(true);
  expect(prepared.manifestDigest).toBe(input.manifestDigest);
});
