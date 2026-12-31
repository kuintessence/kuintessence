import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useActiveOrganizationId } from "../../lib/active-organization";
import { downloadAuthedFile } from "../../lib/api-client";
import { useReloadSnapshot } from "../../lib/use-list-history";
import {
  type MeteringGrouping,
  type MeteringPeriod,
  useMeteringQuery,
} from "../../lib/use-metering-query";
import { useOrganizationName } from "../../lib/use-organization-name";
import { toUserFacingError } from "../../lib/user-facing-error";
import { FunctionMaps } from "../function-maps/FunctionMaps";
import { Button } from "../ui/button";
import { CardContent, CardHeader, CardTitle } from "../ui/card";
import { Input } from "../ui/input";
import { NativeSelect } from "../ui/native-select";
import { PageHeader } from "../ui/page";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { MeteringChart } from "./MeteringChart";
import { MeteringWebhooks } from "./MeteringWebhooks";
import { recentRange, reportBoundary } from "./report-time-range";

const PERIODS: MeteringPeriod[] = ["raw", "hourly", "daily", "monthly"];
const GROUPINGS: MeteringGrouping[] = ["user", "org", "cluster", "app", "job"];

const QUERY_LIMIT = 1000;

function hours(seconds: number): string {
  return (seconds / 3600).toFixed(2);
}

interface MeteringFilters {
  range: ReturnType<typeof recentRange>;
  period: MeteringPeriod;
  grouping: MeteringGrouping;
  format: string;
}

export interface MeteringPageProps {
  showWebhooks?: boolean;
  scopeToActiveOrganization?: boolean;
}

