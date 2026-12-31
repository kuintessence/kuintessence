import { type AuditSearchFields, auditActionCodes } from "@kuintessence/shared/browser";
import { useQuery } from "@tanstack/react-query";
import { ListFilter, X } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../lib/api-client";
import { getAuthState } from "../../lib/auth";
import type { AuditEntry } from "../../lib/dashboard-data";
import { useReloadSnapshot } from "../../lib/use-list-history";
import { toUserFacingError } from "../../lib/user-facing-error";
import { describeEvent } from "../dashboard/EventsList";
import { formatQuota } from "../files/path-picker-utils";
import { AuditDetails, auditDiffText } from "./audit-resource-path";
import { Button } from "./button";
import { Input } from "./input";
import { PaginationControls } from "./pagination-controls";
import { RefreshButton } from "./refresh-button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./table";

interface LogPage {
  entries: (Partial<AuditEntry> & { actorEmail?: string })[];
  total: number;
  searchable?: AuditSearchFields;
}
function quotaChange(entry: Partial<AuditEntry>) {
  if (!entry.action?.startsWith("storage.quota.request.")) return null;
  const { before, after } = entry.diff ?? {};
  if (
    !after ||
    typeof after !== "object" ||
    !("requestedQuotaBytes" in after) ||
    typeof after.requestedQuotaBytes !== "number"
  )
    return null;
  return {
    before:
      before &&
      typeof before === "object" &&
      "quotaBytes" in before &&
      typeof before.quotaBytes === "number"
        ? formatQuota(before.quotaBytes)
        : null,
    requested: formatQuota(after.requestedQuotaBytes),
  };
}
const PAGE_SIZE = 25;
interface RelatedFilter {
  key: "sameAction" | "sameTarget";
  value: string;
  label: string;
}
const emptyFilter = { search: "", from: "", to: "", related: null as RelatedFilter | null };

interface AuditSearchSnapshot {
  draft: typeof emptyFilter;
  filter: typeof emptyFilter;
  page: number;
  previousSearch: string;
}

