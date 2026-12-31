import { Boxes, Check, ChevronLeft, ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  SpackCatalog,
  SpackCatalogPackage,
  SpackCatalogSourceFilter,
} from "../../lib/software-client";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Dialog, DialogBody, DialogContent, DialogHeader, DialogTitle } from "../ui/dialog";
import { PaginationControls } from "../ui/pagination-controls";
import { SearchInput } from "../ui/search-input";
import { SmallEmpty } from "./SmallEmpty";
import { sourceLabel } from "./software-fields";
import { catalogPackageKey } from "./spack-catalog";

export function CatalogPackagePickerField({
  disabled = false,
  onOpen,
  selected,
}: {
  disabled?: boolean;
  onOpen: () => void;
  selected: SpackCatalogPackage | null;
}) {
  const { t } = useTranslation();
  return (
    <div
      className="flex min-w-0 flex-col gap-2 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between"
      data-testid="software-usecase-package-field"
    >
      <div className="kq-form-field text-sm">
        <div className="kq-field-label">{t("software.manage.selectedCatalogPackage")}</div>
        {selected ? (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="break-all font-mono text-sm font-semibold">{selected.name}</span>
            <Badge variant={selected.source === "upstream" ? "outline" : "brand"}>
              {sourceLabel(t, selected.source)}
            </Badge>
          </div>
        ) : (
          <div className="text-muted-foreground">{t("software.manage.noSoftwareOption")}</div>
        )}
      </div>
      <Button
        type="button"
        variant="outline"
        aria-haspopup="dialog"
        onClick={onOpen}
        disabled={disabled}
        data-testid="software-usecase-open-package-picker"
      >
        <Boxes />
        {selected
          ? t("software.manage.changeCatalogPackage")
          : t("software.manage.chooseCatalogPackage")}
      </Button>
    </div>
  );
}

export function SpackCatalogPickerDialog({
  catalog,
  onOpenChange,
  onSelect,
  open,
  search,
  selected,
  setPage,
  setSearch,
  setSource,
  source,
}: {
  catalog: SpackCatalog | null;
  onOpenChange: (value: boolean) => void;
  onSelect: (pkg: SpackCatalogPackage) => void;
  open: boolean;
  search: string;
  selected: SpackCatalogPackage | null;
  setPage: (value: number) => void;
  setSearch: (value: string) => void;
  setSource: (value: SpackCatalogSourceFilter) => void;
  source: SpackCatalogSourceFilter;
}) {
  const { t } = useTranslation();
  const packages = catalog?.packages ?? [];
  const selectedKey = selected ? catalogPackageKey(selected) : null;
  const choose = (pkg: SpackCatalogPackage) => {
    onSelect(pkg);
    onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="h-[min(88vh,900px)] w-[min(calc(100vw-1rem),1120px)]"
        data-testid="software-usecase-package-picker"
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle>{t("software.manage.packagePickerTitle")}</DialogTitle>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
            <SearchInput
              aria-label={t("software.manage.catalogSearch")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("software.manage.catalogSearch")}
              data-testid="software-usecase-catalog-search"
            />
            <div
              className="kq-fill-row gap-1.5 max-[24rem]:grid max-[24rem]:grid-cols-2"
              data-testid="software-usecase-source-filters"
            >
              {(["all", "upstream", "official", "vendor"] satisfies SpackCatalogSourceFilter[]).map(
                (item) => (
                  <Button
                    key={item}
                    type="button"
                    variant={source === item ? "default" : "outline"}
                    aria-pressed={source === item}
                    className="px-3"
                    onClick={() => setSource(item)}
                  >
                    {sourceLabel(t, item)}
                  </Button>
                ),
              )}
            </div>
          </div>
          <CatalogPickerPagination catalog={catalog} onPageChange={setPage} />
          <div
            key={JSON.stringify([search, source, catalog?.page])}
            className="grid min-h-32 flex-1 auto-rows-max content-start gap-x-6 overflow-auto overscroll-contain border-t border-border md:grid-cols-2"
            aria-busy={!catalog}
            data-testid="software-usecase-catalog-grid"
          >
            {!catalog ? null : packages.length === 0 ? (
              <div className="col-span-full">
                <SmallEmpty icon={<Boxes />} text={t("software.manage.catalogNoMatches")} />
              </div>
            ) : (
              packages.map((pkg) => {
                const key = catalogPackageKey(pkg);
                const active = key === selectedKey;
                return (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={active}
                    className="flex min-w-0 items-center justify-between gap-3 border-b border-border px-2 py-3 text-left hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-pressed:bg-brand-soft"
                    onClick={() => choose(pkg)}
                    data-testid={`software-usecase-catalog-package-${pkg.source}-${pkg.name}`}
                  >
                    <span className="grid min-w-0 gap-1 [overflow-wrap:anywhere]">
                      <span className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
                        <span className="font-mono text-sm font-semibold text-foreground">
                          {pkg.name}
                        </span>
                        {sourceLabel(t, pkg.source)}
                        {pkg.ownerOrgId && <span>{pkg.ownerOrgId}</span>}
                      </span>
                      {pkg.description && (
                        <span className="line-clamp-2 text-xs text-muted-foreground">
                          {pkg.description}
                        </span>
                      )}
                      {pkg.metadata && (
                        <span className="flex flex-wrap gap-x-3 text-xs tabular-nums text-muted-foreground">
                          <span>
                            {t("software.manage.versionCount", {
                              count: pkg.metadata.versions.length,
                            })}
                          </span>
                          <span>
                            {t("software.manage.variantCount", {
                              count: pkg.metadata.variants.length,
                            })}
                          </span>
                        </span>
                      )}
                      {pkg.tags.length > 0 && (
                        <span className="flex flex-wrap gap-1">
                          {pkg.tags.map((tag) => (
                            <Badge key={tag} variant="outline">
                              {tag}
                            </Badge>
                          ))}
                        </span>
                      )}
                    </span>
                    <span className="flex shrink-0 items-center gap-1 text-sm font-medium text-brand">
                      {active && <Check aria-hidden="true" className="size-4" />}
                      {t(active ? "software.manage.selected" : "software.manage.choose")}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

function CatalogPickerPagination({
  catalog,
  onPageChange,
}: {
  catalog: SpackCatalog | null;
  onPageChange: (value: number) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
      <div role="status" className="text-xs text-muted-foreground tabular-nums">
        {catalog
          ? t("software.manage.catalogResultCount", {
              shown: catalog.packages.length,
              total: catalog.totalCount,
            })
          : t("common.loading")}
      </div>
      {catalog ? (
        <PaginationControls
          previous={{
            disabled: !catalog.hasPrevious,
            onClick: () => onPageChange(Math.max(1, catalog.page - 1)),
            "data-testid": "software-usecase-catalog-prev",
            children: (
              <>
                <ChevronLeft />
                {t("software.manage.previousPage")}
              </>
            ),
          }}
          next={{
            disabled: !catalog.hasNext,
            onClick: () => onPageChange(catalog.page + 1),
            "data-testid": "software-usecase-catalog-next",
            children: (
              <>
                {t("software.manage.nextPage")}
                <ChevronRight />
              </>
            ),
          }}
        >
          <span className="text-xs text-muted-foreground tabular-nums">
            {t("software.manage.catalogPageStatus", {
              page: catalog.page,
              total: catalog.totalPages,
            })}
          </span>
        </PaginationControls>
      ) : null}
    </div>
  );
}
