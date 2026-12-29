import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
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
import { PaginationControls } from "../ui/pagination-controls";
import { RefreshButton } from "../ui/refresh-button";
import { SearchInput } from "../ui/search-input";

interface ReviewRequest {
  id: string;
  title: string;
  requester: string;
  target: string;
  summary?: ReactNode;
  identifierLabel?: string;
  identifiers: string[];
  reason: string | null;
  createdAt: string;
  approvalBlocked?: string;
  reviewBlocked?: string;
}

interface RequestReviewQueueProps {
  title: string;
  requests: ReviewRequest[];
  searchPlaceholder?: string;
  showIdentifiersInList?: boolean;
  loading: boolean;
  failed: boolean;
  readOnly?: boolean;
  allowExpiry?: boolean;
  noteVisibility?: string;
  noteMode?: "required" | "optional" | "hidden";
  refresh: () => void;
  decide: (
    id: string,
    decision: "approved" | "rejected",
    note: string,
    expiresAt?: string,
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
  searchPlaceholder,
  showIdentifiersInList = false,
  loading,
  failed,
  readOnly,
  allowExpiry = false,
  noteMode = "required",
  noteVisibility,
  refresh,
  decide,
}: RequestReviewQueueProps) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const isCurrentView = useWorkspaceGuard();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<ReviewRequest | null>(null);
  const [note, setNote] = useState("");
  const noteId = useId();
  const expiryId = useId();
  const [expiry, setExpiry] = useState<string | null>(null);
  const expiryDate = expiry ? futureExpiry(expiry) : null;
  const invalidExpiry = allowExpiry && expiry !== null && !expiryDate;
  const heading = useRef<HTMLHeadingElement>(null);
  const filter = search.trim().toLowerCase();
  const filtering = filter.length > 0 && requests.length > 0;
  const matches = requests.filter((item) =>
    [item.id, item.title, item.requester, item.target, item.reason, ...item.identifiers]
      .join(" ")
      .toLowerCase()
      .includes(filter),
  );
  const pageCount = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const start = (currentPage - 1) * PAGE_SIZE;
  const active = requests.find(
    (request) => request.id === selected?.id && request.createdAt === selected.createdAt,
  );
  const detail = active ?? selected;
  const review = useMutation({
    mutationFn: async (decision: "approved" | "rejected") => {
      if (!active || failed || readOnly || active.reviewBlocked) {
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
      await decide(active.id, decision, note.trim(), expiresAt);
      return active.title;
    },
    onSuccess: (requestTitle, decision) => {
      if (!isCurrentView()) return;
      toast.success(t(`settings.review.${decision}`, { title: requestTitle }));
      setSelected(null);
    },
    onSettled: () => {
      if (!isCurrentView()) return;
      refresh();
      void queryClient.invalidateQueries({ queryKey: ["platform-operations-attention"] });
    },
  });
  const disabled =
    !active ||
    !!active.reviewBlocked ||
    readOnly ||
    failed ||
    review.isPending ||
    (noteMode === "required" && !note.trim());
  const searchLabel = searchPlaceholder ?? t("settings.review.search");
  const reviewLabel = t(readOnly ? "settings.review.view" : "settings.review.open");

  function renderRequestTime(createdAt: string) {
    return (
      <time dateTime={createdAt} className="block text-xs text-muted-foreground tabular-nums">
        {t("settings.review.createdAt")}{" "}
        {new Date(createdAt).toLocaleString(i18n?.language, {
          dateStyle: "medium",
          timeStyle: "medium",
        })}
      </time>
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
          <Badge variant="outline" className="tabular-nums">
            {filtering ? `${matches.length} / ${requests.length}` : requests.length}
          </Badge>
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
      {readOnly && <p className="text-sm text-muted-foreground">{t("settings.review.desktop")}</p>}
      {failed ? (
        <p role="alert" className="text-sm text-status-failed">
          {t("settings.review.loadFailed")}
        </p>
      ) : loading || !matches.length ? (
        <p role="status" className="text-sm text-muted-foreground">
          {loading
            ? t("common.loading")
            : filtering
              ? t("settings.review.noMatches")
              : t("settings.review.empty")}
        </p>
      ) : (
        <ul className="divide-y divide-border border-y border-border">
          {matches.slice(start, start + PAGE_SIZE).map((request) => (
            <li key={request.id} className="flex flex-wrap items-center gap-3 py-4 text-sm">
              <div className="grid min-w-0 flex-1 gap-1 [overflow-wrap:anywhere] @3xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.25fr)] @3xl:items-center @3xl:gap-5">
                <div className="space-y-1">
                  <h3 className="font-semibold">{request.title}</h3>
                  <div>{request.target}</div>
                </div>
                <div className="space-y-1">
                  <p>{request.requester}</p>
                  {renderRequestTime(request.createdAt)}
                </div>
                <div className="space-y-1">
                  {showIdentifiersInList &&
                    request.identifiers.map((line) => (
                      <p key={line} className="line-clamp-2">
                        {line}
                      </p>
                    ))}
                  {request.reason && <p className="line-clamp-2">{request.reason}</p>}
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
                aria-label={`${reviewLabel} · ${request.title} · ${request.target} · ${request.requester}`}
                disabled={!!request.reviewBlocked || review.isPending}
                onClick={() => {
                  review.reset();
                  setNote("");
                  setExpiry(null);
                  setSelected(request);
                }}
              >
                {reviewLabel}
              </Button>
            </li>
          ))}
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
            if (!open && !review.isPending) setSelected(null);
          }}
        >
          <DialogContent
            dismissible={!review.isPending}
            dirty={!!note || expiry !== null}
            outsideDismissPolicy="when-pristine"
            onCloseAutoFocus={(event) => {
              if (review.isSuccess || !active) {
                event.preventDefault();
                heading.current?.focus();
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
                  {detail.identifierLabel ? (
                    <details className="min-w-0 text-xs text-muted-foreground">
                      <summary className="cursor-pointer hover:text-foreground">
                        {detail.identifierLabel}
                      </summary>
                      {detail.identifiers.map((line) => (
                        <p key={line} className="mt-1 select-all">
                          {line}
                        </p>
                      ))}
                    </details>
                  ) : (
                    detail.identifiers.map((line) => <p key={line}>{line}</p>)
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
              {readOnly && (
                <p
                  role="status"
                  className="border-t border-border pt-4 text-sm text-muted-foreground"
                >
                  {t("settings.review.desktop")}
                </p>
              )}
              {allowExpiry &&
                active &&
                !readOnly &&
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
              {noteMode !== "hidden" && (!readOnly || note) && (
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
                    maxLength={noteMode === "optional" ? 2000 : undefined}
                    value={note}
                    disabled={review.isPending}
                    onChange={(event) => setNote(event.target.value)}
                  />
                </div>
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
                variant={readOnly ? "outline" : "ghost"}
                className={readOnly ? "ml-auto" : undefined}
                disabled={review.isPending}
                onClick={() => setSelected(null)}
              >
                {t(readOnly ? "common.close" : "common.cancel")}
              </Button>
              {!readOnly && (
                <div className="ml-auto flex flex-wrap justify-end gap-2 [&>button]:min-w-20">
                  <Button
                    variant="outline"
                    disabled={disabled}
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
