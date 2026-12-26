import { ChevronRight } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { compactUuid, relativeFromNow } from "../../lib/format";
import { useCompactLayout } from "../../lib/use-compact-layout";
import { useFluentAppearance } from "../ThemeProvider";
import { RunStatusBadge } from "../ui/badge";
import type { DataTableColumn } from "../ui/data-table";
import { DataTable } from "../ui/data-table";
import type { JobRow } from "./types";

export interface JobsTableProps {
  jobs: JobRow[];
  filtered?: boolean;
  useCompletedTime?: boolean;
  onRowClick: (job: JobRow) => void;
}

function completionTime(job: JobRow, language?: string) {
  if (!job.completedAt || !Number.isFinite(Date.parse(job.completedAt))) return "—";
  return new Date(job.completedAt).toLocaleString(language, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export function JobsTable({
  useCompletedTime = false,
  jobs,
  filtered = false,
  onRowClick,
}: JobsTableProps) {
  const { t, i18n } = useTranslation();
  const language = i18n?.resolvedLanguage ?? i18n?.language;
  const fluent = useFluentAppearance();
  const [measure, narrow] = useCompactLayout(fluent ? 640 : 704);
  const timestamp = useCompletedTime ? "completedAt" : "submittedAt";
  const columns = useMemo<DataTableColumn<JobRow>[]>(
    () => [
      {
        accessorKey: "name",
        header: t("jobs.overview.name"),
        cell: ({ row }) => (
          <div className="flex min-w-0 max-w-[28rem] flex-col">
            <button
              type="button"
              className="max-w-full whitespace-normal text-left [overflow-wrap:anywhere] font-medium text-brand fluent:text-foreground fluent:hover:text-brand underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
              title={row.original.name}
              onClick={(event) => {
                event.stopPropagation();
                onRowClick(row.original);
              }}
            >
              {row.original.name}
            </button>
          </div>
        ),
      },
      {
        accessorKey: "status",
        header: t("dashboard.status"),
        cell: ({ row }) => <RunStatusBadge status={row.original.status} language={language} />,
        sortFn: "alphanumeric",
      },
      ...(fluent
        ? [
            {
              accessorKey: "id",
              header: t("jobs.overview.jobId"),
              cell: ({ row }) => (
                <span
                  className="block truncate font-mono text-[13px] text-muted-foreground"
                  title={row.original.id}
                >
                  {compactUuid(row.original.id)}
                </span>
              ),
            } satisfies DataTableColumn<JobRow>,
          ]
        : []),
      {
        accessorKey: timestamp,
        header: t(
          useCompletedTime ? "jobs.fromDashboard.completedTime" : "jobs.overview.submitted",
        ),
        cell: ({ row }) => (
          <div className="flex items-center justify-between gap-1">
            <span
              className="whitespace-nowrap font-mono text-[11px] text-muted-foreground tabular-nums fluent:font-sans fluent:text-sm"
              title={row.original[timestamp] ?? undefined}
            >
              {useCompletedTime
                ? completionTime(row.original, language)
                : relativeFromNow(row.original.submittedAt, undefined, language)}
            </span>
            {fluent && (
              <ChevronRight
                size={17}
                className="shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
            )}
          </div>
        ),
      },
    ],
    [t, language, onRowClick, fluent, timestamp, useCompletedTime],
  );

  if (narrow) {
    return (
      <div ref={measure} className="divide-y divide-border">
        {jobs.length === 0 ? (
          <div className=" border-border px-4 py-10 text-center text-sm text-muted-foreground">
            {t(filtered ? "jobs.noMatches" : "jobs.empty")}
          </div>
        ) : (
          jobs.map((job) => (
            <button
              key={job.id}
              type="button"
              data-testid={`job-row-${job.id}`}
              onClick={() => onRowClick(job)}
              className="flex w-full flex-col gap-3 fluent:gap-2 border-border py-4 text-left transition-colors hover:bg-muted/50"
            >
              <div className="min-w-0">
                <div
                  className="text-sm fluent:text-base font-semibold [overflow-wrap:anywhere]"
                  title={job.name}
                >
                  {job.name}
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <RunStatusBadge status={job.status} language={language} />
                <span className="whitespace-nowrap font-mono text-[11px] text-muted-foreground tabular-nums fluent:font-sans fluent:text-sm">
                  {useCompletedTime
                    ? `${t("jobs.fromDashboard.completedTime")} ${completionTime(job, language)}`
                    : relativeFromNow(job.submittedAt, undefined, language)}
                </span>
              </div>
            </button>
          ))
        )}
      </div>
    );
  }

  return (
    <div ref={measure}>
      <DataTable
        tableClassName="kq-run-table"
        manualPagination
        manualSorting
        hidePagination
        hideResultCount={fluent}
        columns={columns}
        data={jobs}
        getRowId={(j) => j.id}
        rowDataTestId={(j) => `job-row-${j.id}`}
        onRowClick={onRowClick}
        emptyState={t(filtered ? "jobs.noMatches" : "jobs.empty")}
      />
    </div>
  );
}
