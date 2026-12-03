import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import {
  MeCapabilitiesSchema,
  RecipeBootstrapManifestSchema,
  RecipeRepositorySchema,
  SPACK_MATERIAL_CHUNK_BYTES,
  type SpackMaterialBinding,
  SpackMaterialBindingSchema,
  SpackMaterialCatalogSchema,
  SpackMaterialImportSchema,
  SpackMaterialManifestSchema,
} from "@kuintessence/shared/browser";
import { expect, type Page, type Response, test } from "patchright/test";
import materials from "../src/locales/materials.en.json" with { type: "json" };
import recipes from "../src/locales/recipes.en.json" with { type: "json" };
import { type ArtifactStage, recipeHttpStages } from "./material-artifacts.reporter";

const materialLabels = materials.materials;
const recipeLabels = recipes.recipes;
const materialApi = "/software/api/spack/material-repositories";
const recipeApi = "/software/api/spack/recipe-repositories/import";
const allowedSpecs = new Set([
  "hello@2.12.1",
  "samtools@1.19.2 ^htslib@1.19.1~libcurl~libdeflate ^ncurses+symlinks %pkgconf ^zlib@1.3.1",
]);

interface RecipeReceiptObservation {
  count: number;
  state: "waiting" | "pending" | "captured" | "failed";
  payload?: unknown;
  restore: () => void;
}

declare global {
  interface Window {
    __kqArtifactRecipeReceipt?: RecipeReceiptObservation;
  }
}

async function stage<T>(name: ArtifactStage, action: () => Promise<T>): Promise<T> {
  return test.step(name, async () => {
    try {
      return await action();
    } catch {
      throw new Error(`artifact-web stage=${name} code=failed`);
    }
  });
}

async function observeRecipeReceipt(page: Page): Promise<void> {
  function install(path: string) {
    if (window.__kqArtifactRecipeReceipt) throw new Error("recipe-capture-already-installed");
    const nativeFetch = window.fetch;
    const receipt: RecipeReceiptObservation = {
      count: 0,
      state: "waiting",
      restore: () => {
        if (window.fetch === observedFetch) window.fetch = nativeFetch;
        delete window.__kqArtifactRecipeReceipt;
        delete receipt.payload;
      },
    };
    const observedFetch: typeof fetch = (...args) => {
      const pending = nativeFetch.apply(window, args);
      const [input, init] = args;
      let matches = false;
      try {
        const url = new URL(input instanceof Request ? input.url : String(input), location.href);
        const method = init?.method ?? (input instanceof Request ? input.method : "GET");
        matches =
          url.origin === location.origin &&
          url.pathname === path &&
          method.toUpperCase() === "POST";
      } catch {
        // Observation must not change native handling of unrelated or invalid requests.
        return pending;
      }
      if (!matches) return pending;
      receipt.count++;
      receipt.state = receipt.count === 1 ? "pending" : "failed";
      delete receipt.payload;
      if (receipt.count === 1) {
        // Clone only for observation; the application receives the untouched native response.
        void pending.then(
          async (response) => {
            try {
              const payload: unknown = await response.clone().json();
              if (receipt.count === 1 && receipt.state === "pending") {
                receipt.payload = payload;
                receipt.state = "captured";
              }
            } catch {
              receipt.state = "failed";
            }
          },
          () => {
            receipt.state = "failed";
          },
        );
      }
      return pending;
    };
    window.__kqArtifactRecipeReceipt = receipt;
    window.fetch = observedFetch;
  }
  await page.evaluate(install, recipeApi, undefined, false);
}

function recipeReceiptReady(): boolean {
  const receipt = window.__kqArtifactRecipeReceipt;
  return receipt?.state === "captured" || receipt?.state === "failed";
}

function observedRecipeReceipt() {
  const receipt = window.__kqArtifactRecipeReceipt;
  return { state: receipt?.state, count: receipt?.count, payload: receipt?.payload };
}

function restoreRecipeReceipt(): void {
  window.__kqArtifactRecipeReceipt?.restore();
}

async function readManifest(path: string): Promise<unknown> {
  const info = await lstat(path);
  assert(info.isFile() && info.size > 0 && info.size <= 2 * 1024 ** 2);
  return JSON.parse(await readFile(path, "utf8"));
}

function owner(repository: string): string {
  const parts = repository.split("/");
  assert(parts[0] === "public" || parts[0] === "org");
  return parts[0] === "public" ? "public" : `org/${parts[1]}`;
}

