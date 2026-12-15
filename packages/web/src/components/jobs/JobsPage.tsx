import { useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../lib/api-client";
import { toUserFacingError } from "../../lib/user-facing-error";
import { ListPageHeader } from "../ListPageHeader";
import { useFluentAppearance } from "../ThemeProvider";
import { Button } from "../ui/button";
import { ErrorState, LoadingState } from "../ui/content-state";
import { PageShell } from "../ui/page";
import { PaginationControls } from "../ui/pagination-controls";
import { ImportJobJsonDialog } from "./ImportJobJsonDialog";
import { JobDetailSheet } from "./JobDetailSheet";
import { JobsTable } from "./JobsTable";
import { JobActions, JobsToolbar } from "./JobsToolbar";
import { SubmitJobDialog } from "./SubmitJobDialog";
import type { AccessScopeFilter, JobRow, StatusFilter } from "./types";

interface JobsResp {
  jobs: JobRow[];
  total?: number;
  limit?: number;
  offset?: number;
}

const ACTIVE_REFETCH_MS = 5_000;
const IDLE_REFETCH_MS = 30_000;
const PAGE_SIZE = 25;

function isActiveStatus(status: string): boolean {
  const s = status.toUpperCase();
  return s === "PENDING" || s === "QUEUED" || s === "RUNNING";
}

export function jobsPath(input: {
  pageIndex: number;
  search: string;
  status: StatusFilter;
  scope: AccessScopeFilter;
  agentId?: string;
}): string {
  const params = new URLSearchParams({
    limit: String(PAGE_SIZE),
    offset: String(input.pageIndex * PAGE_SIZE),
    scope: input.scope,
  });
  const query = input.search.trim();
  if (query.length > 0) params.set("q", query);
  if (input.status !== "ALL") params.set("status", input.status.toLowerCase());
  if (input.agentId) params.set("agentId", input.agentId);
  return `/jobs?${params.toString()}`;
}

export interface JobsPageProps {
  agentId?: string;
  onClearAgentFilter?: () => void;
}

export function JobsPage({ agentId, onClearAgentFilter }: JobsPageProps = {}) {
  const { t } = useTranslation();
  const fluent = useFluentAppearance();
  const [search, setSearch] = useState<string>("");
  const [status, setStatus] = useState<StatusFilter>(() =>
    new URLSearchParams(window.location.search).get("status") === "failed" ? "FAILED" : "ALL",
  );
  const [scope, setScope] = useState<AccessScopeFilter>("all");
  const [submitOpen, setSubmitOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [openUsecasePicker, setOpenUsecasePicker] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [pageIndex, setPageIndex] = useState(0);
  const handleOpenJob = useCallback((job: JobRow) => {
    setActiveId(job.id);
    setSheetOpen(true);
  }, []);

  const queryPath = useMemo(
    () => jobsPath({ pageIndex, search, status, scope, agentId }),
    [agentId, pageIndex, search, status, scope],
  );

  const jobsQ = useQuery({
    queryKey: ["jobs-list", pageIndex, search, status, scope, agentId ?? null],
    queryFn: () => api.get<JobsResp>(queryPath),
    // Keep the table mounted during filtering, never across access scopes or agents.
    placeholderData: (previous, previousQuery) => {
      if (!previousQuery) return undefined;
      const [, previousPage, , , previousScope, previousAgent] = previousQuery.queryKey;
      if (
        previousPage !== pageIndex ||
        previousScope !== scope ||
        previousAgent !== (agentId ?? null)
      ) {
        return undefined;
      }
      return previous;
    },
    refetchInterval: (q) => {
      const data = q.state.data;
      const hasActive = data?.jobs?.some((j) => isActiveStatus(j.status));
      return hasActive ? ACTIVE_REFETCH_MS : IDLE_REFETCH_MS;
    },
  });

  const loadError = jobsQ.error as Error | null;
  const jobs = loadError ? [] : (jobsQ.data?.jobs ?? []);
  const total = loadError ? 0 : (jobsQ.data?.total ?? jobs.length);
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pageStart = total === 0 ? 0 : pageIndex * PAGE_SIZE + 1;
  const pageEnd = Math.min(total, pageIndex * PAGE_SIZE + jobs.length);

  useEffect(() => {
    if (!jobsQ.data || jobsQ.isPlaceholderData) {
      return;
    }
    if (pageIndex > 0 && pageIndex >= pageCount) {
      setPageIndex(pageCount - 1);
    }
  }, [jobsQ.data, jobsQ.isPlaceholderData, pageCount, pageIndex]);

  useEffect(() => {
    if (!loadError) return;
    setActiveId(null);
    setSheetOpen(false);
  }, [loadError]);

  const actions = {
    onSubmitJob: () => {
      if (loadError) return;
      setOpenUsecasePicker(false);
      setSubmitOpen(true);
    },
    onImportJson: () => {
      if (loadError) return;
      setImportOpen(true);
    },
    onCreateFromUsecase: () => {
      if (loadError) return;
      setOpenUsecasePicker(true);
      setSubmitOpen(true);
    },
    actionsDisabled: Boolean(loadError),
  };
  const count = (
    <span
      className="font-mono text-[11px] text-muted-foreground tabular-nums fluent:font-sans fluent:text-sm"
      data-testid="jobs-count"
    >
      {t("jobs.countHint", {
        visible: jobsQ.isSuccess ? jobs.length : "—",
        total: jobsQ.isSuccess ? total : "—",
      })}
    </span>
  );
  return (
    <PageShell className="kq-list-page" data-testid="jobs-page" aria-busy={jobsQ.isFetching}>
      <ListPageHeader
        mapId="G01"
        onOpen={(node) => {
          if (node.id === "g01.n2" || node.id === "g01.n3") {
            setSubmitOpen(true);
            return true;
          }
          return false;
        }}
        title={t("jobs.title")}
        actions={
          fluent ? (
            <div className="flex items-center justify-end">
              <JobActions {...actions} />
            </div>
          ) : (
            count
          )
        }
      />
      <div className="kq-list-surface space-y-5 fluent:space-y-2">
        <section className="py-3 sm:py-4 fluent:py-0">
          <JobsToolbar
            search={search}
            onSearchChange={(next) => {
              setSearch(next);
              setPageIndex(0);
            }}
            status={status}
            onStatusChange={(next) => {
              setStatus(next);
              setPageIndex(0);
            }}
            scope={scope}
            onScopeChange={(next) => {
              setScope(next);
              setPageIndex(0);
            }}
            {...actions}
          />
        </section>
        {agentId ? (
          <div
            className="flex min-w-0 items-center justify-between gap-3 py-2 text-sm"
            data-testid="jobs-agent-filter"
          >
            <span className="min-w-0 break-all">{t("jobs.agentFilter.active", { agentId })}</span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-11 w-11 shrink-0 sm:h-9 sm:w-9"
              aria-label={t("jobs.agentFilter.clear")}
              title={t("jobs.agentFilter.clear")}
              onClick={onClearAgentFilter}
              data-testid="jobs-agent-filter-clear"
            >
              <X />
            </Button>
          </div>
        ) : null}

        {loadError ? (
          <ErrorState
            data-testid="jobs-list-error"
            data-state="open"
            className="kq-motion kq-motion--notice"
            actions={
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void jobsQ.refetch()}
                disabled={jobsQ.isFetching}
              >
                {t("globalError.retry")}
              </Button>
            }
          >
            {toUserFacingError(
              loadError,
              t("jobs.loadFailed", { defaultValue: "无法加载作业列表，请稍后重试。" }),
            )}
          </ErrorState>
        ) : null}

        {jobsQ.isLoading ? (
          <LoadingState
            data-testid="jobs-list-loading"
            className=" border-b border-border px-4 py-16"
          >
            {t("jobs.loading")}
          </LoadingState>
        ) : loadError ? null : (
          <div data-testid="jobs-pagination" className="relative space-y-5 fluent:space-y-3">
            {jobsQ.isPlaceholderData && (
              <span
                role="status"
                className="absolute inset-x-0 top-0 z-10 h-0.5 bg-brand motion-safe:animate-pulse"
              >
                <span className="sr-only">{t("jobs.loading")}</span>
              </span>
            )}
            <div
              inert={jobsQ.isPlaceholderData}
              className="motion-safe:transition-opacity inert:opacity-50"
            >
              <JobsTable jobs={jobs} onRowClick={handleOpenJob} />
            </div>
            {(!fluent || pageCount > 1) && (
              <div
                className="flex flex-col gap-2 border-border py-2 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between"
                aria-live="polite"
              >
                <span className="tabular-nums" data-testid="jobs-pagination-range">
                  {t("jobs.pagination.range", {
                    start: pageStart,
                    end: pageEnd,
                    total,
                    defaultValue: `${pageStart}-${pageEnd} / ${total}`,
                  })}
                </span>
                <PaginationControls
                  previous={{
                    disabled: pageIndex === 0 || jobsQ.isFetching,
                    onClick: () => setPageIndex((current) => Math.max(0, current - 1)),
                    "data-testid": "jobs-prev-page",
                    children: t("jobs.pagination.previous", { defaultValue: "上一页" }),
                  }}
                  next={{
                    disabled: pageIndex + 1 >= pageCount || jobsQ.isFetching,
                    onClick: () => setPageIndex((current) => Math.min(pageCount - 1, current + 1)),
                    "data-testid": "jobs-next-page",
                    children: t("jobs.pagination.next", { defaultValue: "下一页" }),
                  }}
                >
                  <span
                    className="min-w-20 text-center text-xs tabular-nums"
                    data-testid="jobs-page-index"
                  >
                    {t("jobs.pagination.page", {
                      page: pageIndex + 1,
                      pages: pageCount,
                      defaultValue: `${pageIndex + 1} / ${pageCount}`,
                    })}
                  </span>
                </PaginationControls>
              </div>
            )}
          </div>
        )}

        {fluent && pageCount === 1 && (
          <div aria-live="polite" className="kq-list-summary">
            {count}
          </div>
        )}
      </div>
      <JobDetailSheet
        jobId={activeId}
        open={sheetOpen}
        onOpenChange={(o) => {
          setSheetOpen(o);
          if (!o) setActiveId(null);
        }}
      />

      <ImportJobJsonDialog open={importOpen} onOpenChange={setImportOpen} />
      <SubmitJobDialog
        open={submitOpen}
        onOpenChange={(next) => {
          setSubmitOpen(next);
          if (!next) setOpenUsecasePicker(false);
        }}
        openUsecasePickerOnOpen={openUsecasePicker}
      />
    </PageShell>
  );
}
