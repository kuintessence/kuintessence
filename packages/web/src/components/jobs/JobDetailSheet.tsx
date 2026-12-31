import type { PlacementTrace } from "@kuintessence/shared/browser";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, CircleStop } from "lucide-react";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { ApiError, api } from "../../lib/api-client";
import { statusLabel, statusToBadgeVariant } from "../../lib/format";
import { isLocalMode } from "../../lib/local-mode";
import { useJobDetailTab } from "../../lib/use-job-detail-tab";
import { useJobStatusStream } from "../../lib/use-job-status-stream";
import { toUserFacingError } from "../../lib/user-facing-error";
import { PlacementPipelineView } from "../scheduler";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "../ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs";
import { JobFilesTab } from "./JobFilesTab";
import { JobLogsTab } from "./JobLogsTab";
import { JobOverviewTab } from "./JobOverviewTab";
import { JobResourceMap } from "./JobResourceMap";
import { JobResourcesTab } from "./JobResourcesTab";
import type { JobDetail } from "./types";

const REFRESH_MS = 5_000;

export interface JobDetailSheetProps {
  jobId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onReuse?: (job: JobDetail) => void;
}

/**
 * Slide-in job detail panel shared by the Jobs page and workflow job links.
 * Open/close is controlled by the caller.
 */
