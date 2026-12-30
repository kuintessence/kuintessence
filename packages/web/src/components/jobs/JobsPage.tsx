import { useQuery } from "@tanstack/react-query";
import { Inbox, X } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useActiveOrganizationId } from "../../lib/active-organization";
import { api } from "../../lib/api-client";
import { getAuthState } from "../../lib/auth";
import { compactUuid, statusLabel } from "../../lib/format";
import { jobSubmitDraftStorageKey, loadJobSubmitDraft } from "../../lib/job-submit-draft";
import { useReloadSnapshot } from "../../lib/use-list-history";
import { useOrganizationName } from "../../lib/use-organization-name";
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
import type { AccessScopeFilter, JobReceipt, JobRow, JobView, StatusFilter } from "./types";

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

interface JobListFilters {
  pageIndex: number;
  search: string;
  status: StatusFilter;
  scope: AccessScopeFilter;
  jobView?: JobView;
  agentId?: string;
}

interface JobListSnapshot extends JobListOrigin {
  activeId: string | null;
}

export interface JobListOrigin {
  owner: string;
  search: string;
  status: StatusFilter;
  scope: AccessScopeFilter;
  pageIndex: number;
  scrollTop: number;
  mapSection?: "resources" | "summary";
}

function jobListOwner(organizationId: string | null) {
  return JSON.stringify([getAuthState().email, organizationId]);
}

export function jobsListQuery(filters: JobListFilters, organizationId: string | null) {
  const submissionScope = jobListOwner(organizationId);
  const queryKey = [
    "jobs-list",
    filters.pageIndex,
    filters.search,
    filters.status,
    filters.scope,
    filters.agentId ?? null,
    JSON.stringify(filters.jobView),
    submissionScope,
  ] as const;
  return { queryKey, submissionScope };
}

export function jobsPath(input: JobListFilters): string {
  const params = new URLSearchParams({
    limit: String(PAGE_SIZE),
    offset: String(input.pageIndex * PAGE_SIZE),
    scope: input.scope,
  });
  const query = input.search.trim();
  if (query.length > 0) params.set("q", query);
  if (input.status !== "ALL") params.set("status", input.status.toLowerCase());
  if (input.jobView) {
    const range = input.jobView;
    params.set("view", range.view);
    if (range.view !== "active") {
      params.set("from", range.from);
      params.set("to", range.to);
      if (range.center) params.set("center", range.center);
    }
  }
  if (input.agentId) params.set("agentId", input.agentId);
  return `/jobs?${params.toString()}`;
}

export const JobSubmissionReceipt = createContext<((job: JobReceipt) => void) | null>(null);

export interface JobsPageProps {
  jobView?: JobView;
  initialFailed?: boolean;
  onClearView?: () => void;
  agentId?: string;
  submission?: ReactNode;
  origin?: JobListOrigin;
  onStartSubmission?: (options: { picker?: true; retryId?: string }, origin: JobListOrigin) => void;
  onClearAgentFilter?: () => void;
}