async function inputs() {
  assert.equal(process.env.GITHUB_ACTIONS, "true");
  assert.equal(process.env.KQ_ARTIFACT_WEB_URL, "http://127.0.0.1:15173");
  const directory = process.env.KQ_ARTIFACT_DIRECTORY;
  const output = process.env.KQ_ARTIFACT_RESULT_PATH;
  assert(directory && output && isAbsolute(directory) && isAbsolute(output));
  const root = await realpath(directory);
  const result = join(await realpath(dirname(output)), basename(output));
  const resultRelative = relative(root, result);
  assert(resultRelative.startsWith(`..${sep}`) || isAbsolute(resultRelative));
  const resultExists = await lstat(result).then(
    () => true,
    (error: unknown) => {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
        return false;
      }
      throw error;
    },
  );
  assert(!resultExists);
  const recipePack = join(root, "recipe-pack");
  const materialPack = join(root, "material-pack");
  for (const directory of [recipePack, materialPack, join(materialPack, "blobs")]) {
    assert((await lstat(directory)).isDirectory());
  }
  const recipeManifest = RecipeBootstrapManifestSchema.parse(
    await readManifest(join(recipePack, "manifest.json")),
  );
  const pack = SpackMaterialImportSchema.parse(
    await readManifest(join(materialPack, "manifest.json")),
  );
  assert.equal(recipeManifest.repositories.length, 1);
  assert.equal(pack.releases.length, 1);
  const recipe = recipeManifest.repositories[0];
  const release = pack.releases[0];
  assert(recipe && release);
  assert.equal(recipe.bundlePath, "recipes.bundle");
  assert.equal(owner(recipe.repository), owner(release.repository));
  assert(allowedSpecs.has(release.spec));
  assert.equal(release.target, "linux-ubuntu20.04-x86_64");
  assert.equal(release.spackVersion, "1.0.0");
  assert.equal(release.recipes.length, 1);
  const selection = release.recipes[0];
  assert(selection);
  assert.equal(
    selection.repositoryId,
    createHash("sha256").update(recipe.repository).digest("hex"),
  );
  assert((await lstat(join(recipePack, recipe.bundlePath))).isFile());
  assert.deepEqual((await readdir(materialPack)).sort(), ["blobs", "manifest.json"]);
  for (const file of pack.files) {
    assert.equal(file.path, `blobs/${file.blob.digest.slice("sha256:".length)}`);
    const info = await lstat(join(materialPack, file.path));
    assert(info.isFile() && info.size === file.blob.size);
  }
  assert.deepEqual(
    (await readdir(join(materialPack, "blobs"))).sort(),
    pack.files.map((file) => basename(file.path)).sort(),
  );
  return { result, recipePack, materialPack, recipe, pack, release, selection };
}

