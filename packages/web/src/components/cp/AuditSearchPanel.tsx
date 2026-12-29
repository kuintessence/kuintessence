import { ChevronDown, ChevronRight, Filter, Search } from "lucide-react";
import { Fragment, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AuditEntry } from "../../lib/cp-client";
import { compactUuid } from "../../lib/format";
import { useCpSearchAudit } from "../../lib/use-cp-audit";
import { toUserFacingError } from "../../lib/user-facing-error";
import { describeEvent } from "../dashboard/EventsList";
import { AuditResourcePath } from "../ui/audit-resource-path";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { FormField } from "../ui/form-field";
import { Input } from "../ui/input";
import { PageHeader } from "../ui/page";
import { PaginationControls } from "../ui/pagination-controls";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { localMinute, recentRange, reportBoundary } from "./report-time-range";

const PAGE_SIZE = 50;
const queueActions = new Map([
  ["queue.registry.create", "cp.audit.queueActions.create"],
  ["queue.registry.update", "cp.audit.queueActions.update"],
]);
const accountActions = new Map([
  ["sandbox.execution-account.create", "cp.audit.accountActions.create"],
  ["sandbox.execution-account.status", "cp.audit.accountActions.status"],
  ["sandbox.execution-account.allowed-queues.update", "cp.audit.accountActions.queues"],
  ["sandbox.account-mapping.request", "cp.audit.accountActions.request"],
  ["sandbox.account-mapping.approved", "cp.audit.accountActions.approved"],
  ["sandbox.account-mapping.rejected", "cp.audit.accountActions.rejected"],
  ["sandbox.account-mapping.revoked", "cp.audit.accountActions.revoked"],
  ["sandbox.account-mapping.default", "cp.audit.accountActions.default"],
  ["sandbox.account-delegation.update", "cp.audit.accountActions.delegation"],
]);
const SENSITIVE_FIELD =
  /secret|token|password|credential|private.?key|api.?key|access.?key|authorization|bearer|passphrase|pem/i;
const INTERNAL_DIAGNOSTIC_FIELD =
  /^(?:error|errors|errorMessage|message|stack|stackTrace|stderr|stdout|statusText|diagnosticMessage|exception|traceback)$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fieldAsString(source: Record<string, unknown>, field: string): string | null {
  const value = source[field];
  if (typeof value === "string" && value.trim() !== "") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return null;
}

function auditSummary(row: AuditEntry, t: (key: string, opts: { value: string }) => string) {
  const diff = isRecord(row.diff) ? row.diff : null;
  const after = diff && isRecord(diff.after) ? diff.after : null;
  const before = diff && isRecord(diff.before) ? diff.before : null;
  const source = after ?? before;
  if (!source) return "";
  if (row.action && queueActions.has(row.action)) return fieldAsString(source, "name") ?? "";

  const fields = [
    { key: "reason", value: fieldAsString(source, "reason") },
    { key: "fingerprint", value: fieldAsString(source, "fingerprint") },
    { key: "decision", value: fieldAsString(source, "decision") },
    { key: "revokedAt", value: fieldAsString(source, "revokedAt") },
    { key: "expiresAt", value: fieldAsString(source, "expiresAt") },
  ];

  const entries = fields.flatMap(({ key, value }) => {
    if (!value) return [];
    return [t(`cp.audit.summary.${key}`, { value })];
  });

  return entries.join(", ");
}

function sanitizeAuditValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeAuditValue(item));
  }
  if (!isRecord(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, nested]) => [
      key,
      SENSITIVE_FIELD.test(key)
        ? "[redacted]"
        : INTERNAL_DIAGNOSTIC_FIELD.test(key)
          ? "[internal details hidden]"
          : sanitizeAuditValue(nested),
    ]),
  );
}

function auditDiffText(row: AuditEntry): string {
  const diff = isRecord(row.diff) ? row.diff : null;
  return JSON.stringify(sanitizeAuditValue(diff ?? {}), null, 2);
}

function actionCategory(
  action: string,
): "agent" | "security" | "software" | "job" | "workflow" | "account" | "queue" | "other" {
  if (accountActions.has(action)) return "account";
  if (queueActions.has(action)) return "queue";
  if (action.includes("cert") || action.includes("ssh") || action.includes("auth")) {
    return "security";
  }
  if (action.startsWith("agent_") || action.startsWith("agent.")) return "agent";
  if (action.startsWith("software.")) return "software";
  if (action.startsWith("job.")) return "job";
  if (action.startsWith("workflow.")) return "workflow";
  return "other";
}

