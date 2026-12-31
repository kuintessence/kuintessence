import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useFormMutation } from "../../lib/use-form-mutation";
import { useWorkspaceGuard } from "../../lib/use-workspace-guard";
import { toUserFacingError } from "../../lib/user-facing-error";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { Input, Textarea } from "../ui/input";
import { NativeSelect } from "../ui/native-select";
import { PaginationControls } from "../ui/pagination-controls";
import { RefreshButton } from "../ui/refresh-button";
import { SearchInput } from "../ui/search-input";

interface ReviewRequest {
  id: string;
  title: string;
  requester: string;
  target: string;
  summary?: ReactNode;
  identifiers: string[] | Record<string, string>;
  reason: string | null;
  createdAt: string;
  status?: string;
  additionalStatus?: string;
  decidedAt?: string | null;
  decidedAtLabel?: string;
  decisionNote?: string | null;
  approvalBlocked?: string;
  reviewBlocked?: string;
  revocation?: {
    label: string;
    confirmation: string;
    success: string;
    execute: () => Promise<void>;
  };
}

interface RequestReviewQueueProps {
  title: string;
  requests: ReviewRequest[];
  statusLabels?: Record<string, string>;
  searchPlaceholder?: string;
  showIdentifiersInList?: boolean;
  loading: boolean;
  failed: boolean;
  readOnly?: boolean;
  allowExpiry?: boolean;
  noteVisibility?: string;
  applicantFeedbackLabel?: string;
  noteMode?: "required" | "optional" | "hidden";
  refresh: () => unknown;
  decide: (
    id: string,
    decision: "approved" | "rejected",
    note: string,
    expiresAt?: string,
    applicantFeedback?: string,
  ) => Promise<unknown>;
}

const PAGE_SIZE = 8;

function futureExpiry(localValue: string): Date | null {
  const date = new Date(localValue);
  if (!(date.getTime() > Date.now())) return null;
  // Reject local times skipped by daylight saving instead of silently moving the deadline.
  const localTime = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return localTime.toISOString().slice(0, 16) === localValue ? date : null;
}

