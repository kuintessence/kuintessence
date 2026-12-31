import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { appTemplates, type PgDb, softwareAssets, spackCatalogSources } from "@kuintessence/db";
import type { LicensePolicy, SoftwareAssetSummary } from "@kuintessence/shared";
import {
  AppError,
  ErrorCode,
  LicensePolicySchema,
  SpackRecipePayloadSchema,
} from "@kuintessence/shared";
import { and, desc, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import catalog from "../data/spack-package-catalog.json";
import type { RbacPrincipal } from "./namespace";
import {
  platformPublicGrants,
  providerPrivateGrants,
  rowToSummary,
  type SoftwareAssetService,
} from "./software-asset-service";
import { parseSpackPackageFile, type SpackPackageMetadata } from "./spack-package-parser";
import { UpstreamVersionSnapshotService } from "./upstream-version-snapshot-service";

interface SpackCatalogData {
  source: string;
  sourceRepository: string;
  sourceRef: string;
  generatedAt: string;
  packageCount: number;
  packages: string[];
}

export type SpackCatalogSource = "upstream" | "official" | "vendor";
export type CustomSpackCatalogSource = Exclude<SpackCatalogSource, "upstream">;

export interface SpackCatalogPackage {
  id?: string;
  name: string;
  source: SpackCatalogSource;
  description?: string | null;
  tags: string[];
  metadata?: SpackPackageMetadata;
  asset?: SoftwareAssetSummary;
  defaultSpec?: string;
  licensePolicy?: LicensePolicy;
  createdAt?: string;
  ownerOrgId?: string | null;
}

export interface SpackCatalogQuery {
  ids?: string[];
  q?: string;
  limit?: number;
  page?: number;
  pageSize?: number;
  principal?: RbacPrincipal | null;
  source?: SpackCatalogSource | "all";
}

export interface SpackCatalogPackageInput {
  name: string;
  source: CustomSpackCatalogSource;
  description?: string;
  tags?: string[];
  packageFile?: string;
  expectedSourceDigest?: string | null;
}

const CATALOG_TAG = "spack-catalog";
const CATALOG_VERSION = "catalog";
const SOURCE_PREFIX = "source:";
const VENDOR_ORG_PREFIX = "vendor-org:";
const CATALOG_SOURCES = new Set<SpackCatalogSource>(["upstream", "official", "vendor"]);
const METADATA_FILE = join(
  dirname(fileURLToPath(import.meta.url)),
  "../data/spack-package-metadata.json",
);
const UPSTREAM_METADATA = loadUpstreamMetadata();
type PgTransaction = Parameters<Parameters<PgDb["transaction"]>[0]>[0];

export class SpackCatalogService {
  private readonly data = catalog as SpackCatalogData;
  private readonly snapshots: UpstreamVersionSnapshotService;

  constructor(
    private readonly db: PgDb,
    private readonly assets?: SoftwareAssetService,
  ) {
    this.snapshots = new UpstreamVersionSnapshotService(db);
  }

  syncUpstreamAssets() {
    if (!this.assets) return Promise.resolve({ created: 0, updated: 0, total: 0 });
    return this.assets.syncUpstreamPackages(
      this.data.packages.map((name) => ({ name, metadata: UPSTREAM_METADATA[name] })),
    );
  }

  snapshotUpstreamVersion(name: string, version: string, principal: RbacPrincipal) {
    return this.snapshots.snapshot({ name, version, principal });
  }

  supersedeLegacyUpstreamVersion(input: {
    name: string;
    version: string;
    legacyAssetId: string;
    legacyRevisionId: string;
    reason: string;
    principal: RbacPrincipal;
  }) {
    return this.snapshots.supersedeLegacy(input);
  }

  async list(input: SpackCatalogQuery = {}) {
    const pageSize = Math.max(1, Math.min(input.pageSize ?? input.limit ?? 24, 100));
    const page = Math.max(1, input.page ?? 1);
    const query = input.q?.trim().toLowerCase() ?? "";
    const source = input.source ?? "all";
    const customPackages = [
      ...(await this.listEcosystemPackages()),
      ...(await this.listCustomPackages()),
    ].filter((pkg) => isCatalogPackageVisible(pkg, input.principal ?? null));
    const selected = input.ids ? new Set(input.ids) : undefined;
    const custom = customPackages
      .filter(
        (pkg) =>
          !selected ||
          (pkg.id && selected.has(pkg.id)) ||
          (pkg.asset && selected.has(pkg.asset.id)) ||
          selected.has(`catalog:${pkg.source}:${pkg.name}`),
      )
      .filter((pkg) => source === "all" || pkg.source === source)
      .filter((pkg) => query.length === 0 || pkg.name.toLowerCase().includes(query));
    const upstream =
      source === "all" || source === "upstream" ? this.listUpstreamPackageNames(query) : [];
    const upstreamNames = selected
      ? upstream.filter((name) => selected.has(`catalog:upstream:${name}`))
      : upstream;
    const totalCount = custom.length + upstreamNames.length;
    const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
    const currentPage = Math.min(page, totalPages);
    const start = (currentPage - 1) * pageSize;
    const packages = await this.pagePackages(custom, upstreamNames, start, pageSize, query);
    return {
      source: this.data.source,
      sourceRepository: this.data.sourceRepository,
      sourceRef: this.data.sourceRef,
      generatedAt: this.data.generatedAt,
      packageCount: this.data.packageCount + customPackages.length,
      upstreamCount: this.data.packageCount,
      customCount: customPackages.length,
      totalCount,
      page: currentPage,
      pageSize,
      totalPages,
      hasNext: currentPage < totalPages,
      hasPrevious: currentPage > 1,
      packages,
    };
  }

  async create(data: SpackCatalogPackageInput, principal: RbacPrincipal, vendorOrgId?: string) {
    const ownerOrgId = resolveVendorOrgId(data.source, principal, vendorOrgId);
    assertCatalogWriteAllowed(data.source, principal, ownerOrgId);
    const metadata = parseOptionalPackageFile(data.packageFile);
    return this.db.transaction(async (tx) => {
      await reserveCatalogName(tx, data, ownerOrgId);
      const [row] = await tx
        .insert(appTemplates)
        .values({
          name: data.name,
          version: CATALOG_VERSION,
          description: data.description ?? null,
          spec: JSON.stringify({ packageFileMetadata: metadata }),
          specKind: "spack",
          tags: customPackageTags(data, ownerOrgId),
        })
        .returning();
      if (!row) throw new AppError(ErrorCode.INTERNAL_ERROR, "Insert returned no rows", 500);
      if (data.packageFile !== undefined) await savePackageSource(tx, row.id, data.packageFile);
      await this.syncCustomAsset(rowToPackage(row), principal, tx);
      return rowToPackage(row);
    });
  }

  async updateById(
    id: string,
    data: SpackCatalogPackageInput,
    principal: RbacPrincipal,
    vendorOrgId?: string,
  ) {
    const existing = await this.getCustomPackage(id);
    assertCatalogWriteAllowed(
      existing.source as CustomSpackCatalogSource,
      principal,
      existing.ownerOrgId,
    );
    if (data.source !== existing.source) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        "Spack catalog package source cannot be changed. Create a replacement package instead.",
        409,
      );
    }
    if (vendorOrgId !== undefined && vendorOrgId !== existing.ownerOrgId) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        "Spack catalog package organization cannot be changed. Create a replacement package instead.",
        409,
      );
    }
    return this.db.transaction(async (tx) => {
      if (data.name !== existing.name) {
        await reserveCatalogName(tx, data, existing.ownerOrgId, id);
      }
      if (data.packageFile !== undefined) {
        // Serialize source comparison and replacement, including the first write to a catalog-only row.
        await tx
          .select({ id: appTemplates.id })
          .from(appTemplates)
          .where(eq(appTemplates.id, id))
          .for("update");
        const [current] = await tx
          .select({ digest: spackCatalogSources.digest })
          .from(spackCatalogSources)
          .where(eq(spackCatalogSources.packageId, id));
        if (
          data.expectedSourceDigest !== undefined &&
          data.expectedSourceDigest !== (current?.digest ?? null)
        )
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            "The package source has changed. Reopen the editor before saving.",
            409,
          );
      }
      const [updated] = await tx
        .update(appTemplates)
        .set({
          name: data.name,
          version: CATALOG_VERSION,
          description: data.description ?? null,
          ...(data.packageFile === undefined
            ? {}
            : {
                spec: JSON.stringify({
                  packageFileMetadata: parseOptionalPackageFile(data.packageFile),
                }),
              }),
          specKind: "spack",
          tags: customPackageTags(data, existing.ownerOrgId),
          updatedAt: sql`now()`,
        })
        .where(eq(appTemplates.id, id))
        .returning();
      if (!updated) {
        throw new AppError(ErrorCode.NOT_FOUND, `Spack catalog package ${id} not found`, 404);
      }
      if (data.packageFile !== undefined) await savePackageSource(tx, id, data.packageFile);
      await this.syncCustomAsset(rowToPackage(updated), principal, tx);
      return rowToPackage(updated);
    });
  }

  async getSource(id: string, principal: RbacPrincipal) {
    const pkg = await this.getCustomPackage(id);
    assertCatalogWriteAllowed(pkg.source as CustomSpackCatalogSource, principal, pkg.ownerOrgId);
    const [source] = await this.db
      .select({ content: spackCatalogSources.content, digest: spackCatalogSources.digest })
      .from(spackCatalogSources)
      .where(eq(spackCatalogSources.packageId, id));
    return source ?? { content: null, digest: null };
  }

  async deleteById(id: string, principal: RbacPrincipal) {
    const existing = await this.getCustomPackage(id);
    assertCatalogWriteAllowed(
      existing.source as CustomSpackCatalogSource,
      principal,
      existing.ownerOrgId,
    );
    return this.db.transaction(async (tx) => {
      const [deleted] = await tx.delete(appTemplates).where(eq(appTemplates.id, id)).returning();
      if (!deleted) {
        throw new AppError(ErrorCode.NOT_FOUND, `Spack catalog package ${id} not found`, 404);
      }
      if (this.assets) {
        await this.assets
          .inTransaction(tx)
          .archiveLegacyAsset("spack-package", "legacyAppTemplateId", id, principal.sub);
      }
      return rowToPackage(deleted);
    });
  }

  private async getCustomPackage(id: string) {
    const [row] = await this.db.select().from(appTemplates).where(eq(appTemplates.id, id)).limit(1);
    if (!row || !isCatalogRow(row)) {
      throw new AppError(ErrorCode.NOT_FOUND, `Spack catalog package ${id} not found`, 404);
    }
    return rowToPackage(row);
  }

  private async listCustomPackages() {
    const rows = await this.db
      .select({ template: appTemplates, asset: softwareAssets })
      .from(appTemplates)
      .leftJoin(
        softwareAssets,
        and(
          eq(softwareAssets.kind, "spack-package"),
          isNull(softwareAssets.officialForkOfAssetId),
          sql`${softwareAssets.payload}->>'legacyAppTemplateId' = ${appTemplates.id}::text`,
        ),
      )
      .where(eq(appTemplates.specKind, "spack"))
      .orderBy(desc(appTemplates.createdAt), appTemplates.id);
    return rows.flatMap(({ template, asset }) => {
      if (!isCatalogRow(template)) return [];
      const pkg = rowToPackage(template);
      return [asset ? { ...pkg, asset: rowToSummary(asset) } : pkg];
    });
  }

  private listUpstreamPackageNames(query: string): string[] {
    return this.data.packages.filter(
      (name) => query.length === 0 || name.toLowerCase().includes(query),
    );
  }

  private async listEcosystemPackages(): Promise<SpackCatalogPackage[]> {
    const rows = await this.db
      .select()
      .from(softwareAssets)
      .where(
        and(
          eq(softwareAssets.kind, "spack-package"),
          eq(softwareAssets.source, "platform-fork"),
          eq(softwareAssets.lifecycle, "published"),
          eq(softwareAssets.visibility, "platform-public"),
          or(
            sql`${softwareAssets.provenance}->>'ecosystemKey' IS NOT NULL`,
            isNotNull(softwareAssets.officialForkOfAssetId),
          ),
        ),
      )
      .orderBy(desc(softwareAssets.createdAt), softwareAssets.id);
    return rows.map((row) => {
      const recipe = SpackRecipePayloadSchema.parse(row.payload.spack);
      if (row.officialForkOfAssetId && !row.provenance.ecosystemKey) {
        // The snapshot has its own identity and no editable app-template ID.
        const metadata = catalogMetadataSchema.safeParse(recipe.metadata);
        const license = LicensePolicySchema.safeParse(row.provenance.licensePolicy);
        return {
          name: row.name,
          source: "official" as const,
          tags: [],
          metadata: recipe.packageFile ? parseSpackPackageFile(recipe.packageFile) : metadata.data,
          defaultSpec: recipe.defaultSpec ?? row.name,
          asset: rowToSummary(row),
          licensePolicy: license.data,
          createdAt: row.createdAt.toISOString(),
        };
      }
      const licensePolicy = LicensePolicySchema.parse(row.provenance.licensePolicy);
      const metadata = recipe.packageFile
        ? parseSpackPackageFile(recipe.packageFile)
        : {
            name: recipe.packageName,
            licenses: licensePolicy.identifiers.map((identifier) => identifier.value),
            maintainers: [],
            versions: [row.version],
            variants: recipe.variants.map((name) => ({ name, values: [] })),
            dependencies: recipe.dependencies,
            provides: recipe.providers,
            conflicts: [],
          };
      return {
        // Signed assets have no mutable app-template ID; changes go through release import.
        name: row.name,
        source: "official",
        tags: [],
        metadata,
        defaultSpec: recipe.defaultSpec ?? `${recipe.packageName}@${row.version}`,
        asset: rowToSummary(row),
        licensePolicy,
        createdAt: row.createdAt.toISOString(),
      };
    });
  }

  private async pagePackages(
    custom: SpackCatalogPackage[],
    upstreamNames: string[],
    start: number,
    pageSize: number,
    query: string,
  ): Promise<SpackCatalogPackage[]> {
    // Rank before slicing. Short package names such as "r" can have thousands of partial matches.
    const matches = [...custom, ...upstreamNames];
    if (query) {
      const rank = (entry: SpackCatalogPackage | string) => {
        const name = typeof entry === "string" ? entry : entry.name;
        return name.toLowerCase() === query ? 0 : 1;
      };
      matches.sort((left, right) => rank(left) - rank(right));
    }
    const page = matches.slice(start, start + pageSize).map((entry): SpackCatalogPackage => {
      if (typeof entry !== "string") return entry;
      const metadata = UPSTREAM_METADATA[entry];
      return {
        name: entry,
        source: "upstream",
        tags: [],
        ...(metadata ? { metadata } : {}),
      };
    });
    return this.enrichAssets(page);
  }

  private async enrichAssets(packages: SpackCatalogPackage[]): Promise<SpackCatalogPackage[]> {
    const enriched: SpackCatalogPackage[] = [];
    for (const pkg of packages) {
      if (pkg.asset || pkg.id) {
        enriched.push(pkg);
        continue;
      }
      const asset = await this.findCatalogAsset(pkg);
      enriched.push(asset ? { ...pkg, asset: rowToSummary(asset) } : pkg);
    }
    return enriched;
  }

  private async findCatalogAsset(pkg: SpackCatalogPackage) {
    const [row] = await this.db
      .select()
      .from(softwareAssets)
      .where(
        and(
          eq(softwareAssets.kind, "spack-package"),
          eq(softwareAssets.name, pkg.name),
          eq(softwareAssets.version, "upstream"),
          eq(softwareAssets.source, "official-upstream"),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  private async syncCustomAsset(
    pkg: SpackCatalogPackage,
    principal: RbacPrincipal,
    tx: PgTransaction,
  ) {
    if (!this.assets || !pkg.id) return;
    const ownerOrgId = pkg.source === "vendor" ? (pkg.ownerOrgId ?? null) : null;
    const userId = uuidOrNull(principal.sub);
    const defaultSpec = pkg.name;
    await this.assets.inTransaction(tx).upsertAsset({
      kind: "spack-package",
      name: pkg.name,
      version: "catalog",
      source: pkg.source === "official" ? "platform-fork" : "cp-private",
      lifecycle: pkg.source === "official" ? "published" : "draft",
      visibility: pkg.source === "official" ? "platform-public" : "private",
      trustedForGlobalUse: pkg.source === "official",
      ownerUserId: userId,
      ownerOrgId,
      providerOrgId: ownerOrgId,
      supplierUserId: pkg.source === "vendor" ? userId : null,
      supplierOrgId: ownerOrgId,
      createdBy: userId,
      legacyRef: { field: "legacyAppTemplateId", value: pkg.id },
      payload: {
        kind: "spack-package",
        legacyAppTemplateId: pkg.id,
        spack: {
          packageName: pkg.name,
          metadata: metadataRecord(pkg.metadata),
          defaultSpec,
          dependencies: metadataStringArray(pkg.metadata?.dependencies),
          providers: metadataStringArray(pkg.metadata?.provides),
          variants: metadataVariantNames(pkg.metadata?.variants),
        },
      },
      provenance: {
        source: pkg.source === "official" ? "platform-fork" : "cp-private",
        ...(userId ? { supplierUserId: userId } : {}),
        ...(ownerOrgId ? { supplierOrgId: ownerOrgId } : {}),
      },
      grants:
        pkg.source === "official"
          ? platformPublicGrants()
          : ownerOrgId
            ? providerPrivateGrants(ownerOrgId)
            : [],
    });
  }
}

const catalogMetadataSchema = z.object({
  name: z.string().optional(),
  homepage: z.string().optional(),
  licenses: z.array(z.string()),
  maintainers: z.array(z.string()),
  versions: z.array(z.string()),
  variants: z.array(
    z.object({
      name: z.string(),
      default: z.string().optional(),
      description: z.string().optional(),
      values: z.array(z.string()),
    }),
  ),
  dependencies: z.array(z.string()),
  provides: z.array(z.string()),
  conflicts: z.array(z.string()),
});

async function reserveCatalogName(
  tx: PgTransaction,
  data: SpackCatalogPackageInput,
  ownerOrgId?: string | null,
  editingId?: string,
) {
  const identity = JSON.stringify(["spack-catalog", data.source, ownerOrgId ?? null, data.name]);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${identity}, 0))`);
  const matches = await tx
    .select({ id: appTemplates.id, tags: appTemplates.tags })
    .from(appTemplates)
    .where(and(eq(appTemplates.name, data.name), eq(appTemplates.specKind, "spack")));
  const conflict = matches.some(
    (row) =>
      row.id !== editingId &&
      row.tags.includes(CATALOG_TAG) &&
      readSource(row.tags) === data.source &&
      (!ownerOrgId || row.tags.includes(`${VENDOR_ORG_PREFIX}${ownerOrgId}`)),
  );
  if (conflict) {
    throw new AppError(ErrorCode.VALIDATION_ERROR, "Spack catalog package already exists", 409, {
      reason: "SPACK_CATALOG_NAME_CONFLICT",
    });
  }
}

async function savePackageSource(tx: PgTransaction, packageId: string, content: string) {
  const digest = createHash("sha256").update(content).digest("hex");
  await tx
    .insert(spackCatalogSources)
    .values({ packageId, content, digest })
    .onConflictDoUpdate({ target: spackCatalogSources.packageId, set: { content, digest } });
}

export function isCatalogPackageVisible(
  pkg: SpackCatalogPackage,
  principal: RbacPrincipal | null,
): boolean {
  const platform = principal?.role === "super_admin" || principal?.role === "platform_admin";
  if (platform || pkg.source === "upstream") return true;
  const published = pkg.asset?.lifecycle === "published" && pkg.asset.visibility !== "hidden";
  if (pkg.source === "official")
    return !pkg.asset || (published && pkg.asset.visibility === "platform-public");
  if (published && pkg.asset?.visibility === "platform-public") return true;
  if (!principal || !pkg.ownerOrgId || !principal.orgIds.includes(pkg.ownerOrgId)) return false;
  return published || principal.role === "org_admin" || pkg.asset?.ownerUserId === principal.sub;
}

function uuidOrNull(value: string): string | null {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    ? value
    : null;
}

function loadUpstreamMetadata(): Record<string, SpackPackageMetadata> {
  return JSON.parse(readFileSync(METADATA_FILE, "utf8")) as Record<string, SpackPackageMetadata>;
}

function assertCatalogWriteAllowed(
  source: CustomSpackCatalogSource,
  principal: RbacPrincipal,
  ownerOrgId?: string | null,
) {
  if (
    source === "official" &&
    principal.role !== "super_admin" &&
    principal.role !== "platform_admin"
  ) {
    throw new AppError(
      ErrorCode.FORBIDDEN,
      "official Spack catalog packages require platform_admin+",
      403,
    );
  }
  if (
    source === "vendor" &&
    principal.role !== "super_admin" &&
    principal.role !== "platform_admin" &&
    principal.role !== "org_admin"
  ) {
    throw new AppError(
      ErrorCode.FORBIDDEN,
      "vendor Spack catalog packages require org_admin+",
      403,
    );
  }
  if (
    source === "vendor" &&
    principal.role === "org_admin" &&
    (!ownerOrgId || !principal.orgIds.includes(ownerOrgId))
  ) {
    throw new AppError(
      ErrorCode.FORBIDDEN,
      "vendor Spack catalog package belongs to another organization",
      403,
    );
  }
}

function customPackageTags(data: SpackCatalogPackageInput, ownerOrgId?: string | null): string[] {
  const tags = new Set([CATALOG_TAG, `${SOURCE_PREFIX}${data.source}`]);
  for (const tag of data.tags ?? []) {
    const trimmed = tag.trim();
    if (
      trimmed.length > 0 &&
      trimmed !== CATALOG_TAG &&
      !trimmed.startsWith(SOURCE_PREFIX) &&
      !trimmed.startsWith(VENDOR_ORG_PREFIX)
    ) {
      tags.add(trimmed);
    }
  }
  if (data.source === "vendor") {
    if (ownerOrgId) tags.add(`${VENDOR_ORG_PREFIX}${ownerOrgId}`);
  }
  return [...tags];
}

function resolveVendorOrgId(
  source: CustomSpackCatalogSource,
  principal: RbacPrincipal,
  orgId: string | undefined,
): string | undefined {
  if (source !== "vendor") return undefined;
  if (!orgId) {
    throw new AppError(
      ErrorCode.VALIDATION_ERROR,
      "vendor Spack catalog packages require an explicit orgId",
      422,
    );
  }
  if (
    principal.role !== "super_admin" &&
    principal.role !== "platform_admin" &&
    !principal.orgIds.includes(orgId)
  ) {
    throw new AppError(ErrorCode.FORBIDDEN, "Organization namespace is outside scope", 403);
  }
  return orgId;
}

function isCatalogRow(row: typeof appTemplates.$inferSelect): boolean {
  return row.tags.includes(CATALOG_TAG);
}

function rowToPackage(row: typeof appTemplates.$inferSelect): SpackCatalogPackage {
  const source = readSource(row.tags);
  return {
    id: row.id,
    name: row.name,
    source,
    description: row.description,
    tags: row.tags.filter(
      (tag) =>
        tag !== CATALOG_TAG && !tag.startsWith(SOURCE_PREFIX) && !tag.startsWith(VENDOR_ORG_PREFIX),
    ),
    ...(readMetadata(row.spec) ? { metadata: readMetadata(row.spec) } : {}),
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
    ownerOrgId: row.tags
      .find((tag) => tag.startsWith(VENDOR_ORG_PREFIX))
      ?.slice(VENDOR_ORG_PREFIX.length),
  };
}

function metadataStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function metadataVariantNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      if (typeof item === "string") return item;
      if (
        typeof item === "object" &&
        item !== null &&
        typeof (item as { name?: unknown }).name === "string"
      ) {
        return (item as { name: string }).name;
      }
      return null;
    })
    .filter((item): item is string => item !== null);
}

function metadataRecord(metadata: SpackPackageMetadata | undefined): Record<string, unknown> {
  return metadata ? { ...metadata } : {};
}

function readSource(tags: string[]): CustomSpackCatalogSource {
  const value = tags.find((tag) => tag.startsWith(SOURCE_PREFIX))?.slice(SOURCE_PREFIX.length);
  if (value === "official" || value === "vendor") return value;
  if (value && CATALOG_SOURCES.has(value as SpackCatalogSource)) return "official";
  return "official";
}

function parseOptionalPackageFile(source: string | undefined): SpackPackageMetadata | undefined {
  const trimmed = source?.trim();
  return trimmed ? parseSpackPackageFile(trimmed) : undefined;
}

function readMetadata(spec: string): SpackPackageMetadata | undefined {
  try {
    const parsed = JSON.parse(spec) as { packageFileMetadata?: SpackPackageMetadata };
    return parsed.packageFileMetadata;
  } catch {
    return undefined;
  }
}