function categoryVariant(
  category: ReturnType<typeof actionCategory>,
): "brand" | "cancelled" | "default" | "failed" | "outline" | "running" {
  if (category === "security") return "failed";
  if (category === "agent") return "running";
  if (category === "software") return "brand";
  if (category === "job") return "default";
  if (category === "workflow") return "cancelled";
  return "outline";
}

export function AuditSearchPanel() {
  const { t, i18n } = useTranslation();
  const eventTime = new Intl.DateTimeFormat(i18n?.language, {
    dateStyle: "short",
    timeStyle: "medium",
  });
  const [range, setRange] = useState(() => recentRange(1));
  const [text, setText] = useState<string>("");
  const [validation, setValidation] = useState<{ field: "from" | "to"; message: string } | null>(
    null,
  );
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const search = useCpSearchAudit();
  const submitted = search.variables;
  const fromIso = reportBoundary(range.from, "from");
  const toIso = reportBoundary(range.to, "to");
  const previousFilters =
    submitted &&
    (fromIso !== submitted.from || toIso !== submitted.to || text.trim() !== (submitted.text ?? ""))
      ? {
          from: localMinute(new Date(submitted.from)),
          to: localMinute(new Date(submitted.to)),
          text: submitted.text ?? "",
        }
      : null;

  const showRangeError = (field: "from" | "to", message: string) => {
    setValidation({ field, message });
    document.getElementById(`cp-audit-${field}`)?.focus();
  };

  const runSearch = (value = text) => {
    const searchText = value.trim();
    setText(searchText);
    if (!fromIso) {
      showRangeError("from", t("cp.audit.fromInvalid"));
      return;
    }
    if (!toIso) {
      showRangeError("to", t("cp.audit.toInvalid"));
      return;
    }
    if (Date.parse(fromIso) > Date.parse(toIso)) {
      showRangeError("from", t("cp.audit.fromAfterTo"));
      return;
    }
    setValidation(null);
    setExpandedId(null);
    search.mutate({
      from: fromIso,
      to: toIso,
      text: searchText || undefined,
      limit: PAGE_SIZE,
      offset: 0,
    });
  };

  const applyQuickFilter = (value: string) => {
    document.getElementById("cp-audit-text")?.focus();
    runSearch(value);
  };

  const hasSearchError = Boolean(search.error || validation);
  const items: AuditEntry[] = hasSearchError ? [] : (search.data?.items ?? []);
  const total = hasSearchError ? 0 : (search.data?.total ?? 0);
  const offset = submitted?.offset ?? 0;

  const changePage = (nextOffset: number) => {
    if (!submitted || search.isPending) return;
    setValidation(null);
    setExpandedId(null);
    search.mutate({ ...submitted, offset: nextOffset });
  };

  return (
    <div className="@container space-y-5" data-testid="cp-audit-panel">
      <PageHeader title={t("cp.audit.title")} />

      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!search.isPending) runSearch();
        }}
        className="space-y-3"
        data-testid="cp-audit-search-form"
      >
        <div className="kq-field-grid @min-[34rem]:grid-cols-2 @min-[56rem]:grid-cols-[1fr_1fr_1.4fr]">
          {(["from", "to"] as const).map((field) => (
            <FormField
              key={field}
              id={`cp-audit-${field}`}
              label={t(`cp.audit.${field}Label`)}
              error={
                validation?.field === field ? (
                  <span className="flex flex-wrap items-center gap-x-3">
                    <span data-testid="cp-audit-validation">{validation.message}</span>
                    <Button
                      type="button"
                      variant="link"
                      size="sm"
                      className="px-0 max-sm:min-h-11"
                      onClick={() => {
                        setValidation(null);
                        setRange(recentRange(1));
                        document.getElementById("cp-audit-from")?.focus();
                      }}
                    >
                      {t("cp.audit.resetRange")}
                    </Button>
                  </span>
                ) : undefined
              }
            >
              {(control) => (
                <Input
                  {...control}
                  data-testid={control.id}
                  type="datetime-local"
                  value={range[field]}
                  onChange={(event) => {
                    setValidation(null);
                    setRange({ ...range, [field]: event.target.value });
                  }}
                />
              )}
            </FormField>
          ))}
          <div className="kq-form-field col-span-full @min-[56rem]:col-auto">
            <label htmlFor="cp-audit-text">{t("cp.audit.textLabel")}</label>
            <div className="flex min-w-0 gap-2">
              <Input
                id="cp-audit-text"
                data-testid="cp-audit-text"
                type="search"
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
              <Button
                type="submit"
                data-testid="cp-audit-search-submit"
                disabled={search.isPending}
              >
                <Search />
                {t("cp.audit.search")}
              </Button>
            </div>
          </div>
        </div>
        {search.error && !validation ? (
          <p
            role="alert"
            className="text-sm text-status-failed [overflow-wrap:anywhere]"
            data-testid="cp-audit-error"
          >
            {toUserFacingError(search.error, t("cp.audit.loadFailed"))}
          </p>
        ) : null}
        {search.isPending ? <p role="status">{t("common.loading")}</p> : null}
        {search.data && !hasSearchError ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <p
              role="status"
              className="min-w-0 text-sm text-muted-foreground tabular-nums [overflow-wrap:anywhere]"
            >
              {previousFilters ? (
                <span className="font-medium text-foreground">
                  {t("cp.audit.appliedWindow", {
                    from: previousFilters.from.replace("T", " "),
                    to: previousFilters.to.replace("T", " "),
                  })}{" "}
                  · {previousFilters.text || t("cp.audit.allActions")} ·{" "}
                </span>
              ) : null}
              <span data-testid="cp-audit-total">{t("cp.audit.totalCount", { total })}</span>
            </p>
            {previousFilters ? (
              <Button
                type="button"
                variant="link"
                size="sm"
                className="px-0 max-sm:min-h-11"
                onClick={() => {
                  setRange({ from: previousFilters.from, to: previousFilters.to });
                  setText(previousFilters.text);
                  document.getElementById("cp-audit-text")?.focus();
                }}
              >
                {t("cp.audit.restoreFilters")}
              </Button>
            ) : null}
          </div>
        ) : null}
      </form>

      {search.data && !hasSearchError && items.length === 0 ? (
        <div
          className="flex h-32 items-center justify-center border-border text-sm text-muted-foreground"
          data-testid="cp-audit-empty"
        >
          {t("cp.audit.noResults")}
        </div>
      ) : null}

      {items.length > 0 ? (
        <div
          className="overflow-x-auto overscroll-x-contain border-border"
          data-testid="cp-audit-table-scroll"
        >
          <Table className="kq-ops-table min-w-[72rem] w-full text-sm @min-[64rem]:min-w-full">
            <TableHeader className=" text-left text-xs uppercase tracking-wide text-muted-foreground">
              <TableRow>
                <TableHead className="px-3 py-2 font-medium">
                  {t("cp.audit.col.createdAt")}
                </TableHead>
                <TableHead className="px-3 py-2 font-medium">{t("cp.audit.col.actor")}</TableHead>
                <TableHead className="px-3 py-2 font-medium">{t("cp.audit.col.action")}</TableHead>
                <TableHead className="px-3 py-2 font-medium">{t("cp.audit.col.target")}</TableHead>
                <TableHead className="px-3 py-2 font-medium">{t("cp.audit.col.summary")}</TableHead>
                <TableHead className="px-3 py-2 font-medium">{t("cp.audit.col.details")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((row, idx) => {
                const id = String(row.id ?? idx);
                const action = String(row.action ?? "");
                const target = String(row.target ?? "");
                const actionLabel = accountActions.get(action) ?? queueActions.get(action);
                const event = describeEvent({
                  action,
                  target,
                  actor: row.actor ?? "",
                  diff: row.diff,
                });
                const isResource =
                  action.startsWith("interconnect.") || action.startsWith("compute-provider.");
                const isQuota = action.startsWith("storage.quota.request.");
                const useEvent =
                  isResource ||
                  isQuota ||
                  action === "preferences.cluster_cost_rates.update" ||
                  action === "job.submit" ||
                  action === "job.cancel";
                const summary = [
                  useEvent
                    ? t(event.labelKey, { defaultValue: event.defaultLabel })
                    : actionLabel && t(actionLabel),
                  isResource ? event.subject : isQuota ? null : auditSummary(row, t),
                ]
                  .filter(Boolean)
                  .join(" · ");
                const timestamp = Date.parse(row.createdAt ?? "");
                const expanded = expandedId === id;
                const category = actionCategory(action);
                return (
                  <Fragment key={id}>
                    <TableRow
                      data-testid={`cp-audit-row-${id}`}
                      className="border-border last:border-b-0 [overflow-wrap:anywhere]"
                    >
                      <TableCell
                        data-label={t("cp.audit.col.createdAt")}
                        className="px-3 py-2 text-xs tabular-nums"
                      >
                        {Number.isFinite(timestamp) ? (
                          <time dateTime={row.createdAt} title={row.createdAt}>
                            {eventTime.format(timestamp)}
                          </time>
                        ) : (
                          row.createdAt || "—"
                        )}
                      </TableCell>
                      <TableCell
                        data-label={t("cp.audit.col.actor")}
                        className="px-3 py-2 text-xs"
                        title={String(row.actor ?? "")}
                      >
                        {String(row.actorName || row.actorEmail || row.actor || "")}
                      </TableCell>
                      <TableCell data-label={t("cp.audit.col.action")} className="px-3 py-2">
                        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1.5 lg:min-w-[18rem]">
                          <Badge
                            variant={categoryVariant(category)}
                            className="w-fit whitespace-nowrap"
                          >
                            {useEvent ? t(event.categoryKey) : t(`cp.audit.category.${category}`)}
                          </Badge>
                          <code className="col-start-1 min-w-0 text-balance text-xs [overflow-wrap:anywhere]">
                            {action}
                          </code>
                          {action ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="col-start-2 row-start-1 row-span-2 size-8"
                              title={t("cp.audit.quickFilterAction")}
                              aria-label={t("cp.audit.quickFilterAction")}
                              disabled={search.isPending}
                              onClick={() => applyQuickFilter(action)}
                              data-testid={`cp-audit-filter-action-${id}`}
                            >
                              <Filter className="h-3.5 w-3.5" />
                            </Button>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell data-label={t("cp.audit.col.target")} className="px-3 py-2">
                        <div className="flex min-w-0 items-center gap-1.5 lg:min-w-36">
                          <code className="min-w-0 text-xs" title={target}>
                            {compactUuid(target)}
                          </code>
                          {target ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="size-8"
                              title={t("cp.audit.quickFilterTarget")}
                              aria-label={t("cp.audit.quickFilterTarget")}
                              disabled={search.isPending}
                              onClick={() => applyQuickFilter(target)}
                              data-testid={`cp-audit-filter-target-${id}`}
                            >
                              <Filter className="h-3.5 w-3.5" />
                            </Button>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell
                        data-label={t("cp.audit.col.summary")}
                        className="px-3 py-2 text-xs text-muted-foreground lg:max-w-[17rem]"
                      >
                        {summary || "-"}
                      </TableCell>
                      <TableCell data-label={t("cp.audit.col.details")} className="px-3 py-2">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-expanded={expanded}
                          onClick={() => setExpandedId((current) => (current === id ? null : id))}
                          data-testid={`cp-audit-details-toggle-${id}`}
                        >
                          {expanded ? (
                            <ChevronDown className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5" />
                          )}
                          {expanded ? t("cp.audit.hideDetails") : t("cp.audit.showDetails")}
                        </Button>
                      </TableCell>
                    </TableRow>
                    {expanded ? (
                      <TableRow className=" border-border ">
                        <TableCell colSpan={6} className="px-3 py-3">
                          <div className="space-y-2" data-testid={`cp-audit-details-${id}`}>
                            <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                              {row.id && (
                                <>
                                  <dt className="text-muted-foreground">{t("cp.audit.eventId")}</dt>
                                  <dd className="select-all font-mono font-normal [overflow-wrap:anywhere]">
                                    {row.id}
                                  </dd>
                                </>
                              )}
                              {target && (
                                <>
                                  <dt className="text-muted-foreground">
                                    {t("cp.audit.col.target")}
                                  </dt>
                                  <dd className="select-all font-mono font-normal [overflow-wrap:anywhere]">
                                    {target}
                                  </dd>
                                </>
                              )}
                            </dl>
                            <AuditResourcePath action={action} diff={row.diff} />
                            <div className="text-xs font-medium text-muted-foreground">
                              {t("cp.audit.detailsTitle")}
                            </div>
                            <pre className="max-h-80 overflow-auto whitespace-pre-wrap border-border p-3 font-mono text-xs font-normal leading-5 [overflow-wrap:anywhere]">
                              {auditDiffText(row)}
                            </pre>
                          </div>
                        </TableCell>
                      </TableRow>
                    ) : null}
                  </Fragment>
                );
              })}
            </TableBody>
          </Table>
        </div>
      ) : null}
      {search.data && !hasSearchError && total > PAGE_SIZE ? (
        <PaginationControls
          role="navigation"
          data-testid="cp-audit-pagination"
          previous={{
            disabled: search.isPending || offset === 0,
            onClick: () => changePage(Math.max(0, offset - PAGE_SIZE)),
            "data-testid": "cp-audit-previous",
            children: t("jobs.pagination.previous"),
          }}
          next={{
            disabled: search.isPending || offset + PAGE_SIZE >= total,
            onClick: () => changePage(offset + PAGE_SIZE),
            "data-testid": "cp-audit-next",
            children: t("jobs.pagination.next"),
          }}
        >
          <span className="text-xs tabular-nums text-muted-foreground">
            {t("jobs.pagination.range", { start: offset + 1, end: offset + items.length, total })}
          </span>
        </PaginationControls>
      ) : null}
    </div>
  );
}