function JobViewBanner({ filter, clear }: { filter: JobView; clear: () => void }) {
  const { t, i18n } = useTranslation();
  const isFailure = filter.view === "failures";
  const center = isFailure && filter.center !== "current" ? filter.center : null;
  const resolveName = useOrganizationName(Boolean(center));
  const formatter = new Intl.DateTimeFormat(i18n.resolvedLanguage || i18n.language, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  return (
    <section
      className="flex flex-wrap items-center gap-3 rounded-md border border-brand/25 bg-accent/50 px-4 py-3 text-sm"
      data-testid="jobs-drilldown"
    >
      <div className="min-w-0 flex-1 basis-full space-y-1 md:basis-56">
        <p className="font-semibold [overflow-wrap:anywhere]">
          {t(`jobs.fromDashboard.${filter.view}`)}
          {center ? ` · ${resolveName(center)}` : null}
        </p>
        {filter.view !== "active" && (
          <p className="tabular-nums text-muted-foreground">
            {formatter.formatRange(new Date(filter.from), new Date(filter.to))} ·{" "}
            {formatter.resolvedOptions().timeZone}
          </p>
        )}
        {isFailure && <p className="text-muted-foreground">{t("jobs.fromDashboard.visibility")}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button asChild variant="outline" size="sm">
          <a href={isFailure ? "/cp" : "/"}>{t("jobs.fromDashboard.back")}</a>
        </Button>
        <Button variant="ghost" size="sm" onClick={clear}>
          <X />
          {t("ui.clearFilters")}
        </Button>
      </div>
    </section>
  );
}

export function JobsPage({
  jobView: sourceView,
  initialFailed,
  onClearView,
  agentId,
  onClearAgentFilter,
  submission,
  origin,
  onStartSubmission,
}: JobsPageProps = {}) {
  const { t, i18n } = useTranslation();
  const fluent = useFluentAppearance();
  const organizationId = useActiveOrganizationId();
  const draftKey = jobSubmitDraftStorageKey({ email: getAuthState().email, organizationId });
  const localDraft = loadJobSubmitDraft(draftKey);
  const owner = jobListOwner(organizationId);
  const reload = useReloadSnapshot(
    "jobList",
    JSON.stringify([agentId, sourceView, initialFailed]),
    (): JobListSnapshot | null =>
      submission
        ? null
        : {
            owner,
            search,
            status,
            scope,
            pageIndex,
            scrollTop: window.scrollY,
            activeId: sheetOpen ? activeId : null,
          },
  );
  const restored = origin?.owner === owner ? origin : reload;
  const expandedJob = submission ? null : (reload?.activeId ?? null);
  const [search, setSearch] = useState(restored?.search ?? "");
  const [status, setStatus] = useState<StatusFilter>(() => {
    if (restored) return restored.status;
    const failed =
      initialFailed ||
      sourceView?.view === "failures" ||
      new URLSearchParams(window.location.search).get("status") === "failed";
    return failed ? "FAILED" : "ALL";
  });
  // Changing a dashboard status exits its preset immediately, before navigation commits.
  const jobView =
    (sourceView?.view === "active" && status !== "ALL") ||
    (sourceView?.view === "failures" && status !== "FAILED")
      ? undefined
      : sourceView;
  const [scope, setScope] = useState<AccessScopeFilter>(restored?.scope ?? "all");
  const [pageIndex, setPageIndex] = useState(restored?.pageIndex ?? 0);
  const filters = { pageIndex, search, status, scope, agentId, jobView };
  const { queryKey, submissionScope } = jobsListQuery(filters, organizationId);
  const [lastSubmission, setLastSubmission] = useState<{ scope: string; job: JobReceipt } | null>(
    null,
  );
  const receipt = lastSubmission?.scope === submissionScope ? lastSubmission.job : null;
  function rememberSubmission({ id, name, status }: JobReceipt) {
    if (submission) listScroll.current = { scrollTop: 0, showReceipt: true };
    setLastSubmission({ scope: submissionScope, job: { id, name, status } });
  }
  const [importOpen, setImportOpen] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(expandedJob);
  const [sheetOpen, setSheetOpen] = useState(Boolean(expandedJob));
  const submitButton = useRef<HTMLButtonElement>(null);
  const listScroll = useRef<{ scrollTop: number; showReceipt: boolean; fromMap?: boolean } | null>(
    restored
      ? { scrollTop: restored.scrollTop, showReceipt: false, fromMap: !!restored.mapSection }
      : null,
  );
  const receiptButton = useRef<HTMLButtonElement>(null);
  const handleOpenJob = useCallback((job: Pick<JobRow, "id">) => {
    setActiveId(job.id);
    setSheetOpen(true);
  }, []);

  const jobsQ = useQuery({
    enabled: !submission,
    queryKey,
    queryFn: () => api.get<JobsResp>(jobsPath(filters)),
    // Keep the table mounted during filtering, never across access scopes or agents.
    placeholderData: (previous, previousQuery) => {
      if (!previousQuery) return undefined;
      const [, previousPage, , , previousScope, previousAgent, previousView, previousOwner] =
        previousQuery.queryKey;
      if (
        previousView !== JSON.stringify(jobView) ||
        previousOwner !== submissionScope ||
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
  const submittedJob = receipt ? jobs.find((job) => job.id === receipt.id) : undefined;
  // A fresh receipt can arrive while the cache still holds the pre-submit list.
  const updatingAfterSubmit = Boolean(receipt && !submittedJob && jobsQ.isFetching && !loadError);
  const showCounts = jobsQ.isSuccess && !updatingAfterSubmit;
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

  const submitting = Boolean(submission);
  useLayoutEffect(() => {
    if (submitting || sheetOpen || listScroll.current === null) return;
    if (jobsQ.isLoading && !listScroll.current.showReceipt) return;
    const { scrollTop, showReceipt } = listScroll.current;
    const frame = requestAnimationFrame(() => {
      window.scrollTo({ top: scrollTop, behavior: "instant" });
      if (showReceipt) receiptButton.current?.focus();
      else {
        const mapButton = listScroll.current?.fromMap
          ? document.querySelector<HTMLButtonElement>('[data-map-region="G01"]')
          : null;
        (mapButton ?? submitButton.current)?.focus({ preventScroll: true });
      }
      listScroll.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [submitting, jobsQ.isLoading, sheetOpen]);

  // Keep filters and pagination in this route while its child owns the full page.
  if (submission) {
    return (
      <JobSubmissionReceipt.Provider value={rememberSubmission}>
        {submission}
      </JobSubmissionReceipt.Provider>
    );
  }

  function startSubmission(
    options: { picker?: true; retryId?: string } = {},
    mapSection?: JobListOrigin["mapSection"],
  ) {
    const scrollTop = window.scrollY;
    listScroll.current = { scrollTop, showReceipt: false, fromMap: !!mapSection };
    onStartSubmission?.(options, {
      owner: submissionScope,
      search,
      status,
      scope,
      pageIndex,
      scrollTop,
      mapSection,
    });
  }

  const actions = {
    submitButtonRef: submitButton,
    onSubmitJob: () => {
      if (loadError) return;
      startSubmission();
    },
    onImportJson: () => {
      if (loadError) return;
      setImportOpen(true);
    },
    onCreateFromUsecase: () => {
      if (loadError) return;
      startSubmission({ picker: true });
    },
    actionsDisabled: Boolean(loadError),
  };
  const count = (
    <span
      className="font-mono text-[11px] text-muted-foreground tabular-nums fluent:font-sans fluent:text-sm"
      data-testid="jobs-count"
    >
      {t("jobs.countHint", {
        visible: showCounts ? jobs.length : "—",
        total: showCounts ? total : "—",
      })}
    </span>
  );
  return (
    <PageShell className="kq-list-page" data-testid="jobs-page" aria-busy={jobsQ.isFetching}>
      <ListPageHeader
        mapId="G01"
        onOpen={(node) => {
          if (node.id === "g01.n2" || node.id === "g01.n3") {
            if (!loadError) startSubmission({}, node.id === "g01.n2" ? "resources" : "summary");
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
      {localDraft && onStartSubmission && (
        <section
          className="flex flex-wrap items-center justify-between gap-2 text-sm"
          data-testid="jobs-local-draft"
        >
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {t("jobs.compose.localDraft", {
              name: localDraft.name.trim() || t("jobs.compose.title"),
            })}
          </span>
          <Button type="button" variant="outline" size="sm" onClick={() => startSubmission()}>
            {t("jobs.compose.resumeDraft")}
          </Button>
        </section>
      )}
      {jobView && (
        <JobViewBanner
          filter={jobView}
          clear={() => {
            setPageIndex(0);
            setStatus("ALL");
            setScope("all");
            setSearch("");
            onClearView?.();
          }}
        />
      )}
      <div
        className="kq-list-surface space-y-5 fluent:space-y-2"
        data-flow-target="g01.n4 g01.n6 t06.n5"
        tabIndex={-1}
      >
        <section className="py-3 sm:py-4 fluent:py-0">
          <JobsToolbar
            search={search}
            onSearchChange={(next) => {
              setSearch(next);
              setPageIndex(0);
            }}
            status={status}
            onStatusChange={(next) => {
              if (jobView?.view === "active" || jobView?.view === "failures" || initialFailed)
                onClearView?.();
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
        {receipt ? (
          <section
            className="flex flex-wrap items-center gap-3 border-l-2 border-brand px-3 py-2 text-sm"
            data-testid="jobs-latest-receipt"
          >
            <Inbox className="size-5 shrink-0 text-brand" aria-hidden />
            <div className="min-w-0 flex-1 basis-44" role="status">
              <p className="font-medium [overflow-wrap:anywhere]">
                {t("jobs.receipt.latest", { name: receipt.name })}
              </p>
              <p className="text-xs text-muted-foreground">
                {t("jobs.overview.jobId")} {compactUuid(receipt.id)}
                {submittedJob
                  ? ` · ${statusLabel(submittedJob.status, i18n?.resolvedLanguage ?? i18n?.language)}`
                  : null}
                {updatingAfterSubmit ? ` · ${t("jobs.receipt.updating")}` : null}
                {!submittedJob && !jobsQ.isFetching && !loadError
                  ? ` · ${t("jobs.receipt.filtered")}`
                  : null}
              </p>
            </div>
            <Button
              ref={receiptButton}
              variant="outline"
              size="sm"
              onClick={() => handleOpenJob(receipt)}
            >
              {t("jobs.receipt.view")}
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("jobs.receipt.dismiss")}
              onClick={() => setLastSubmission(null)}
            >
              <X />
            </Button>
          </section>
        ) : null}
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
            data-flow-target="g01.n2 g01.n3"
            tabIndex={-1}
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

        {jobsQ.isLoading || (updatingAfterSubmit && jobs.length === 0) ? (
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
              <JobsTable
                filtered={Boolean(
                  search.trim() || status !== "ALL" || scope !== "all" || agentId || jobView,
                )}
                useCompletedTime={jobView?.view === "failures"}
                jobs={jobs}
                onRowClick={handleOpenJob}
              />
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
        onReuse={(job) => {
          startSubmission({ retryId: job.id });
          setActiveId(null);
          setSheetOpen(false);
        }}
        open={sheetOpen}
        onOpenChange={(o) => {
          setSheetOpen(o);
          if (!o) setActiveId(null);
        }}
      />

      <ImportJobJsonDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        onImported={rememberSubmission}
      />
    </PageShell>
  );
}
