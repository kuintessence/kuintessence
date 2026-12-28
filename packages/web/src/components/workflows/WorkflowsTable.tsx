import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { compactUuid, relativeFromNow } from "../../lib/format";
import { useCompactLayout } from "../../lib/use-compact-layout";
import { useFluentAppearance } from "../ThemeProvider";
import { RunStatusBadge } from "../ui/badge";
import type { DataTableColumn } from "../ui/data-table";
import { DataTable } from "../ui/data-table";

export interface WorkflowRunRow {
  id: string;
  name: string;
  status: string;
  createdAt: string;
}

export interface WorkflowsTableProps {
  runs: WorkflowRunRow[];
  globalFilter: string;
  onRowClick: (run: WorkflowRunRow) => void;
  emptyState?: ReactNode;
}

export function WorkflowsTable({
  runs,
  globalFilter,
  onRowClick,
  emptyState,
}: WorkflowsTableProps) {
  const { t, i18n } = useTranslation();
  const language = i18n?.resolvedLanguage ?? i18n?.language;
  const fluent = useFluentAppearance();
  const [measure, narrow] = useCompactLayout(fluent ? 640 : 704);
  const columns = useMemo<DataTableColumn<WorkflowRunRow>[]>(
    () => [
      {
        accessorKey: "name",
        header: t("jobs.overview.name"),
        cell: ({ row }) => (
          <div className="flex min-w-0 flex-col">
            <button
              type="button"
              className="max-w-[28rem] whitespace-normal text-left [overflow-wrap:anywhere] font-medium text-brand fluent:text-foreground fluent:hover:text-brand underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
              data-list-row={row.original.id}
              title={row.original.name}
              onClick={(event) => {
                event.stopPropagation();
                onRowClick(row.original);
              }}
            >
              {row.original.name}
            </button>
            {!fluent && (
              <span
                className="font-mono text-[11px] text-muted-foreground [overflow-wrap:anywhere]"
                title={row.original.id}
              >
                {compactUuid(row.original.id)}
              </span>
            )}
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
              header: t("workflows.runId"),
              cell: ({ row }) => (
                <span
                  className="block truncate font-mono text-[13px] text-muted-foreground"
                  title={row.original.id}
                >
                  {compactUuid(row.original.id)}
                </span>
              ),
            } satisfies DataTableColumn<WorkflowRunRow>,
          ]
        : []),
      {
        accessorKey: "createdAt",
        header: t("workflows.run.created"),
        cell: ({ row }) => (
          <div className="flex items-center justify-between gap-1">
            <span
              className="font-mono text-[11px] text-muted-foreground tabular-nums fluent:font-sans fluent:text-sm"
              title={row.original.createdAt}
            >
              {relativeFromNow(row.original.createdAt, undefined, language)}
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
    [t, language, onRowClick, fluent],
  );

  if (narrow) {
    return (
      <div ref={measure} className="divide-y divide-border">
        {runs.length === 0 ? (
          <div className=" border-border px-4 py-10 text-center text-sm text-muted-foreground">
            {emptyState ?? t("workflows.noMatches")}
          </div>
        ) : (
          runs.map((run) => (
            <button
              key={run.id}
              data-list-row={run.id}
              type="button"
              data-testid={`workflow-row-${run.id}`}
              onClick={() => onRowClick(run)}
              className="flex w-full flex-col gap-3 fluent:gap-2 border-border py-4 text-left transition-colors"
            >
              <div className="min-w-0">
                <div
                  className="text-sm fluent:text-base font-semibold [overflow-wrap:anywhere]"
                  title={run.name}
                >
                  {run.name}
                </div>
                <div className="mt-1 font-mono text-[11px] text-muted-foreground [overflow-wrap:anywhere]">
                  {compactUuid(run.id)}
                </div>
              </div>
              <div className="flex items-center justify-between gap-3">
                <RunStatusBadge status={run.status} language={language} />
                <span className="font-mono text-[11px] text-muted-foreground tabular-nums fluent:font-sans fluent:text-sm">
                  {relativeFromNow(run.createdAt, undefined, language)}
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
        data={runs}
        globalFilter={globalFilter}
        getRowId={(r) => r.id}
        rowDataTestId={(r) => `workflow-row-${r.id}`}
        onRowClick={onRowClick}
        emptyState={emptyState ?? t("workflows.noMatches")}
      />
    </div>
  );
}