export function MeteringPage({
  showWebhooks = true,
  scopeToActiveOrganization = false,
}: MeteringPageProps) {
  const { t } = useTranslation();

  const restored = useReloadSnapshot<MeteringFilters>(
    "metering",
    scopeToActiveOrganization ? "center" : "platform",
    (): MeteringFilters => selection,
  );
  const [selection, setFilters] = useState<MeteringFilters>(
    () => restored ?? { range: recentRange(7), period: "raw", grouping: "org", format: "csv" },
  );
  const { range, period, grouping, format } = selection;
  const activeOrganizationId = useActiveOrganizationId(scopeToActiveOrganization);

  const fromIso = reportBoundary(range.from, "from");
  const toIso = reportBoundary(range.to, "to");
  const rangeError =
    !fromIso || !toIso
      ? t("cp.metering.invalidRange")
      : Date.parse(fromIso) > Date.parse(toIso)
        ? t("cp.metering.fromAfterTo")
        : null;
  // Rollups retain organization, user and cluster, but no application key.
  const unsupportedGrouping = (grouping === "app" || grouping === "job") && period !== "raw";
  const filtersValid = !rangeError && !unsupportedGrouping;
  const filters = { from: fromIso ?? "", to: toIso ?? "", period, grouping };
  const q = useMeteringQuery(
    {
      ...filters,
      limit: QUERY_LIMIT,
      platformReport: !scopeToActiveOrganization,
      ...(activeOrganizationId ? { orgIds: [activeOrganizationId] } : {}),
    },
    filtersValid,
  );
  const rows = q.isFetchedAfterMount ? (q.data?.rows ?? []) : [];
  const organizationName = useOrganizationName(grouping === "org");
  const userLabels = new Map(rows.map((row) => [row.groupKey, row.groupLabel]));
  const groupLabel = (id: string) =>
    grouping === "org" ? organizationName(id) : (userLabels.get(id) ?? id);

  const [exporting, setExporting] = useState(false);
  const exportRequest = useRef<AbortController | null>(null);
  useEffect(() => () => exportRequest.current?.abort(), []);
  const [exportError, setExportError] = useState<{ path: string; message: string } | null>(null);
  const exportParams = new URLSearchParams({ ...filters, format });
  if (!scopeToActiveOrganization) exportParams.set("scope", "platform");
  if (activeOrganizationId) exportParams.set("orgIds", activeOrganizationId);
  const exportPath = `/metering/export?${exportParams.toString()}`;
  const canExport = filtersValid && !exporting && !q.error && !q.isPaused && rows.length > 0;

  async function onExport(): Promise<void> {
    if (!canExport || exportRequest.current) return;
    const controller = new AbortController();
    exportRequest.current = controller;
    setExporting(true);
    setExportError(null);
    try {
      await downloadAuthedFile(
        exportPath,
        `metering-${period}-${grouping}-${range.from}_${range.to}.${format}`,
        controller.signal,
      );
    } catch (err) {
      if (controller.signal.aborted) return;
      setExportError({
        path: exportPath,
        message: toUserFacingError(err, t("cp.metering.loadFailed")),
      });
    } finally {
      exportRequest.current = null;
      setExporting(false);
    }
  }

  function showRawRecords() {
    setFilters({ ...selection, period: "raw" });
    document.getElementById("metering-period")?.focus();
  }

  const hideOverview = q.error || !filtersValid;
  const overview = hideOverview ? null : q.isPaused ? (
    <p role="status">{t("cp.metering.paused")}</p>
  ) : q.isLoading || !q.isFetchedAfterMount ? (
    <div className="text-sm text-muted-foreground">{t("cp.metering.loading")}</div>
  ) : rows.length === 0 ? (
    <div
      className="flex min-h-32 flex-col items-center justify-center gap-2 py-4 text-center text-sm text-muted-foreground"
      data-testid="metering-empty"
      data-flow-target="g10.n2"
      tabIndex={-1}
    >
      <p>{t("cp.metering.empty", { level: t(`cp.metering.period.${period}`) })}</p>
      {period !== "raw" && (
        <Button type="button" variant="link" size="sm" onClick={showRawRecords}>
          {t("cp.metering.switchToRaw")}
        </Button>
      )}
    </div>
  ) : (
    <>
      {q.data && q.data.total > rows.length ? (
        <div className="text-xs text-muted-foreground" data-testid="metering-partial-result">
          {t("cp.metering.partialResult", { shown: rows.length, total: q.data.total })}
        </div>
      ) : null}
      <section>
        <CardContent className="pt-4">
          <div
            className="overflow-x-auto overscroll-x-contain border-border"
            data-testid="metering-table-scroll"
            data-flow-target="g10.n2"
            tabIndex={-1}
          >
            <Table
              className="md:min-w-[44rem] w-full text-sm max-md:block"
              data-testid="metering-table"
            >
              <TableHeader className="max-md:sr-only text-left text-xs uppercase tracking-wide text-muted-foreground">
                <TableRow>
                  <TableHead className="px-3 py-2 font-medium">
                    {t(grouping === "job" ? "cp.metering.grouping.job" : "cp.metering.col.key")}
                  </TableHead>
                  <TableHead className="px-3 py-2 font-medium text-right">
                    {t("cp.metering.col.cpuHours")}
                  </TableHead>
                  <TableHead className="px-3 py-2 font-medium text-right">
                    {t("cp.metering.col.gpuHours")}
                  </TableHead>
                  <TableHead className="px-3 py-2 font-medium text-right">
                    {t("cp.metering.col.memMbHours")}
                  </TableHead>
                  <TableHead className="px-3 py-2 font-medium text-right">
                    {t("cp.metering.col.jobCount")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="max-md:block">
                {rows.map((r, i) => (
                  <TableRow
                    key={r.groupKey}
                    data-testid={`metering-row-${i}`}
                    className="border-border last:border-b-0 max-md:grid max-md:grid-cols-2 max-md:py-2"
                  >
                    <TableCell
                      className="px-3 py-2 text-xs max-md:col-span-2 max-md:font-medium [overflow-wrap:anywhere]"
                      title={r.groupKey}
                    >
                      {groupLabel(r.groupKey)}
                      {groupLabel(r.groupKey) !== r.groupKey && (
                        <span className="block text-xs text-muted-foreground">{r.groupKey}</span>
                      )}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right font-mono text-xs tabular-nums max-md:text-left">
                      <span
                        aria-hidden="true"
                        className="block font-sans text-muted-foreground md:hidden"
                      >
                        {t("cp.metering.col.cpuHours")}
                      </span>
                      {hours(r.cpuCoreSeconds)}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right font-mono text-xs tabular-nums max-md:text-left">
                      <span
                        aria-hidden="true"
                        className="block font-sans text-muted-foreground md:hidden"
                      >
                        {t("cp.metering.col.gpuHours")}
                      </span>
                      {hours(r.gpuSeconds)}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right font-mono text-xs tabular-nums max-md:text-left">
                      <span
                        aria-hidden="true"
                        className="block font-sans text-muted-foreground md:hidden"
                      >
                        {t("cp.metering.col.memMbHours")}
                      </span>
                      {hours(r.memoryMbSeconds)}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right font-mono text-xs tabular-nums max-md:text-left">
                      <span
                        aria-hidden="true"
                        className="block font-sans text-muted-foreground md:hidden"
                      >
                        {t("cp.metering.col.jobCount")}
                      </span>
                      {r.jobCount.toLocaleString()}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </section>

      <section>
        <CardHeader>
          <CardTitle>{t("cp.metering.col.cpuHours")}</CardTitle>
        </CardHeader>
        <CardContent>
          <MeteringChart rows={rows} groupLabel={groupLabel} />
        </CardContent>
      </section>
    </>
  );
  return (
    <div className="min-w-0 space-y-5" data-testid="cp-metering-page">
      <PageHeader
        mapAction={showWebhooks ? <FunctionMaps ids={["G10"]} /> : null}
        title={t("cp.metering.title")}
        subtitle={t(
          scopeToActiveOrganization ? "cp.metering.subtitle" : "settings.operations.meteringScope",
        )}
        actions={
          <>
            <NativeSelect
              aria-label={t("cp.metering.exportFormat")}
              value={format}
              onChange={(e) => setFilters({ ...selection, format: e.target.value })}
            >
              <option value="csv">CSV</option>
              <option value="json">JSON</option>
              <option value="parquet">Parquet</option>
            </NativeSelect>
            <Button
              variant="outline"
              data-testid="metering-export"
              disabled={!canExport}
              onClick={onExport}
            >
              {exporting ? t("cp.metering.exporting") : t("cp.metering.export")}
            </Button>
          </>
        }
      />

      {exportError?.path === exportPath ? (
        <div
          role="alert"
          className="text-xs text-status-failed"
          data-testid="metering-export-error"
        >
          {t("cp.metering.exportFailed")}: {exportError.message}
        </div>
      ) : null}

      <section className="@container">
        <CardContent className="kq-field-grid py-1 @min-[34rem]:grid-cols-2 @min-[55rem]:grid-cols-[1fr_1fr_1.5fr_1.5fr]">
          <div className="kq-form-field">
            <label htmlFor="metering-period">{t("cp.metering.periodLabel")}</label>
            <NativeSelect
              id="metering-period"
              data-testid="metering-period"
              data-flow-target="g10.n1"
              aria-invalid={unsupportedGrouping}
              aria-describedby={unsupportedGrouping ? "metering-grouping-error" : undefined}
              value={period}
              onChange={(e) =>
                setFilters({ ...selection, period: e.target.value as MeteringPeriod })
              }
            >
              {PERIODS.map((p) => (
                <option key={p} value={p}>
                  {t(`cp.metering.period.${p}`)}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="kq-form-field">
            <label htmlFor="metering-grouping">{t("cp.metering.groupingLabel")}</label>
            <NativeSelect
              id="metering-grouping"
              data-testid="metering-grouping"
              aria-invalid={unsupportedGrouping}
              aria-describedby={unsupportedGrouping ? "metering-grouping-error" : undefined}
              value={grouping}
              onChange={(e) =>
                setFilters({ ...selection, grouping: e.target.value as MeteringGrouping })
              }
            >
              {GROUPINGS.map((g) => (
                <option key={g} value={g}>
                  {t(`cp.metering.grouping.${g}`)}
                </option>
              ))}
            </NativeSelect>
          </div>
          {unsupportedGrouping && (
            <div className="col-span-full flex flex-wrap items-center gap-x-3 @min-[55rem]:col-span-2 @min-[55rem]:col-start-1 @min-[55rem]:row-start-2">
              <p id="metering-grouping-error" className="text-xs text-status-failed" role="alert">
                {t(
                  grouping === "job" ? "cp.metering.noJobBreakdown" : "cp.metering.noAppBreakdown",
                )}
              </p>
              <Button
                type="button"
                variant="link"
                size="sm"
                className="px-0 max-sm:min-h-11"
                onClick={showRawRecords}
              >
                {t("cp.metering.switchToRaw")}
              </Button>
            </div>
          )}
          <div className="kq-form-field">
            <label htmlFor="metering-from">{t("cp.metering.from")}</label>
            <Input
              id="metering-from"
              data-testid="metering-from"
              aria-invalid={!!rangeError}
              aria-describedby={rangeError ? "metering-range-error" : undefined}
              type="datetime-local"
              value={range.from}
              onChange={(event) =>
                setFilters({ ...selection, range: { ...range, from: event.target.value } })
              }
            />
          </div>
          <div className="kq-form-field">
            <label htmlFor="metering-to">{t("cp.metering.to")}</label>
            <Input
              id="metering-to"
              data-testid="metering-to"
              aria-invalid={!!rangeError}
              aria-describedby={rangeError ? "metering-range-error" : undefined}
              type="datetime-local"
              value={range.to}
              onChange={(event) =>
                setFilters({ ...selection, range: { ...range, to: event.target.value } })
              }
            />
          </div>
          {rangeError && (
            <div className="col-span-full flex flex-wrap items-center gap-x-3 @min-[55rem]:col-start-3">
              <p
                id="metering-range-error"
                className="text-xs text-status-failed"
                data-testid="metering-range-error"
                role="alert"
              >
                {rangeError}
              </p>
              <Button
                type="button"
                variant="link"
                size="sm"
                className="px-0 max-sm:min-h-11"
                onClick={() => {
                  setFilters({ ...selection, range: recentRange(7) });
                  document.getElementById("metering-from")?.focus();
                }}
              >
                {t("cp.metering.resetRange")}
              </Button>
            </div>
          )}
        </CardContent>
      </section>

      {q.error && filtersValid ? (
        <div
          className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm"
          data-testid="metering-error"
          role="alert"
        >
          <span>{toUserFacingError(q.error, t("cp.metering.loadFailed"))}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={q.isFetching}
            onClick={() => void q.refetch()}
          >
            {t("common.retry")}
          </Button>
        </div>
      ) : null}
      {overview}

      {showWebhooks ? (
        <MeteringWebhooks key={activeOrganizationId} organizationId={activeOrganizationId} />
      ) : null}
    </div>
  );
}
