import type { SpackCatalogPackage } from "../../lib/software-client";

export const SPACK_CATALOG_PAGE_SIZE = 24;

type CatalogIdentity = Pick<SpackCatalogPackage, "id" | "source" | "name" | "asset">;

export function catalogPackageId(pkg: CatalogIdentity) {
  return pkg.id ?? (pkg.source === "official" ? pkg.asset?.id : undefined);
}

export function catalogPackageKey(pkg: CatalogIdentity): string {
  return catalogPackageId(pkg) ?? `catalog:${pkg.source}:${pkg.name}`;
}
