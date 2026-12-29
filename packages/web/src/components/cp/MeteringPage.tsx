import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useActiveOrganizationId } from "../../lib/active-organization";
import { downloadAuthedFile } from "../../lib/api-client";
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

const PERIODS: MeteringPeriod[] = ["raw", "hourly", "daily", "monthly"];
const GROUPINGS: MeteringGrouping[] = ["user", "org", "cluster", "app"];

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** Format a Date as a `datetime-local` input value (`YYYY-MM-DDTHH:mm`). */
function toLocalInput(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function localToIso(local: string): string | null {
  const t = Date.parse(local);
  if (Number.isNaN(t)) return null;
  return new Date(t).toISOString();
}

const QUERY_LIMIT = 1000;

function hours(seconds: number): string {
  return (seconds / 3600).toFixed(2);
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

  const now = useMemo(() => new Date(), []);
  const weekAgo = useMemo(() => new Date(now.getTime() - 7 * 24 * 3600 * 1000), [now]);

  const [from, setFrom] = useState<string>(() => toLocalInput(weekAgo));
  const [to, setTo] = useState<string>(() => toLocalInput(now));
  const [period, setPeriod] = useState<MeteringPeriod>("raw");
  const [grouping, setGrouping] = useState<MeteringGrouping>("org");
  const activeOrganizationId = useActiveOrganizationId(scopeToActiveOrganization);

  const fromIso = localToIso(from);
  const toIso = localToIso(to);
  const rangeError =
    !fromIso || !toIso
      ? t("cp.metering.invalidRange")
      : Date.parse(fromIso) > Date.parse(toIso)
        ? t("cp.metering.fromAfterTo")
        : null;
  const q = useMeteringQuery(
    {
      from: fromIso ?? "",
      to: toIso ?? "",
      period,
      grouping,
      limit: QUERY_LIMIT,
      ...(activeOrganizationId ? { orgIds: [activeOrganizationId] } : {}),
    },
    !rangeError,
  );
  const rows = q.data?.rows ?? [];
  const organizationName = useOrganizationName(grouping === "org");
  const groupLabel = (id: string) => (grouping === "org" ? organizationName(id) : id);

  const [format, setFormat] = useState("csv");
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  async function onExport(): Promise<void> {
    if (!fromIso || !toIso || rangeError) return;
    setExporting(true);
    setExportError(null);
    try {
      const qs = new URLSearchParams({
        from: fromIso,
        to: toIso,
        period,
        grouping,
        format,
      });
      if (activeOrganizationId) qs.set("orgIds", activeOrganizationId);
      await downloadAuthedFile(
        `/metering/export?${qs.toString()}`,
        `metering-${period}-${grouping}.${format}`,
      );
    } catch (err) {
      setExportError(toUserFacingError(err, t("cp.metering.loadFailed")));
    } finally {
      setExporting(false);
    }
  }

  const hideOverview = q.error || rangeError;
  const overview = hideOverview ? null : q.isLoading ? (
    <div className="text-sm text-muted-foreground">{t("cp.metering.loading")}</div>
  ) : rows.length === 0 ? (
    <div
      className="flex h-32 items-center justify-center border-border text-sm text-muted-foreground"
      data-testid="metering-empty"
      data-flow-target="g10.n2"
      tabIndex={-1}
    >
      {t("cp.metering.empty")}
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
            <Table className="min-w-[44rem] w-full text-sm" data-testid="metering-table">
              <TableHeader className=" text-left text-xs uppercase tracking-wide text-muted-foreground">
                <TableRow>
                  <TableHead className="px-3 py-2 font-medium">
                    {t("cp.metering.col.key")}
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
              <TableBody>
                {rows.map((r, i) => (
                  <TableRow
                    key={r.groupKey}
                    data-testid={`metering-row-${i}`}
                    className=" border-border last:border-b-0"
                  >
                    <TableCell className="px-3 py-2 text-xs" title={r.groupKey}>
                      {groupLabel(r.groupKey)}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right font-mono text-xs tabular-nums">
                      {hours(r.cpuCoreSeconds)}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right font-mono text-xs tabular-nums">
                      {hours(r.gpuSeconds)}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right font-mono text-xs tabular-nums">
                      {hours(r.memoryMbSeconds)}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right font-mono text-xs tabular-nums">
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
        subtitle={t("cp.metering.subtitle")}
        actions={
          <>
            <NativeSelect
              aria-label={t("cp.metering.exportFormat")}
              value={format}
              onChange={(e) => setFormat(e.target.value)}
            >
              <option value="csv">CSV</option>
              <option value="json">JSON</option>
              <option value="parquet">Parquet</option>
            </NativeSelect>
            <Button
              variant="outline"
              data-testid="metering-export"
              disabled={exporting || rows.length === 0 || Boolean(rangeError)}
              onClick={onExport}
            >
              {exporting ? t("cp.metering.exporting") : t("cp.metering.export")}
            </Button>
          </>
        }
      />

      {exportError ? (
        <div className="text-xs text-status-failed" data-testid="metering-export-error">
          {t("cp.metering.exportFailed")}: {exportError}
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
              value={period}
              onChange={(e) => setPeriod(e.target.value as MeteringPeriod)}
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
              value={grouping}
              onChange={(e) => setGrouping(e.target.value as MeteringGrouping)}
            >
              {GROUPINGS.map((g) => (
                <option key={g} value={g}>
                  {t(`cp.metering.grouping.${g}`)}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="kq-form-field">
            <label htmlFor="metering-from">{t("cp.metering.from")}</label>
            <Input
              id="metering-from"
              data-testid="metering-from"
              aria-invalid={!!rangeError}
              aria-describedby={rangeError ? "metering-range-error" : undefined}
              type="datetime-local"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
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
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </div>
          {rangeError && (
            <p
              id="metering-range-error"
              className="col-span-full text-xs text-status-failed @min-[55rem]:col-start-3"
              data-testid="metering-range-error"
              role="alert"
            >
              {rangeError}
            </p>
          )}
        </CardContent>
      </section>

      {q.error ? (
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
            disabled={q.isFetching || Boolean(rangeError)}
            onClick={() => void q.refetch()}
          >
            {t("common.retry")}
          </Button>
        </div>
      ) : null}
      {overview}

      {showWebhooks ? <MeteringWebhooks organizationId={activeOrganizationId} /> : null}
    </div>
  );
}