export function LogViewer({
  endpoint,
  title,
  description,
}: {
  endpoint: string;
  title: string;
  description?: string;
}) {
  const { t, i18n } = useTranslation();
  const resultsStatus = useRef<HTMLDivElement>(null);
  const restored = useReloadSnapshot(
    "auditSearch",
    endpoint,
    (): AuditSearchSnapshot => ({
      draft,
      filter,
      page,
      previousSearch: previousSearch.current,
    }),
  );
  const [draft, setDraft] = useState(restored?.draft ?? restored?.filter ?? emptyFilter);
  const [filter, setFilter] = useState(restored?.filter ?? emptyFilter);
  const previousSearch = useRef(restored?.previousSearch ?? "");
  const [page, setPage] = useState(restored?.page ?? 0);
  const rangeError = Boolean(draft.from && draft.to && draft.from > draft.to);
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  function applyFilter(next: typeof emptyFilter) {
    setDraft(next);
    setFilter(next);
    setPage(0);
  }
  function showPage(next: number) {
    resultsStatus.current?.focus();
    setPage(next);
  }
  function showRelated(related: RelatedFilter | null) {
    resultsStatus.current?.focus();
    // Explore the whole history of a resource, then return to the original
    // keyword unless the user has submitted a new search in this scope.
    if (related && (!filter.related || filter.search)) previousSearch.current = filter.search;
    applyFilter({
      ...filter,
      related,
      search: related ? "" : filter.search || previousSearch.current,
    });
  }
  const query = useQuery({
    queryKey: [
      "log-viewer",
      endpoint,
      getAuthState().revision,
      filter,
      page,
      i18n.language,
      timezone,
    ],
    gcTime: 0,
    retry: false,
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({
        limit: String(PAGE_SIZE),
        offset: String(page * PAGE_SIZE),
      });
      if (filter.search) {
        params.set("search", filter.search);
        const term = filter.search.toLocaleLowerCase(i18n.language);
        const actions = auditActionCodes.filter((action) => {
          const event = describeEvent({ action, actor: "", target: "" });
          const label = t(event.labelKey, { defaultValue: event.defaultLabel });
          const actionLabel = label.toLocaleLowerCase(i18n.language);
          // Chinese event labels use the completed form (提交了作业). Also accept the button label (提交作业).
          return actionLabel.includes(term) || actionLabel.replace("了", "").includes(term);
        });
        if (actions.length) params.set("searchActions", actions.join(","));
      }
      if (filter.related) params.set(filter.related.key, filter.related.value);
      if (filter.from) params.set("from", new Date(filter.from).toISOString());
      if (filter.to)
        params.set("toExclusive", new Date(Date.parse(filter.to) + 60_000).toISOString());
      return api.get<LogPage>(`${endpoint}?${params}`, undefined, signal);
    },
  });
  const fields = query.data?.searchable;
  const searchFields =
    fields &&
    (["action", "actor", "target", "subject"] as const)
      .filter((key) => fields[key])
      .map((key) => t(`logViewer.${key}`));
  const searchDisabled = searchFields?.length === 0;
  const searchLabel = searchDisabled
    ? t("logViewer.noSearch")
    : searchFields && searchFields.length < 4
      ? t("logViewer.restricted", { fields: searchFields.join(" · ") })
      : t("logViewer.search");
  const searchUnavailable = searchDisabled && fields?.createdAt === false;
  const filtered = Boolean(filter.search || filter.related || filter.from || filter.to);
  const pendingFilters =
    draft.search.trim() !== filter.search || draft.from !== filter.from || draft.to !== filter.to;

  function searchRecords() {
    if (rangeError || searchUnavailable) return;
    applyFilter({ ...draft, search: draft.search.trim() });
    if (!pendingFilters && page === 0) void query.refetch();
  }

  return (
    <section className="space-y-3" data-testid="platform-audit-log">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold">{title}</h2>
          {description && <p className="text-sm text-muted-foreground">{description}</p>}
        </div>
        <RefreshButton
          onClick={() => {
            resultsStatus.current?.focus();
            if (pendingFilters) {
              searchRecords();
            } else {
              void query.refetch();
            }
          }}
          disabled={query.isFetching || rangeError}
          data-testid="platform-audit-refresh"
        />
      </div>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          searchRecords();
        }}
      >
        <Input
          className="min-w-0 flex-1 basis-52"
          type="search"
          disabled={searchDisabled}
          maxLength={200}
          aria-label={searchLabel}
          placeholder={searchLabel}
          value={draft.search}
          onChange={(event) => setDraft({ ...draft, search: event.target.value })}
        />
        {(["from", "to"] as const).map((key) => (
          <label key={key} className="grid min-w-0 flex-1 basis-full gap-1 text-xs sm:basis-56">
            {t(key === "from" ? "logViewer.fromTime" : "logViewer.toTime")}
            <Input
              type="datetime-local"
              className="max-w-full"
              aria-invalid={rangeError}
              aria-describedby={rangeError ? "audit-range-error" : undefined}
              disabled={fields?.createdAt === false}
              value={draft[key]}
              onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
            />
          </label>
        ))}
        <div className="flex items-center gap-2">
          <Button type="submit" variant="outline" disabled={rangeError || searchUnavailable}>
            {t("logViewer.searchButton")}
          </Button>
          <Button type="button" variant="ghost" onClick={() => applyFilter(emptyFilter)}>
            {t("logViewer.clear")}
          </Button>
        </div>
      </form>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {filter.related && (
          <Button
            variant="outline"
            size="sm"
            className="max-w-full"
            onClick={() => showRelated(null)}
          >
            <span className="truncate">
              {t(`logViewer.${filter.related.key}`)} · {filter.related.label}
            </span>
            <X aria-hidden />
            <span className="sr-only">{t("logViewer.clear")}</span>
          </Button>
        )}
        {pendingFilters && !rangeError && !searchUnavailable && (
          <span role="status" className="font-medium text-foreground">
            {t("logViewer.pendingFilters")}
          </span>
        )}
        {filter.related && !searchDisabled && <span>{t("logViewer.scopeHint")}</span>}
        <span>
          {fields?.createdAt === false
            ? t("logViewer.noTimeFilter")
            : t("logViewer.timeHint", { timezone })}
        </span>
        {draft.search && !searchDisabled && searchFields && searchFields.length < 4 && (
          <span>{searchLabel}</span>
        )}
        <div
          ref={resultsStatus}
          role="status"
          tabIndex={-1}
          className="ml-auto tabular-nums focus-visible:outline-ring"
        >
          {rangeError
            ? null
            : query.isPaused
              ? t("common.offlineNotice")
              : query.isFetching
                ? t("common.loading")
                : query.isSuccess
                  ? t("logViewer.total", { count: query.data.total })
                  : null}
        </div>
      </div>
      {rangeError && (
        <div className="flex flex-wrap items-center gap-2">
          <p id="audit-range-error" role="alert" className="text-sm text-status-failed">
            {t("cp.metering.fromAfterTo")}
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={searchUnavailable}
            onClick={() => {
              applyFilter({
                ...draft,
                search: draft.search.trim(),
                from: draft.to,
                to: draft.from,
              });
              resultsStatus.current?.focus();
            }}
          >
            {t("logViewer.swapRange")}
          </Button>
        </div>
      )}
      {rangeError || query.isPaused ? null : query.error ? (
        <div role="alert" className="text-sm text-status-failed" data-testid="platform-audit-error">
          {toUserFacingError(query.error, t("settings.operations.auditLog.loadFailed"))}
        </div>
      ) : query.isPending ? null : (
        <>
          <div className="overflow-x-auto border-y border-border" data-testid="log-viewer-records">
            <Table className="block text-sm md:table md:min-w-[38rem]">
              <TableHeader className="sr-only md:not-sr-only md:table-header-group">
                <TableRow>
                  {[
                    "logViewer.time",
                    "logViewer.action",
                    "logViewer.actor",
                    "logViewer.target",
                    "logViewer.detail",
                  ].map((key) => (
                    <TableHead key={key} className="whitespace-nowrap px-3 py-2">
                      {t(key)}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody className="block md:table-row-group">
                {query.data.entries.map((entry, index) => {
                  const event = entry.action
                    ? describeEvent({
                        ...entry,
                        actor: entry.actor ?? "",
                        action: entry.action,
                        target: entry.target ?? "",
                      })
                    : null;
                  const quota = quotaChange(entry);
                  const timestamp = Date.parse(entry.createdAt ?? "");
                  const actionLabel = event
                    ? t(event.labelKey, { defaultValue: event.defaultLabel })
                    : "—";
                  const targetLabel = event?.subject || entry.target || "—";
                  return (
                    <TableRow
                      key={entry.id ?? `${page}-${index}`}
                      className="grid grid-cols-1 gap-1 py-3 max-md:[&>td]:min-w-0 max-md:[&>td]:py-0 md:table-row md:py-0"
                    >
                      <TableCell className="whitespace-nowrap px-3 py-2 text-xs tabular-nums">
                        {Number.isNaN(timestamp)
                          ? "—"
                          : new Date(timestamp).toLocaleString(i18n.language, {
                              dateStyle: "short",
                              timeStyle: "long",
                            })}
                      </TableCell>
                      <TableCell
                        className="px-3 py-2 break-words max-md:font-medium md:max-w-64"
                        title={entry.action}
                      >
                        {entry.action && fields?.action !== false ? (
                          <RelatedEntry
                            filter={{ key: "sameAction", value: entry.action, label: actionLabel }}
                            onSelect={showRelated}
                          />
                        ) : (
                          actionLabel
                        )}
                      </TableCell>
                      <TableCell className="px-3 py-2 break-all text-xs md:max-w-48">
                        <span className="mr-2 text-muted-foreground md:hidden">
                          {t("logViewer.actor")}
                        </span>
                        {entry.actorEmail && (
                          <span className="block font-medium">
                            {t("logViewer.currentEmail", { email: entry.actorEmail })}
                          </span>
                        )}
                        {entry.actor || "—"}
                      </TableCell>
                      <TableCell className="flex items-center gap-2 px-3 py-2 break-words text-xs md:table-cell md:max-w-64">
                        <span className="shrink-0 text-muted-foreground md:hidden">
                          {t("logViewer.target")}
                        </span>
                        {entry.target && fields?.target !== false ? (
                          <RelatedEntry
                            filter={{ key: "sameTarget", value: entry.target, label: targetLabel }}
                            onSelect={showRelated}
                          />
                        ) : (
                          targetLabel
                        )}
                      </TableCell>
                      <TableCell className="px-3 py-2 md:max-w-sm">
                        <details className="md:open:w-72">
                          <summary className="cursor-pointer text-xs text-brand">
                            {t("logViewer.detail")}
                          </summary>
                          <AuditDetails entry={entry} />
                          {quota && (
                            <div className="mt-2 space-y-1">
                              {quota.before && (
                                <p>
                                  {t("files.quota.beforeDecision")} {quota.before}
                                </p>
                              )}
                              <p>
                                {t("logViewer.requestedQuota")} {quota.requested}
                              </p>
                            </div>
                          )}
                          {entry.diff && (
                            <details>
                              <summary className="cursor-pointer text-xs text-brand">
                                {t("logViewer.raw")}
                              </summary>
                              <pre className="mt-2 max-h-64 max-w-full overflow-auto whitespace-pre-wrap break-all text-xs">
                                {auditDiffText(entry.diff)}
                              </pre>
                            </details>
                          )}
                        </details>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            {query.data.entries.length === 0 && (
              <p className="py-8 text-center text-sm text-muted-foreground">
                {filtered ? t("logViewer.noMatches") : t("dashboard.noRecentEvents")}
              </p>
            )}
          </div>
          <div className="flex justify-end text-xs text-muted-foreground">
            <PaginationControls
              previous={{
                disabled: page === 0 || query.isFetching,
                onClick: () => showPage(page - 1),
              }}
              next={{
                disabled: (page + 1) * PAGE_SIZE >= query.data.total || query.isFetching,
                onClick: () => showPage(page + 1),
              }}
            >
              <span>{t("logViewer.page", { page: page + 1 })}</span>
            </PaginationControls>
          </div>
        </>
      )}
    </section>
  );
}

function RelatedEntry({
  filter,
  onSelect,
}: {
  filter: RelatedFilter;
  onSelect: (filter: RelatedFilter) => void;
}) {
  const { t } = useTranslation();
  const label = t(`logViewer.${filter.key}`);
  return (
    <button
      type="button"
      title={label}
      aria-label={`${label} · ${filter.label}`}
      className="inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-sm text-left hover:text-brand hover:underline focus-visible:outline-2 focus-visible:outline-ring"
      onClick={() => onSelect(filter)}
    >
      <span className="min-w-0 [overflow-wrap:anywhere]">{filter.label}</span>
      <ListFilter aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
    </button>
  );
}