// Credentials remain in the browser; only read-only JSON responses leave this function.
async function getJson(page: Page, path: string): Promise<unknown> {
  const response = await page.evaluate(async (apiPath) => {
    const token = localStorage.getItem("kq_token");
    if (!token) return { status: 0, body: null };
    const result = await fetch(apiPath, {
      headers: { Authorization: `Bearer ${token}` },
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    if (!result.ok) return { status: result.status, body: null };
    return { status: result.status, body: await result.json() };
  }, path);
  assert.equal(response.status, 200);
  return response.body;
}

function isResponse(response: Response, path: string, method: string): boolean {
  const url = new URL(response.url());
  return (
    url.origin === "http://127.0.0.1:15173" &&
    url.pathname === path &&
    response.request().method() === method
  );
}

async function assertEmpty(page: Page, repository: string): Promise<void> {
  const catalog = SpackMaterialCatalogSchema.parse(
    await getJson(page, `${materialApi}?repository=${encodeURIComponent(repository)}`),
  );
  assert.equal(catalog.releases.length, 0);
}

async function selectMaterialPack(page: Page, manifest: string, directory: string): Promise<void> {
  const panel = page.getByTestId("spack-materials-panel");
  await panel.getByLabel(materialLabels.manifestFile, { exact: true }).setInputFiles(manifest);
  await expect(panel.getByRole("table", { name: materialLabels.queue })).toBeVisible();
  await expect(panel.getByLabel(materialLabels.directory, { exact: true })).toBeEnabled();
  await panel.getByLabel(materialLabels.directory, { exact: true }).setInputFiles(directory);
  await panel.getByRole("checkbox", { name: materialLabels.redistribution, exact: true }).check();
}

test("real artifact import through the application", async ({ page }) => {
  const fixture = await stage("inputs", inputs);
  const writes = { blobs: 0, releases: 0 };
  page.on("request", (request) => {
    if (request.method() !== "POST") return;
    const path = new URL(request.url()).pathname;
    if (path === `${materialApi}/blobs` || path === `${materialApi}/blob-uploads`) writes.blobs++;
    if (path === `${materialApi}/releases`) writes.releases++;
  });

  await stage("login", async () => {
    await page.addInitScript(() => localStorage.setItem("kq.lang", "en"));
    await page.goto("/login?redirect=%2Fcp%2Fsoftware");
    await page.getByTestId("login-email").fill("artifact-web-admin@example.test");
    await page.getByTestId("login-role").selectOption("super_admin");
    const [response] = await Promise.all([
      page.waitForResponse((item) => isResponse(item, "/platform/api/auth/login", "POST")),
      page.getByTestId("login-submit").click(),
    ]);
    assert.equal(response.status(), 200);
    await expect(page).toHaveURL("http://127.0.0.1:15173/cp/software");
    await expect(page.getByTestId("cp-layout")).toBeVisible();
    const capabilities = MeCapabilitiesSchema.parse(
      await getJson(page, "/platform/api/me/capabilities"),
    );
    assert.equal(capabilities.principal.role, "super_admin");
    assert(capabilities.principal.userId);
    assert(capabilities.capabilities.includes("software.publish"));
  });
  await stage("empty-store", () => assertEmpty(page, fixture.release.repository));

  await stage("recipe-import", async () => {
    const panel = page.getByTestId("recipe-repositories-panel");
    await stage("recipe-capture-install", () => observeRecipeReceipt(page));
    try {
      await stage("recipe-select-bundle", async () => {
        await panel
          .getByLabel(recipeLabels.files, { exact: true })
          .setInputFiles(join(fixture.recipePack, fixture.recipe.bundlePath));
      });
      await stage("recipe-namespace", async () => {
        await panel
          .getByRole("textbox", {
            name: recipeLabels.namespace.replace("{{file}}", fixture.recipe.bundlePath),
            exact: true,
          })
          .fill(fixture.recipe.repository);
      });
      await stage("recipe-submit-response", async () => {
        const [result] = await Promise.all([
          page.waitForResponse((item) => isResponse(item, recipeApi, "POST"), { timeout: 180_000 }),
          panel.getByRole("button", { name: recipeLabels.import, exact: true }).click(),
        ]);
        const status = result.status();
        const httpStage =
          recipeHttpStages.find((entry) => entry.status === status)?.stage ?? "recipe-http-other";
        await stage(httpStage, async () => {
          assert.equal(status, 201);
        });
      });
      await stage("recipe-summary", async () => {
        await expect(
          panel.getByRole("status").filter({ hasText: "1 imported, 0 failed" }),
        ).toBeVisible();
      });
      const payload = await stage("recipe-receipt-read", async () => {
        await expect
          .poll(() => page.evaluate(recipeReceiptReady, undefined, undefined, false), {
            timeout: 30_000,
          })
          .toBe(true);
        const receipt = await page.evaluate(observedRecipeReceipt, undefined, undefined, false);
        assert.equal(receipt.state, "captured");
        assert.equal(receipt.count, 1);
        return receipt.payload;
      });
      const imported = await stage("recipe-response-schema", async () =>
        RecipeRepositorySchema.parse(payload),
      );
      await stage("recipe-identity", async () => {
        assert.equal(imported.repository, fixture.recipe.repository);
        assert.equal(imported.id, fixture.selection.repositoryId);
        assert.equal(imported.activeCommit, null);
        const snapshot = imported.snapshots.find(
          (item) => item.commit === fixture.selection.commit,
        );
        assert(snapshot);
        assert(!snapshot.diagnostics.some((item) => item.severity === "error"));
      });
      const persisted = await stage("recipe-readback", async () =>
        RecipeRepositorySchema.parse(
          await getJson(
            page,
            `/software/api/spack/recipe-repositories/${fixture.selection.repositoryId}`,
          ),
        ),
      );
      await stage("recipe-receipt-match", async () => {
        assert.deepEqual(persisted, imported);
      });
    } finally {
      await stage("recipe-capture-cleanup", async () => {
        await page.evaluate(restoreRecipeReceipt, undefined, undefined, false);
      });
    }
  });

  let scratch: string | undefined;
  let binding: SpackMaterialBinding | undefined;
  try {
    for (const kind of ["missing-file", "extra-file"] as const) {
      await stage(kind, async () => {
        scratch ??= await mkdtemp(join(tmpdir(), "kq-artifact-web-"));
        const directory = join(scratch, kind);
        await mkdir(join(directory, "blobs"), { recursive: true });
        await copyFile(
          join(fixture.materialPack, "manifest.json"),
          join(directory, "manifest.json"),
        );
        for (const [index, file] of fixture.pack.files.entries()) {
          if (kind === "missing-file" && index === 0) continue;
          await copyFile(join(fixture.materialPack, file.path), join(directory, file.path));
        }
        if (kind === "extra-file") {
          await writeFile(join(directory, "unexpected.txt"), "artifact-negative-fixture\n");
        }
        const before = { ...writes };
        await selectMaterialPack(page, join(fixture.materialPack, "manifest.json"), directory);
        const panel = page.getByTestId("spack-materials-panel");
        const submit = panel.getByRole("button", { name: materialLabels.import, exact: true });
        const alert = panel.getByRole("alert");
        if (kind === "missing-file") {
          // A partial pack is valid when the repository already holds the omitted blobs.
          await submit.click();
          const omitted = fixture.pack.files[0];
          assert(omitted);
          await expect(alert).toHaveText(
            materialLabels.missingFiles.replace("{{paths}}", omitted.path),
          );
        } else {
          await expect(alert.filter({ hasText: materialLabels.invalidFiles })).toBeVisible();
          await expect(submit).toBeDisabled();
        }
        await assertEmpty(page, fixture.release.repository);
        assert.deepEqual(writes, before);
      });
    }

    binding = await stage("material-import", async () => {
      await selectMaterialPack(
        page,
        join(fixture.materialPack, "manifest.json"),
        fixture.materialPack,
      );
      const panel = page.getByTestId("spack-materials-panel");
      await stage("material-submit-response", async () => {
        const [response] = await Promise.all([
          page.waitForResponse((item) => isResponse(item, `${materialApi}/releases`, "POST"), {
            timeout: 240_000,
          }),
          panel.getByRole("button", { name: materialLabels.import, exact: true }).click(),
        ]);
        assert.equal(response.status(), 201);
      });
      await stage("material-summary", async () => {
        await expect(
          panel.getByRole("status").filter({ hasText: "1 published, 0 failed, 0 unconfirmed" }),
        ).toBeVisible();
        const expectedUploads = fixture.pack.files.reduce((count, { blob }) => {
          if (blob.size <= SPACK_MATERIAL_CHUNK_BYTES) return count + 1;
          // A fresh chunked upload opens the session, then sends one request per chunk.
          return count + 1 + Math.ceil(blob.size / SPACK_MATERIAL_CHUNK_BYTES);
        }, 0);
        assert.equal(writes.blobs, expectedUploads);
        assert.equal(writes.releases, 1);
      });
      const published = await stage("material-catalog-binding", async () => {
        const catalog = SpackMaterialCatalogSchema.parse(
          await getJson(
            page,
            `${materialApi}?repository=${encodeURIComponent(fixture.release.repository)}`,
          ),
        );
        assert.equal(catalog.releases.length, 1);
        const release = catalog.releases[0];
        assert(release);
        assert.equal(release.repository, fixture.release.repository);
        assert.equal(release.spec, fixture.release.spec);
        assert.equal(release.target, fixture.release.target);
        assert.equal(release.spackVersion, fixture.release.spackVersion);
        const result = SpackMaterialBindingSchema.parse({
          repositoryId: release.repositoryId,
          manifestDigest: release.manifestDigest,
        });
        assert.equal(
          result.repositoryId,
          createHash("sha256").update(fixture.release.repository).digest("hex"),
        );
        return result;
      });
      await stage("material-inspect", async () => {
        await panel
          .getByRole("table", { name: materialLabels.queue })
          .getByRole("button", { name: materialLabels.inspect, exact: true })
          .click();
        await expect(panel.getByTestId("material-release-detail")).toBeVisible();
        await expect(panel.getByLabel(materialLabels.repositoryId, { exact: true })).toHaveValue(
          published.repositoryId,
        );
        await expect(panel.getByLabel(materialLabels.manifestDigest, { exact: true })).toHaveValue(
          published.manifestDigest,
        );
      });
      return published;
    });

    await stage("readback", async () => {
      assert(binding);
      const manifest = SpackMaterialManifestSchema.parse(
        await getJson(
          page,
          `${materialApi}/${binding.repositoryId}/releases/${encodeURIComponent(binding.manifestDigest)}`,
        ),
      );
      assert.deepEqual(
        {
          ...manifest,
          recipes: manifest.recipes.map(({ repositoryId, commit, roots }) => ({
            repositoryId,
            commit,
            roots,
          })),
        },
        fixture.release,
      );
      const catalog = SpackMaterialCatalogSchema.parse(
        await getJson(
          page,
          `${materialApi}?repository=${encodeURIComponent(fixture.release.repository)}`,
        ),
      );
      assert.equal(catalog.releases.length, 1);
      assert.deepEqual(
        SpackMaterialBindingSchema.parse({
          repositoryId: catalog.releases[0]?.repositoryId,
          manifestDigest: catalog.releases[0]?.manifestDigest,
        }),
        binding,
      );
    });
  } finally {
    await stage("cleanup", async () => {
      if (scratch) await rm(scratch, { recursive: true, force: true });
    });
  }
  await stage("binding-output", async () => {
    const result = SpackMaterialBindingSchema.parse(binding);
    await writeFile(fixture.result, `${JSON.stringify(result)}\n`, { flag: "wx", mode: 0o600 });
  });
});
