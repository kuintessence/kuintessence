import type { SoftwareAssetSummary } from "@kuintessence/shared/browser";
import { ChevronLeft, ChevronRight, Star } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "../../lib/utils";
import { useFluentAppearance } from "../ThemeProvider";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { PaginationControls } from "../ui/pagination-controls";

export const WORKFLOW_TEMPLATE_PAGE_SIZE = 24;

export { favoriteKey } from "../../lib/software-favorites";
export function AssetStatusBadges({ asset }: { asset: SoftwareAssetSummary }) {
  const { t } = useTranslation();
  return (
    <>
      <Badge variant="outline">{t(`software.governance.kind.${asset.kind}`)}</Badge>
      <Badge variant="outline">{t(`software.governance.source.${asset.source}`)}</Badge>
      <Badge variant={asset.lifecycle === "published" ? "brand" : "outline"}>
        {t(`software.governance.lifecycle.${asset.lifecycle}`)}
      </Badge>
      {asset.lifecycle === "approved" && asset.visibility === "pending-review" && (
        <Badge variant="outline">{t("software.governance.forkRequired")}</Badge>
      )}
      {asset.visibility !== "pending-review" && (
        <Badge variant="outline">{t(`software.governance.visibility.${asset.visibility}`)}</Badge>
      )}
    </>
  );
}

export function ServerPagination({
  hasNext,
  page,
  setPage,
  footer = false,
  kind = "template",
  totalPages,
  shown,
  total,
}: {
  hasNext: boolean;
  page: number;
  setPage: (value: number) => void;
  footer?: boolean;
  kind?: "template" | "spack";
  totalPages?: number;
  shown: number;
  total: number;
}) {
  const { t } = useTranslation();
  const fluent = useFluentAppearance();
  if (fluent && !hasNext && page === 1) {
    return footer ? null : (
      <p className="text-sm text-muted-foreground">{t("common.total", { count: total })}</p>
    );
  }
  return (
    <div className="flex flex-col gap-2 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
      <span>{t("software.pageResultCount", { shown, total })}</span>
      <PaginationControls
        previous={{
          disabled: page <= 1,
          onClick: () => setPage(Math.max(1, page - 1)),
          "data-testid":
            kind === "spack" ? "software-spack-catalog-prev" : "software-template-previous-page",
          children: (
            <>
              <ChevronLeft />
              {t("software.manage.previousPage")}
            </>
          ),
        }}
        next={{
          disabled: !hasNext,
          onClick: () => setPage(page + 1),
          "data-testid":
            kind === "spack" ? "software-spack-catalog-next" : "software-template-next-page",
          children: (
            <>
              {t("software.manage.nextPage")}
              <ChevronRight />
            </>
          ),
        }}
      >
        <span className="font-mono text-[11px]">
          {t("software.manage.catalogPageStatus", {
            page,
            total: totalPages ?? Math.max(1, Math.ceil(total / WORKFLOW_TEMPLATE_PAGE_SIZE)),
          })}
        </span>
      </PaginationControls>
    </div>
  );
}

export function FavoriteButton({
  active,
  name,
  onClick,
}: {
  active: boolean;
  name: string;
  onClick: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Button
      type="button"
      variant="ghost"
      className="aria-pressed:bg-brand-soft aria-pressed:font-semibold aria-pressed:text-brand"
      size="sm"
      onClick={onClick}
      aria-pressed={active}
      aria-label={`${active ? t("software.unfavorite") : t("software.favorite")} ${name}`}
    >
      <Star className={cn(active && "fill-current")} />
    </Button>
  );
}