export function JobDetailSheet({ jobId, open, onOpenChange, onReuse }: JobDetailSheetProps) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const detailQ = useQuery({
    queryKey: ["job-detail", jobId],
    queryFn: () => api.get<JobDetail>(`/jobs/${jobId}`),
    enabled: !!jobId && open,
    retry: (failureCount, err) => {
      // Don't retry on terminal client errors — the job id is bad or absent.
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) return false;
      return failureCount < 3;
    },
    // Real-time updates arrive via /platform/ws/jobs/:id while the sheet is
    // open. Polling is kept as a safety net for non-terminal states in case
    // the WS layer is unreachable (e.g. middleboxes blocking upgrade) — the
    // hook also invalidates this query when the server closes the WebSocket.
    refetchInterval: (q) => {
      const status = q.state.data?.status?.toUpperCase();
      if (status === "PENDING" || status === "QUEUED" || status === "RUNNING") return REFRESH_MS;
      return false;
    },
  });

  const cancelJob = useMutation({
    mutationFn: (cancelId: string) => api.post<JobDetail>(`/jobs/${cancelId}/cancel`, {}),
    onSuccess: (job, cancelId) => {
      queryClient.setQueryData(["job-detail", cancelId], job);
      queryClient.invalidateQueries({ queryKey: ["jobs-list"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      toast.success(
        t(
          job.status.toLowerCase() !== "cancelled"
            ? "jobs.cancelRequested"
            : job.agentId || job.schedulerJobId
              ? "jobs.cancelDispatched"
              : "jobs.cancelled",
          {
            name: job.name,
          },
        ),
      );
    },
    onError: (err) => {
      toast.error(toUserFacingError(err, t("jobs.cancelFailed")));
    },
  });

  // Subscribe to live status pushes only while the sheet is open and we have
  // a valid jobId. The hook is a no-op when jobId is null.
  const local = isLocalMode();
  useJobStatusStream(!local && open && jobId && detailQ.isSuccess ? jobId : null);

  // Load the persisted placement trace when available. The tab stays hidden
  // without trace data, including when the endpoint returns 404.
  const traceQ = useQuery({
    queryKey: ["job-placement", jobId],
    queryFn: () => api.get<PlacementTrace>(`/jobs/${jobId}/placement`),
    enabled: !local && !!jobId && open && detailQ.isSuccess,
    retry: (failureCount, err) => {
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) return false;
      return failureCount < 2;
    },
  });
  const hasTrace = !!traceQ.data;
  const tabs = useJobDetailTab(
    open ? jobId : null,
    detailQ.isSuccess && !detailQ.data?.federationRunId,
    hasTrace,
  );
  const visibleJob = detailQ.isSuccess ? detailQ.data : undefined;
  const status = visibleJob?.status.toUpperCase();
  const canCancel =
    visibleJob?.canCancel !== false &&
    (status === "PENDING" || status === "QUEUED" || status === "RUNNING");

  const errorBlock = detailQ.error
    ? (() => {
        const err = detailQ.error;
        const status = err instanceof ApiError ? err.status : 0;
        const headline =
          status === 404
            ? t("jobs.error.notFound", { defaultValue: "Job not found" })
            : status === 403
              ? t("jobs.error.forbidden")
              : status === 400
                ? t("jobs.error.badId", { defaultValue: "Invalid job id" })
                : t("jobs.error.generic", { defaultValue: "Failed to load job" });
        const detail = toUserFacingError(
          err,
          t("jobs.error.generic", { defaultValue: "无法加载作业详情，请稍后重试。" }),
        );
        return (
          <div
            className="flex items-start gap-3 border-border p-4"
            data-testid="job-detail-error"
            role="alert"
          >
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-status-failed" />
            <div className="min-w-0 space-y-2">
              <h3 className="text-sm font-semibold">{headline}</h3>
              <p className="text-sm text-muted-foreground">{detail}</p>
              {jobId ? (
                <p className="break-all font-mono text-[11px] text-muted-foreground">{jobId}</p>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={detailQ.isFetching}
                onClick={() => void detailQ.refetch()}
              >
                {detailQ.isFetching ? t("common.loading") : t("common.retry")}
              </Button>
            </div>
          </div>
        );
      })()
    : null;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        data-testid="job-detail-sheet"
        onOpenAutoFocus={(event) => {
          // Activating the first tab while details load would discard the restored tab.
          if (heading.current) {
            event.preventDefault();
            heading.current.focus({ preventScroll: true });
          }
        }}
      >
        <SheetHeader className="max-h-[45dvh] min-w-0 space-y-2 overflow-y-auto">
          <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
            <SheetTitle ref={heading} tabIndex={-1}>
              {visibleJob?.name ??
                t(detailQ.error ? "jobs.error.generic" : "jobs.detail.loadingTitle")}
            </SheetTitle>
            {visibleJob && (
              <JobResourceMap
                job={visibleJob}
                placement={traceQ.isSuccess ? traceQ.data : undefined}
              />
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 empty:hidden">
            {visibleJob?.status ? (
              <Badge variant={statusToBadgeVariant(visibleJob.status)}>
                {statusLabel(visibleJob.status, i18n?.resolvedLanguage ?? i18n?.language)}
              </Badge>
            ) : null}
            {visibleJob?.accessScope ? (
              <Badge variant="outline">{t(`jobs.scope.${visibleJob.accessScope}`)}</Badge>
            ) : null}
            {canCancel ? (
              <Button
                type="button"
                variant="outline"
                className="ml-auto text-status-failed"
                size="sm"
                disabled={cancelJob.isPending}
                onClick={() => {
                  if (
                    jobId &&
                    window.confirm(t("jobs.cancelConfirm", { name: visibleJob?.name }))
                  ) {
                    cancelJob.mutate(jobId);
                  }
                }}
                data-testid="job-cancel-button"
              >
                <CircleStop />
                {cancelJob.isPending ? t("jobs.cancelling") : t("jobs.cancel")}
              </Button>
            ) : null}
          </div>
          <SheetDescription className="sr-only">{jobId ?? ""}</SheetDescription>
        </SheetHeader>
        <SheetBody className="min-w-0">
          {errorBlock}
          {jobId && !detailQ.error ? (
            <Tabs {...tabs} className="space-y-4">
              <TabsList className="max-w-full overflow-x-auto">
                <TabsTrigger value="overview" data-testid="tab-overview">
                  {t("jobs.tab.overview")}
                </TabsTrigger>
                {!visibleJob?.federationRunId ? (
                  <TabsTrigger value="logs" data-testid="tab-logs">
                    {t("jobs.tab.logs")}
                  </TabsTrigger>
                ) : null}
                <TabsTrigger value="resources" data-testid="tab-resources">
                  {t("jobs.tab.resources")}
                </TabsTrigger>
                <TabsTrigger value="files" data-testid="tab-files">
                  {t("jobs.tab.files", { defaultValue: "Files" })}
                </TabsTrigger>
                {hasTrace ? (
                  <TabsTrigger value="placement" data-testid="tab-placement">
                    {t("scheduler.placement.tab.label", { defaultValue: "Placement" })}
                  </TabsTrigger>
                ) : null}
              </TabsList>
              <TabsContent value="overview">
                <JobOverviewTab job={detailQ.data} onReuse={onReuse} loading={detailQ.isLoading} />
              </TabsContent>
              <TabsContent value="logs">
                <JobLogsTab
                  jobId={jobId}
                  status={detailQ.data?.status}
                  exitCode={detailQ.data?.exitCode}
                  restrictedNoEgress={detailQ.data?.restrictedNoEgress}
                />
              </TabsContent>
              <TabsContent value="resources">
                <JobResourcesTab job={detailQ.data} loading={detailQ.isLoading} />
              </TabsContent>
              <TabsContent value="files">
                <JobFilesTab job={detailQ.data} loading={detailQ.isLoading} />
              </TabsContent>
              {hasTrace ? (
                <TabsContent value="placement">
                  <PlacementPipelineView trace={traceQ.data ?? null} />
                </TabsContent>
              ) : null}
            </Tabs>
          ) : null}
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}
