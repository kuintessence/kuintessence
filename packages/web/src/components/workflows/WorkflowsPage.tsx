import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { FilePenLine, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../lib/api-client";
import {
  carryListReturn,
  useListHistory,
  useRestoreListPosition,
} from "../../lib/use-list-history";
import { toUserFacingError } from "../../lib/user-facing-error";
import { cn } from "../../lib/utils";
import { ListPageHeader } from "../ListPageHeader";
import { useFluentAppearance } from "../ThemeProvider";
import { Button } from "../ui/button";
import { CardContent } from "../ui/card";
import { ErrorState } from "../ui/content-state";
import { ListToolbar } from "../ui/list-toolbar";
import { NativeSelect } from "../ui/native-select";
import { PageShell } from "../ui/page";
import { PaginationControls } from "../ui/pagination-controls";
import { RefreshButton } from "../ui/refresh-button";
import { statusFilterClasses, ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { DeleteWorkflowDraftDialog } from "./DeleteWorkflowDraftDialog";
import { type WorkflowRunRow, WorkflowsTable } from "./WorkflowsTable";

interface WorkflowsResp {
  runs: WorkflowRunRow[];
  total?: number;
  limit?: number;
  offset?: number;
  summary?: Record<SummaryTone, number>;
}

interface WorkflowDraftRow {
  id: string;
  name: string;
  updatedAt: string;
}

const ACTIVE_REFETCH_MS = 5_000;
const IDLE_REFETCH_MS = 30_000;
const PAGE_SIZE = 25;

const WORKFLOW_FILTERS = ["ALL", "ACTIVE", "COMPLETED", "FAILED", "CANCELLED"] as const;
type WorkflowFilter = (typeof WORKFLOW_FILTERS)[number];
type WorkflowBucket = "active" | "completed" | "failed" | "cancelled" | "other";
type SummaryTone = "active" | "completed" | "failed" | "cancelled";

export function isActiveWorkflowStatus(s: string): boolean {
  const u = s.toUpperCase();
  return (
    u === "SUBMITTED" ||
    u === "QUEUED" ||
    u === "PENDING" ||
    u === "AWAITING_APPROVAL" ||
    u === "RUNNING" ||
    u === "CANCELLING"
  );
}

function classifyStatus(status: string): WorkflowBucket {
  const normalized = status.toUpperCase();
  if (isActiveWorkflowStatus(normalized)) return "active";
  if (normalized === "COMPLETED" || normalized === "SUCCEEDED" || normalized === "DONE") {
    return "completed";
  }
  if (normalized === "FAILED" || normalized === "ERROR" || normalized === "WORKFLOW_INTERRUPTED") {
    return "failed";
  }
  if (normalized === "CANCELLED" || normalized === "CANCELED") return "cancelled";
  return "other";
}

function countByBucket(runs: WorkflowRunRow[], bucket: WorkflowBucket): number {
  return runs.filter((run) => classifyStatus(run.status) === bucket).length;
}

export function WorkflowsPage() {
  const { t, i18n } = useTranslation();
  const fluent = useFluentAppearance();
  const {
    filters: list,
    setFilters: setList,
    position,
  } = useListHistory("/workflows", { search: "", status: "ALL" as WorkflowFilter, offset: 0 });
  const { search, status, offset } = list;
  const navigate = useNavigate();
  const [deletingDraft, setDeletingDraft] = useState<WorkflowDraftRow | null>(null);
  const [deletePending, setDeletePending] = useState(false);
  const deleteInFlight = useRef(false);
  const deleteTrigger = useRef<HTMLButtonElement | null>(null);
  const refreshButton = useRef<HTMLButtonElement | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const listPath = useMemo(() => {
    const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
    const query = search.trim();
    if (query) params.set("q", query);
    if (status !== "ALL") params.set("status", status.toLowerCase());
    return `/workflows?${params.toString()}`;
  }, [offset, search, status]);

  const runsQ = useQuery({
    queryKey: ["workflows-list", { offset, search: search.trim(), status }],
    queryFn: () => api.get<WorkflowsResp>(listPath),
    refetchInterval: (q) => {
      const data = q.state.data;
      const hasActive = data?.runs?.some((r) => isActiveWorkflowStatus(r.status));
      return hasActive ? ACTIVE_REFETCH_MS : IDLE_REFETCH_MS;
    },
  });
  const draftsQ = useQuery({
    queryKey: ["workflow-drafts"],
    queryFn: () => api.get<{ drafts: WorkflowDraftRow[] }>("/workflows/drafts"),
  });

  useRestoreListPosition(position, runsQ.isSuccess && !draftsQ.isPending);
  const loadError = runsQ.error as Error | null;
  const runs = loadError ? [] : (runsQ.data?.runs ?? []);
  const total = loadError ? 0 : (runsQ.data?.total ?? runs.length);
  const active = loadError ? 0 : (runsQ.data?.summary?.active ?? countByBucket(runs, "active"));
  const completed = loadError
    ? 0
    : (runsQ.data?.summary?.completed ?? countByBucket(runs, "completed"));
  const failed = loadError ? 0 : (runsQ.data?.summary?.failed ?? countByBucket(runs, "failed"));
  const cancelled = loadError
    ? 0
    : (runsQ.data?.summary?.cancelled ?? countByBucket(runs, "cancelled"));
  const visibleValue = loadError || runsQ.isPending ? "—" : runs.length;
  const totalValue = loadError || runsQ.isPending ? "—" : total;

  useEffect(() => {
    if (runsQ.isPending || runsQ.isFetching || loadError || offset === 0 || offset < total) return;
    setList((current) => ({
      ...current,
      offset: total === 0 ? 0 : Math.floor((total - 1) / PAGE_SIZE) * PAGE_SIZE,
    }));
  }, [loadError, offset, runsQ.isFetching, runsQ.isPending, total, setList]);

  const page = Math.floor(offset / PAGE_SIZE) + 1;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const hasFilters = search.trim() !== "" || status !== "ALL";
  const emptyState =
    runsQ.isPaused && runsQ.isPending
      ? t("workflows.waitingForConnection")
      : runsQ.isPending
        ? t("workflows.loading")
        : hasFilters
          ? t("workflows.noMatches")
          : t("workflows.empty");
  const statusCounts: Record<Exclude<WorkflowFilter, "ALL">, number> = {
    ACTIVE: active,
    COMPLETED: completed,
    FAILED: failed,
    CANCELLED: cancelled,
  };

  function selectStatus(next: string) {
    if (!next) return;
    setList({ ...list, status: next as WorkflowFilter, offset: 0 });
  }

  function filterLabel(filter: WorkflowFilter) {
    return filter === "ALL" ? t("common.all") : t(`workflows.filters.${filter.toLowerCase()}`);
  }

  const deleteTargetVerified = Boolean(
    deletingDraft &&
      draftsQ.isSuccess &&
      draftsQ.data.drafts.some(
        (draft) => draft.id === deletingDraft.id && draft.updatedAt === deletingDraft.updatedAt,
      ),
  );

  async function deleteDraft() {
    if (!deletingDraft || !deleteTargetVerified || deleteInFlight.current) return;
    deleteInFlight.current = true;
    setDeletePending(true);
    setDeleteError(null);
    try {
      await api.delete(
        `/workflows/drafts/${encodeURIComponent(deletingDraft.id)}?updatedAt=${encodeURIComponent(deletingDraft.updatedAt)}`,
      );
      setDeletingDraft(null);
      await draftsQ.refetch();
    } catch (error) {
      void draftsQ.refetch();
      setDeleteError(toUserFacingError(error, t("workflows.drafts.deleteFailed")));
    } finally {
      deleteInFlight.current = false;
      setDeletePending(false);
    }
  }

  const count = (
    <span
      className="text-xs fluent:text-sm tabular-nums text-muted-foreground"
      data-testid="workflows-count"
    >
      {t("workflows.countHint", { visible: visibleValue, total: totalValue })}
    </span>
  );
  const filters = (
    <ToggleGroup
      className="fluent:max-sm:hidden"
      type="single"
      role="radiogroup"
      value={status}
      onValueChange={selectStatus}
      aria-label={t("dashboard.status")}
      data-testid="workflows-status-filter"
    >
      {WORKFLOW_FILTERS.map((filter) => (
        <ToggleGroupItem
          key={filter}
          value={filter}
          data-testid={`workflows-chip-${filter.toLowerCase()}`}
          className={statusFilterClasses}
        >
          {filterLabel(filter)}
          {filter !== "ALL" ? (
            <span
              className="tabular-nums"
              data-testid={`workflows-summary-${filter.toLowerCase()}`}
            >
              {loadError || runsQ.isPending ? "—" : statusCounts[filter]}
            </span>
          ) : null}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
  return (
    <PageShell className="kq-list-page" data-testid="workflows-page">
      <DeleteWorkflowDraftDialog
        draft={deletingDraft}
        pending={deletePending}
        canConfirm={deleteTargetVerified}
        error={
          deletingDraft && !deleteTargetVerified
            ? t("workflows.drafts.deleteUnavailable")
            : deleteError
        }
        onCancel={() => setDeletingDraft(null)}
        onConfirm={() => void deleteDraft()}
        onRestoreFocus={() =>
          (deleteTrigger.current?.isConnected
            ? deleteTrigger.current
            : refreshButton.current
          )?.focus()
        }
      />
      <ListPageHeader
        mapId="G02"
        title={t("workflows.title")}
        actions={
          <>
            {!fluent && count}
            <RefreshButton
              type="button"
              variant="outline"
              onClick={() => void Promise.all([runsQ.refetch(), draftsQ.refetch()])}
              ref={refreshButton}
              data-testid="workflows-refresh"
              label={t("common.refresh", { defaultValue: "Refresh" })}
            >
              <RefreshCw
                className={cn((runsQ.isFetching || draftsQ.isFetching) && "animate-spin")}
              />
            </RefreshButton>
            {loadError ? (
              <Button disabled data-testid="workflows-new">
                <Plus />
                {t("workflows.newWorkflow")}
              </Button>
            ) : (
              <Button asChild data-testid="workflows-new">
                <Link to="/workflows/new" state={carryListReturn}>
                  <Plus />
                  {t("workflows.newWorkflow")}
                </Link>
              </Button>
            )}
          </>
        }
      />

      {!draftsQ.error && (draftsQ.data?.drafts.length ?? 0) > 0 ? (
        <section className="kq-list-surface" data-testid="workflow-drafts">
          <CardContent className="space-y-3 py-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold">{t("workflows.drafts.title")}</h3>
              </div>
              <span className="font-mono text-xs text-muted-foreground">
                {draftsQ.data?.drafts.length ?? 0}
              </span>
            </div>
            <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
              {draftsQ.data?.drafts.map((draft) => (
                <div
                  key={draft.id}
                  className="flex min-w-0 items-start gap-2 border-b border-border py-3"
                >
                  <FilePenLine className="mt-0.5 h-4 w-4 shrink-0 text-brand" />
                  <Link
                    className="min-w-0 flex-1"
                    to="/workflows/new"
                    search={{ draftId: draft.id }}
                    state={carryListReturn}
                  >
                    <span className="block text-sm font-medium [overflow-wrap:anywhere]">
                      {draft.name}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {new Date(draft.updatedAt).toLocaleString(i18n?.language)}
                    </span>
                  </Link>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={t("workflows.drafts.deleteNamed", { name: draft.name })}
                    data-testid={`workflow-draft-delete-${draft.id}`}
                    onClick={(event) => {
                      deleteTrigger.current = event.currentTarget;
                      setDeleteError(null);
                      setDeletingDraft(draft);
                    }}
                  >
                    <Trash2 />
                  </Button>
                </div>
              ))}
            </div>
          </CardContent>
        </section>
      ) : null}
      {draftsQ.error ? (
        <div
          className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm text-status-failed"
          data-testid="workflow-drafts-error"
          role="alert"
        >
          <span>
            {toUserFacingError(
              draftsQ.error,
              t("workflows.drafts.loadFailed", {
                defaultValue: "无法加载工作流草稿，请稍后重试。",
              }),
            )}
          </span>
          <RefreshButton
            type="button"
            variant="outline"
            onClick={() => draftsQ.refetch()}
            label={t("common.refresh")}
          >
            <RefreshCw />
          </RefreshButton>
        </div>
      ) : null}

      <section className="kq-list-surface" data-flow-target="g02.n4" tabIndex={-1}>
        <CardContent className="space-y-4 py-4 fluent:space-y-2 fluent:py-0">
          <ListToolbar
            filters={fluent && filters}
            search={{
              "aria-label": t("workflows.searchPlaceholder"),
              value: search,
              onChange: (e) => {
                setList({ ...list, search: e.target.value, offset: 0 });
              },
              placeholder: t("workflows.searchPlaceholder"),
              className:
                "h-10 rounded-lg bg-background fluent:h-9 fluent:rounded-md fluent:bg-card",
              "data-testid": "workflows-search",
            }}
            actions={
              hasFilters || fluent ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setList({ search: "", status: "ALL", offset: 0 });
                  }}
                  disabled={!hasFilters}
                  data-testid="workflows-clear-filters"
                >
                  <X />
                  {t("workflows.clearFilters")}
                </Button>
              ) : null
            }
          >
            <NativeSelect
              aria-label={t("dashboard.status")}
              className="hidden fluent:max-sm:block"
              value={status}
              onChange={(event) => selectStatus(event.target.value)}
            >
              {WORKFLOW_FILTERS.map((filter) => (
                <option key={filter} value={filter}>
                  {filterLabel(filter)}
                  {filter !== "ALL" && !loadError && !runsQ.isPending
                    ? ` (${statusCounts[filter]})`
                    : ""}
                </option>
              ))}
            </NativeSelect>
            {!fluent && filters}
          </ListToolbar>

          {loadError ? (
            <ErrorState data-testid="workflows-list-error">
              {toUserFacingError(
                loadError,
                t("workflows.loadFailed", { defaultValue: "无法加载工作流列表，请稍后重试。" }),
              )}
            </ErrorState>
          ) : null}

          {loadError ? null : (
            <div aria-busy={runsQ.isLoading} aria-live="polite">
              <WorkflowsTable
                runs={runs}
                globalFilter=""
                onRowClick={(r) =>
                  navigate({
                    to: "/workflows/$runId",
                    state: carryListReturn,
                    params: { runId: r.id },
                  })
                }
                emptyState={emptyState}
              />
            </div>
          )}
          {fluent && (
            <div aria-live="polite" className="kq-list-summary">
              {count}
            </div>
          )}
          {!loadError && total > PAGE_SIZE ? (
            <div
              className="flex flex-wrap items-center justify-between gap-3 border-border pt-4"
              data-testid="workflows-pagination"
            >
              <span className="text-sm text-muted-foreground">
                {t("workflows.pagination.page", { page, pages })}
              </span>
              <PaginationControls
                previous={{
                  disabled: offset === 0 || runsQ.isFetching,
                  onClick: () => setList({ ...list, offset: Math.max(0, offset - PAGE_SIZE) }),
                  "data-testid": "workflows-previous-page",
                  children: t("common.previous"),
                }}
                next={{
                  disabled: offset + PAGE_SIZE >= total || runsQ.isFetching,
                  onClick: () => setList({ ...list, offset: offset + PAGE_SIZE }),
                  "data-testid": "workflows-next-page",
                  children: t("common.next"),
                }}
              />
            </div>
          ) : null}
        </CardContent>
      </section>
    </PageShell>
  );
}
