import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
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
import { Textarea } from "../ui/input";
import { PaginationControls } from "../ui/pagination-controls";
import { RefreshButton } from "../ui/refresh-button";
import { SearchInput } from "../ui/search-input";

interface ReviewRequest {
  id: string;
  title: string;
  requester: string;
  target: string;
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
  noteVisibility?: string;
  noteMode?: "required" | "optional" | "hidden";
  refresh: () => void;
  decide: (id: string, decision: "approved" | "rejected", note: string) => Promise<unknown>;
}

const PAGE_SIZE = 8;

export function RequestReviewQueue({
  title,
  requests,
  searchPlaceholder,
  showIdentifiersInList = false,
  loading,
  failed,
  readOnly,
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
  const review = useMutation({
    mutationFn: async (decision: "approved" | "rejected") => {
      if (!active || failed || readOnly || active.reviewBlocked) {
        throw new Error(t("settings.review.unavailable"));
      }
      if (decision === "approved" && active.approvalBlocked)
        throw new Error(active.approvalBlocked);
      await decide(active.id, decision, note.trim());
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
  const reviewLabel = t("settings.review.open");

  function renderRequestTime(createdAt: string) {
    return (
      <time dateTime={createdAt} className="block text-muted-foreground tabular-nums">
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
                disabled={readOnly || !!request.reviewBlocked || review.isPending}
                onClick={() => {
                  review.reset();
                  setNote("");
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
      {selected && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !review.isPending) setSelected(null);
          }}
        >
          <DialogContent
            dismissible={!review.isPending}
            dirty={!!note}
            outsideDismissPolicy="when-pristine"
            onCloseAutoFocus={(event) => {
              if (review.isSuccess || !active) {
                event.preventDefault();
                heading.current?.focus();
              }
            }}
          >
            <DialogHeader>
              <DialogTitle>{selected.title}</DialogTitle>
              <DialogDescription className="[overflow-wrap:anywhere]">
                {selected.target}
              </DialogDescription>
            </DialogHeader>
            <DialogBody className="space-y-4 text-sm [overflow-wrap:anywhere]">
              <div className="space-y-1">
                <p className="font-medium">{selected.requester}</p>
                {renderRequestTime(selected.createdAt)}
                {selected.identifiers.map((line) => (
                  <p key={line} className="text-sm">
                    {line}
                  </p>
                ))}
              </div>
              {selected.reason && (
                <div>
                  <div className="font-medium">{t("settings.review.reason")}</div>
                  <p className="mt-1 whitespace-pre-wrap">{selected.reason}</p>
                </div>
              )}
              {noteMode !== "hidden" && (
                <label className="grid gap-2">
                  <span className="font-medium">
                    {noteMode === "optional"
                      ? t("settings.review.noteOptional")
                      : t("settings.review.note")}
                  </span>
                  {noteVisibility && (
                    <span className="text-xs text-muted-foreground">{noteVisibility}</span>
                  )}
                  <Textarea
                    required={noteMode === "required"}
                    maxLength={noteMode === "optional" ? 2000 : undefined}
                    value={note}
                    disabled={review.isPending}
                    onChange={(event) => setNote(event.target.value)}
                  />
                </label>
              )}
              {(failed ||
                !active ||
                readOnly ||
                review.isError ||
                active.reviewBlocked ||
                active.approvalBlocked) && (
                <p role="alert" className="text-status-failed">
                  {failed || !active
                    ? t("settings.review.unavailable")
                    : readOnly
                      ? t("settings.review.desktop")
                      : review.isError
                        ? toUserFacingError(review.error, t("settings.review.failed"))
                        : active.reviewBlocked || active.approvalBlocked}
                </p>
              )}
            </DialogBody>
            <DialogFooter className="justify-end">
              <Button
                className="flex-none"
                variant="outline"
                disabled={review.isPending}
                onClick={() => setSelected(null)}
              >
                {t("common.cancel")}
              </Button>
              <div className="flex flex-none gap-2">
                <Button
                  variant="outline"
                  disabled={disabled}
                  onClick={() => review.mutate("rejected")}
                >
                  {t("settings.review.reject")}
                </Button>
                <Button
                  disabled={disabled || !!active?.approvalBlocked}
                  onClick={() => review.mutate("approved")}
                >
                  {t("settings.review.approve")}
                </Button>
              </div>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}