export function RequestReviewQueue({
  title,
  requests,
  statusLabels,
  searchPlaceholder,
  showIdentifiersInList = false,
  loading,
  failed,
  readOnly,
  allowExpiry = false,
  noteMode = "required",
  noteVisibility,
  applicantFeedbackLabel,
  refresh,
  decide,
}: RequestReviewQueueProps) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const isCurrentView = useWorkspaceGuard();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState(() => {
    if (!statusLabels) return "pending";
    const status = new URLSearchParams(window.location.search).get("reviewStatus");
    return status && (status === "all" || Object.hasOwn(statusLabels, status)) ? status : "pending";
  });
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<ReviewRequest | null>(null);
  const [note, setNote] = useState("");
  const noteId = useId();
  const [applicantFeedback, setApplicantFeedback] = useState("");
  const expiryId = useId();
  const [expiry, setExpiry] = useState<string | null>(null);
  function closeReview() {
    if (
      (!note && !applicantFeedback && expiry === null) ||
      window.confirm(t("common.discardConfirm"))
    )
      setSelected(null);
  }
  const expiryDate = expiry ? futureExpiry(expiry) : null;
  const invalidExpiry = allowExpiry && expiry !== null && !expiryDate;
  const heading = useRef<HTMLHeadingElement>(null);
  const statusSelect = useRef<HTMLSelectElement>(null);
  const decisionSaved = useRef(false);
  const filter = search.trim().toLowerCase();
  const filteredByStatus =
    statusLabels && statusFilter !== "all"
      ? requests.filter(
          (request) => request.status === statusFilter || request.additionalStatus === statusFilter,
        )
      : requests;
  function matchesSearch(item: ReviewRequest) {
    if (!filter) return true;
    return [
      item.id,
      item.title,
      item.requester,
      item.target,
      item.reason,
      item.decisionNote,
      ...Object.values(item.identifiers),
    ]
      .join(" ")
      .toLowerCase()
      .includes(filter);
  }
  const matches = filteredByStatus.filter(matchesSearch);
  const otherMatches =
    statusLabels && statusFilter !== "all" && !matches.length
      ? requests.filter(matchesSearch).length
      : 0;
  function selectStatus(status: string) {
    const url = new URL(window.location.href);
    if (status === "pending") url.searchParams.delete("reviewStatus");
    else url.searchParams.set("reviewStatus", status);
    window.history.replaceState(window.history.state, "", url);
    setStatusFilter(status);
    setPage(1);
  }
  function isHistory(request: ReviewRequest) {
    return !!statusLabels && request.status !== "pending";
  }
  const pageCount = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const start = (currentPage - 1) * PAGE_SIZE;
  const active = requests.find(
    (request) => request.id === selected?.id && request.createdAt === selected.createdAt,
  );
  const detail = active ?? selected;
  const completed = !!detail && isHistory(detail);
  const viewOnly = readOnly || completed;
  const review = useFormMutation({
    mutationFn: async (decision: "approved" | "rejected" | "revoked") => {
      if (decision === "revoked") {
        if (readOnly || failed || active?.status !== "approved" || !active.revocation)
          throw new Error(t("settings.review.unavailable"));
        await active.revocation.execute();
        return active.revocation.success;
      }
      if (!active || failed || viewOnly || active.reviewBlocked) {
        throw new Error(t("settings.review.unavailable"));
      }
      if (decision === "approved" && active.approvalBlocked)
        throw new Error(active.approvalBlocked);
      let expiresAt: string | undefined;
      if (decision === "approved" && allowExpiry && expiry !== null) {
        const deadline = futureExpiry(expiry);
        if (!deadline) throw new Error(t("settings.review.invalidExpiry"));
        expiresAt = deadline.toISOString();
      }
      if (decision === "rejected" && applicantFeedbackLabel) {
        await decide(active.id, decision, note.trim(), undefined, applicantFeedback.trim());
      } else {
        await decide(active.id, decision, note.trim(), expiresAt);
      }
      return t(`settings.review.${decision}`, { title: active.title });
    },
    onSuccess: (message) => {
      if (!isCurrentView()) return;
      toast.success(message);
      decisionSaved.current = true;
      setSelected(null);
    },
    onSettled: () => {
      if (!isCurrentView()) return;
      void queryClient.invalidateQueries({ queryKey: ["platform-operations-attention"] });
      return refresh();
    },
  });
  const disabled =
    !active ||
    !!active.reviewBlocked ||
    viewOnly ||
    failed ||
    review.isPending ||
    (noteMode === "required" && !note.trim());
  const searchLabel = searchPlaceholder ?? t("settings.review.search");

  function requestTimeText(timestamp: string, label = t("settings.review.createdAt")) {
    const time = new Date(timestamp).toLocaleString(i18n?.language, {
      dateStyle: "medium",
      timeStyle: "medium",
    });
    return `${label} ${time}`;
  }

  function renderRequestTime(timestamp: string, label?: string) {
    return (
      <time dateTime={timestamp} className="block text-xs text-muted-foreground tabular-nums">
        {requestTimeText(timestamp, label)}
      </time>
    );
  }

  function renderStatus(request: ReviewRequest) {
    if (!statusLabels || !request.status) return null;
    return (
      <Badge
        variant={
          request.status === "approved"
            ? "succeeded"
            : request.status === "rejected"
              ? "failed"
              : "outline"
        }
      >
        {statusLabels[request.status] ?? request.status}
      </Badge>
    );
  }

  return (
    <section className="@container min-w-0 space-y-3" data-testid="request-review-queue">
      <div className="flex flex-wrap items-center gap-2">
        <h2
          ref={heading}
          tabIndex={-1}
          className="text-xl font-semibold tracking-tight focus:outline-none"
        >
          {title}
        </h2>
        {!failed && !loading && (
          <Badge variant="outline" className="tabular-nums" aria-live="polite">
            {filter && filteredByStatus.length
              ? `${matches.length} / ${filteredByStatus.length}`
              : matches.length}
          </Badge>
        )}
        {statusLabels && (
          <NativeSelect
            ref={statusSelect}
            aria-label={t("settings.review.statusFilter")}
            value={statusFilter}
            onChange={(event) => selectStatus(event.target.value)}
          >
            <option value="all">{t("settings.review.allStatuses")}</option>
            {Object.entries(statusLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </NativeSelect>
        )}
        <div className="ml-auto flex w-full min-w-0 gap-2 sm:w-auto">
          <SearchInput
            type="search"
            containerClassName="flex-1 sm:w-64"
            placeholder={searchLabel}
            aria-label={searchLabel}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
          />
          <RefreshButton disabled={loading} onClick={refresh} />
        </div>
      </div>
      {readOnly && matches.some((request) => !isHistory(request)) && (
        <p className="text-sm text-muted-foreground">{t("settings.review.desktop")}</p>
      )}
      {failed ? (
        <p role="alert" className="text-sm text-status-failed">
          {t("settings.review.loadFailed")}
        </p>
      ) : loading || !matches.length ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"
        >
          {loading
            ? t("common.loading")
            : filter || statusFilter !== "pending"
              ? t("settings.review.noMatches")
              : t("settings.review.empty")}
          {!loading && otherMatches > 0 && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                selectStatus("all");
                statusSelect.current?.focus();
              }}
            >
              {t("settings.review.showAll", { count: otherMatches })}
            </Button>
          )}
        </div>
      ) : (
        <ul className="divide-y divide-border border-y border-border">
          {matches.slice(start, start + PAGE_SIZE).map((request) => {
            const reviewLabel = t(
              readOnly || isHistory(request) ? "settings.review.view" : "settings.review.open",
            );
            const applicant = request.title === request.requester ? null : request.requester;
            const status = request.status && statusLabels?.[request.status];
            const applicantInfo = (
              <>
                {applicant && <p>{applicant}</p>}
                {renderRequestTime(request.createdAt)}
              </>
            );
            const target = <p className="whitespace-pre-line">{request.target}</p>;
            return (
              <li key={request.id} className="flex flex-wrap items-center gap-3 py-4 text-sm">
                <div className="grid min-w-0 flex-1 gap-1 [overflow-wrap:anywhere] @3xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.25fr)] @3xl:items-center @3xl:gap-5">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <h3 className="min-w-0 font-semibold">{request.title}</h3>
                      {statusFilter === "all" && renderStatus(request)}
                    </div>
                    {request.summary ? applicantInfo : target}
                  </div>
                  <div className="space-y-1">{request.summary ? target : applicantInfo}</div>
                  <div className="space-y-1">
                    {showIdentifiersInList &&
                      Object.values(request.identifiers).map((line) => (
                        <p key={line} className="line-clamp-2">
                          {line}
                        </p>
                      ))}
                    {request.reason && <p className="line-clamp-2">{request.reason}</p>}
                    {request.decisionNote && (
                      <p className="line-clamp-2 text-muted-foreground">
                        {t("settings.review.decisionNote")} · {request.decisionNote}
                      </p>
                    )}
                    {(request.reviewBlocked || request.approvalBlocked) && (
                      <p className="text-status-failed">
                        {request.reviewBlocked || request.approvalBlocked}
                      </p>
                    )}
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-label={[
                    reviewLabel,
                    status,
                    request.title,
                    request.target,
                    applicant,
                    status && requestTimeText(request.createdAt),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  disabled={!!request.reviewBlocked || review.isPending}
                  onClick={() => {
                    review.reset();
                    decisionSaved.current = false;
                    setNote("");
                    setApplicantFeedback("");
                    setExpiry(null);
                    setSelected(request);
                  }}
                >
                  {reviewLabel}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {pageCount > 1 && (
        <PaginationControls
          previous={{ disabled: currentPage === 1, onClick: () => setPage(currentPage - 1) }}
          next={{ disabled: currentPage === pageCount, onClick: () => setPage(currentPage + 1) }}
        >
          {currentPage} / {pageCount}
        </PaginationControls>
      )}
      {detail && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !review.isPending) closeReview();
          }}
        >
          <DialogContent
            dismissible={!review.isPending}
            dirty={!!note || !!applicantFeedback || expiry !== null}
            outsideDismissPolicy="when-pristine"
            onCloseAutoFocus={(event) => {
              if (decisionSaved.current || !active) {
                event.preventDefault();
                (statusSelect.current ?? heading.current)?.focus();
              }
            }}
          >
            <DialogHeader>
              <DialogTitle>{detail.summary ? title : detail.title}</DialogTitle>
              <DialogDescription
                className={detail.summary ? "sr-only" : "[overflow-wrap:anywhere]"}
              >
                {detail.target}
              </DialogDescription>
            </DialogHeader>
            <DialogBody className="space-y-5 text-sm [overflow-wrap:anywhere]">
              <div className="space-y-1">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  {detail.summary && <p className="text-base font-semibold">{detail.title}</p>}
                  {detail.requester !== detail.title && <p>{detail.requester}</p>}
                </div>
                <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                  {renderRequestTime(detail.createdAt)}
                  {Array.isArray(detail.identifiers) ? (
                    detail.identifiers.map((line) => <p key={line}>{line}</p>)
                  ) : (
                    <details className="min-w-0 text-xs text-muted-foreground">
                      <summary className="cursor-pointer hover:text-foreground">
                        {t("settings.review.auditIds")}
                      </summary>
                      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                        {Object.entries(detail.identifiers).map(([label, value]) => (
                          <div key={label} className="contents">
                            <dt>{label}</dt>
                            <dd className="select-all">{value}</dd>
                          </div>
                        ))}
                      </dl>
                    </details>
                  )}
                </div>
              </div>
              {detail.summary}
              {detail.reason && (
                <div className="space-y-1.5">
                  <h3 className="font-medium">{t("settings.review.reason")}</h3>
                  <p className="whitespace-pre-wrap leading-6">{detail.reason}</p>
                </div>
              )}
              {completed && (
                <div className="space-y-2 border-t border-border pt-4">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    {renderStatus(detail)}
                    {detail.decidedAt &&
                      renderRequestTime(
                        detail.decidedAt,
                        detail.decidedAtLabel ?? t("settings.review.decidedAt"),
                      )}
                  </div>
                  {detail.decisionNote && (
                    <div className="space-y-1.5">
                      <h3 className="font-medium">{t("settings.review.decisionNote")}</h3>
                      <p className="whitespace-pre-wrap leading-6">{detail.decisionNote}</p>
                    </div>
                  )}
                </div>
              )}
              {readOnly && !completed && (
                <p
                  role="status"
                  className="border-t border-border pt-4 text-sm text-muted-foreground"
                >
                  {t("settings.review.desktop")}
                </p>
              )}
              {allowExpiry &&
                active &&
                !viewOnly &&
                !active.approvalBlocked &&
                !active.reviewBlocked &&
                !failed && (
                  <fieldset className="min-w-0 space-y-2" disabled={review.isPending}>
                    <legend className="font-medium">{t("settings.review.accessPeriod")}</legend>
                    <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
                      <label className="flex min-h-9 items-center gap-2">
                        <input
                          type="radio"
                          name={expiryId}
                          checked={expiry === null}
                          onChange={() => setExpiry(null)}
                        />
                        {t("settings.review.permanent")}
                      </label>
                      <label className="flex min-h-9 items-center gap-2">
                        <input
                          type="radio"
                          name={expiryId}
                          checked={expiry !== null}
                          onChange={() => setExpiry("")}
                        />
                        {t("settings.review.setExpiry")}
                      </label>
                    </div>
                    {expiry !== null && (
                      <div className="kq-form-field">
                        <label htmlFor={expiryId} className="font-medium">
                          {t("settings.review.expiresAt", {
                            zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                          })}
                        </label>
                        <Input
                          id={expiryId}
                          type="datetime-local"
                          required
                          aria-invalid={invalidExpiry && !!expiry}
                          aria-describedby={`${expiryId}-summary`}
                          value={expiry}
                          onChange={(event) => setExpiry(event.currentTarget.value)}
                        />
                      </div>
                    )}
                    <p
                      id={`${expiryId}-summary`}
                      role="status"
                      className={
                        invalidExpiry && expiry ? "text-status-failed" : "text-muted-foreground"
                      }
                    >
                      {invalidExpiry
                        ? t("settings.review.invalidExpiry")
                        : t("settings.review.approvalSummary", {
                            requester: active.requester,
                            title: active.title,
                            period: expiryDate
                              ? t("settings.review.until", {
                                  date: expiryDate.toLocaleString(i18n?.language, {
                                    timeZoneName: "short",
                                  }),
                                })
                              : t("settings.review.permanent"),
                          })}
                    </p>
                  </fieldset>
                )}
              {!completed && noteMode !== "hidden" && (!readOnly || note) && (
                <div className="kq-form-field border-t border-border pt-4">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    <label htmlFor={noteId} className="font-medium leading-5">
                      {noteMode === "optional"
                        ? t("settings.review.noteOptional")
                        : t("settings.review.note")}
                    </label>
                    {noteVisibility && (
                      <span id={`${noteId}-visibility`} className="text-xs text-muted-foreground">
                        {noteVisibility}
                      </span>
                    )}
                  </div>
                  <Textarea
                    id={noteId}
                    aria-describedby={noteVisibility ? `${noteId}-visibility` : undefined}
                    readOnly={readOnly}
                    required={!readOnly && noteMode === "required"}
                    maxLength={2000}
                    value={note}
                    disabled={review.isPending}
                    onChange={(event) => setNote(event.target.value)}
                  />
                </div>
              )}
              {applicantFeedbackLabel && !viewOnly && (
                <label className="grid gap-2">
                  <span className="font-medium">{applicantFeedbackLabel}</span>
                  <Textarea
                    maxLength={2000}
                    value={applicantFeedback}
                    disabled={review.isPending}
                    onChange={(event) => setApplicantFeedback(event.target.value)}
                  />
                </label>
              )}
              {(failed ||
                !active ||
                review.isError ||
                active.reviewBlocked ||
                active.approvalBlocked) && (
                <p role="alert" className="text-status-failed">
                  {failed || !active
                    ? t("settings.review.unavailable")
                    : review.isError
                      ? toUserFacingError(review.error, t("settings.review.failed"))
                      : active.reviewBlocked || active.approvalBlocked}
                </p>
              )}
            </DialogBody>
            <DialogFooter className="justify-between">
              <Button
                variant={viewOnly ? "outline" : "ghost"}
                className={viewOnly ? "ml-auto" : undefined}
                disabled={review.isPending}
                onClick={closeReview}
              >
                {t(viewOnly ? "common.close" : "common.cancel")}
              </Button>
              {!readOnly && active?.status === "approved" && active.revocation && (
                <Button
                  variant="destructive"
                  disabled={failed || review.isPending}
                  onClick={() => {
                    if (active.revocation && window.confirm(active.revocation.confirmation))
                      review.mutate("revoked");
                  }}
                >
                  {active.revocation.label}
                </Button>
              )}
              {!viewOnly && (
                <div className="ml-auto flex flex-wrap justify-end gap-2 [&>button]:min-w-20">
                  <Button
                    variant="outline"
                    disabled={disabled || (!!applicantFeedbackLabel && !applicantFeedback.trim())}
                    onClick={() => review.mutate("rejected")}
                  >
                    {t("settings.review.reject")}
                  </Button>
                  <Button
                    disabled={disabled || !!active?.approvalBlocked || invalidExpiry}
                    onClick={() => review.mutate("approved")}
                  >
                    {t("settings.review.approve")}
                  </Button>
                </div>
              )}
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}
