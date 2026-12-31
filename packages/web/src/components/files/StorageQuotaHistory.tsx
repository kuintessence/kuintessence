import type { StorageQuotaRequestStatus, StorageScope } from "@kuintessence/shared/browser";
import { ChevronRight, Pencil } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { PaginationControls } from "../ui/pagination-controls";
import { formatQuota } from "./path-picker-utils";

export interface QuotaRequestRow {
  id: string;
  scope: StorageScope;
  scopeId: string;
  requestedQuotaBytes: number;
  requestedExpiresAt: string | null;
  grantExpired?: boolean;
  status: StorageQuotaRequestStatus;
  decisionNote?: string | null;
  decidedAt?: string | null;
  reason: string;
  createdAt: string;
}

const PAGE_SIZE = 5;

export function StorageQuotaHistory({
  requests,
  targetRequestId,
  onEdit,
}: {
  requests: QuotaRequestRow[];
  targetRequestId?: string;
  onEdit?: (request: QuotaRequestRow) => void;
}) {
  const { t, i18n } = useTranslation();
  const targetIndex =
    targetRequestId === undefined || targetRequestId === "latest"
      ? 0
      : requests.findIndex((request) => request.id === targetRequestId);
  const [selectedPage, setSelectedPage] = useState<number | null>(null);
  const pageCount = Math.ceil(requests.length / PAGE_SIZE);
  const page = Math.min(
    selectedPage ?? Math.floor(Math.max(0, targetIndex) / PAGE_SIZE),
    Math.max(0, pageCount - 1),
  );
  const start = page * PAGE_SIZE;
  const target = useRef<HTMLElement>(null);
  const targetId = requests[targetIndex]?.id;
  useEffect(() => {
    if (!targetId) return;
    const frame = requestAnimationFrame(() => target.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [targetId]);

  return (
    <section className="space-y-2">
      <h3 className="text-base font-semibold">{t("files.quota.requestHistory")}</h3>
      {targetRequestId !== undefined && !targetId && (
        <p role="alert" className="text-sm text-status-failed">
          {t("files.quota.requestMissing")}
        </p>
      )}
      <div className="divide-y divide-border">
        {requests.slice(start, start + PAGE_SIZE).map((request) => {
          const isTarget = request.id === targetId;
          return (
            <details key={request.id} open={isTarget} className="group">
              <summary
                ref={isTarget ? target : undefined}
                aria-current={isTarget || undefined}
                data-page-focus={isTarget || undefined}
                className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-sm py-2 text-sm hover:bg-muted/60 [&::-webkit-details-marker]:hidden"
              >
                <ChevronRight
                  aria-hidden
                  className="size-4 shrink-0 text-muted-foreground group-open:rotate-90"
                />
                <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-semibold tabular-nums">
                    {formatQuota(request.requestedQuotaBytes)}
                  </span>
                  <Badge
                    variant={
                      request.status === "approved"
                        ? "succeeded"
                        : request.status === "rejected"
                          ? "failed"
                          : request.status === "pending"
                            ? "pending"
                            : "outline"
                    }
                  >
                    {t(`files.quota.status.${request.status}`)}
                  </Badge>
                  {request.status === "approved" && request.grantExpired && (
                    <span className="text-muted-foreground">{t("files.quota.grantExpired")}</span>
                  )}
                  <time
                    dateTime={request.createdAt}
                    className="ml-auto text-xs text-muted-foreground tabular-nums"
                  >
                    {new Date(request.createdAt).toLocaleString(i18n?.language)}
                  </time>
                </span>
              </summary>
              <div className="space-y-3 pb-3 pl-6 pt-1 text-sm leading-5">
                <dl className="grid grid-cols-[fit-content(36%)_minmax(0,1fr)] gap-x-4 gap-y-2 [overflow-wrap:anywhere]">
                  {request.decidedAt && (
                    <>
                      <dt className="text-muted-foreground">
                        {t(
                          request.status === "cancelled"
                            ? "files.quota.withdrawnAt"
                            : "files.quota.decidedAt",
                        )}
                      </dt>
                      <dd>
                        <time dateTime={request.decidedAt}>
                          {new Date(request.decidedAt).toLocaleString(i18n?.language)}
                        </time>
                      </dd>
                    </>
                  )}
                  {request.decisionNote?.trim() && (
                    <>
                      <dt className="text-muted-foreground">{t("files.quota.decisionNote")}</dt>
                      <dd className="whitespace-pre-wrap font-medium">{request.decisionNote}</dd>
                    </>
                  )}
                  <dt className="text-xs leading-5 text-muted-foreground">
                    {t("settings.review.requestId")}
                  </dt>
                  <dd className="select-all font-mono text-xs leading-5 text-muted-foreground">
                    {request.id}
                  </dd>
                  <dt className="text-muted-foreground">{t("files.quota.requestedPeriod")}</dt>
                  <dd className="tabular-nums">
                    {request.requestedExpiresAt
                      ? new Date(request.requestedExpiresAt).toLocaleString(i18n?.language)
                      : t("settings.review.permanent")}
                  </dd>
                  <dt className="text-muted-foreground">{t("files.quota.reason")}</dt>
                  <dd className="whitespace-pre-wrap">{request.reason}</dd>
                </dl>
                {request.status === "rejected" && onEdit && (
                  <Button type="button" size="sm" variant="outline" onClick={() => onEdit(request)}>
                    <Pencil />
                    {t("files.quota.revise")}
                  </Button>
                )}
              </div>
            </details>
          );
        })}
      </div>
      {pageCount > 1 && (
        <PaginationControls
          className="justify-between border-t border-border pt-3"
          previous={{ disabled: page === 0, onClick: () => setSelectedPage(page - 1) }}
          next={{ disabled: page + 1 >= pageCount, onClick: () => setSelectedPage(page + 1) }}
        >
          {t("common.pagination.page", { page: page + 1, pages: pageCount })}
        </PaginationControls>
      )}
    </section>
  );
}
