import {
  quotaRequestImpact,
  StorageQuotaRequestCreateSchema,
  type StorageQuotaSummary,
} from "@kuintessence/shared/browser";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Loader2, RefreshCw, Send } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { ApiError, api } from "../../lib/api-client";
import { toUserFacingError } from "../../lib/user-facing-error";
import { cn } from "../../lib/utils";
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
import { fmtBytes, formatQuota } from "./path-picker-utils";
import { type QuotaRequestRow, StorageQuotaHistory } from "./StorageQuotaHistory";
import {
  draftFromRequest,
  EMPTY_QUOTA_DRAFT,
  loadQuotaDraft,
  type QuotaDraft,
  quotaDraftKey,
  saveQuotaDraft,
} from "./storage-quota-draft";

interface StorageQuotaRequestDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  summary: StorageQuotaSummary | null;
  summaryLoading?: boolean;
  summaryError?: string | null;
  onRetrySummary?: () => void;
  targetRequestId?: string;
  onCloseFocus?: () => void;
}

export function StorageQuotaRequestDialog({
  open,
  onOpenChange,
  summary,
  summaryLoading = false,
  summaryError = null,
  onRetrySummary,
  targetRequestId,
  onCloseFocus,
}: StorageQuotaRequestDialogProps) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const [draftKey] = useState(quotaDraftKey);
  const [draft, setDraft] = useState(() => loadQuotaDraft(draftKey));
  const [draftSaved, setDraftSaved] = useState(true);
  const { quotaGb, expiresAt, reason } = draft;
  const [view, setView] = useState<"form" | "history" | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const expiryInputRef = useRef<HTMLInputElement>(null);
  function updateDraft(next: QuotaDraft) {
    setDraft(next);
    setDraftSaved(saveQuotaDraft(draftKey, next));
  }
  function updateExpiry(input: HTMLInputElement) {
    // Incomplete datetime-local fields expose the same empty value as a permanent request.
    updateDraft({ ...draft, expiresAt: input.value, incompleteExpiry: input.validity.badInput });
    if (fieldError?.field === "expires-at") setFieldError(null);
  }
  function rememberIncompleteExpiry(input: HTMLInputElement) {
    // Chromium can skip input/change events when a blank field becomes partially filled.
    if (input.validity.badInput && !draft.incompleteExpiry) updateExpiry(input);
  }
  function editRequest(request?: QuotaRequestRow) {
    if (request) updateDraft(draftFromRequest(request));
    setView("form");
    setFieldError(null);
    setSubmitError(null);
    requestAnimationFrame(() => {
      const field = request ? "#storage-quota-reason" : "#storage-quota-gb";
      formRef.current?.querySelector<HTMLElement>(field)?.focus();
    });
  }
  const [confirmWithdrawal, setConfirmWithdrawal] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [fieldError, setFieldError] = useState<{ field: string; key: string } | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const close = () => {
    if (submittingRef.current) return;
    if (dirty && !draftSaved) {
      if (!window.confirm(t("files.quota.discardUnsaved"))) return;
      updateDraft(EMPTY_QUOTA_DRAFT);
    }
    setFieldError(null);
    setSubmitError(null);
    setConfirmWithdrawal(null);
    setView(null);
    onOpenChange(false);
  };
  const requestsQ = useQuery({
    queryKey: ["storage-quota-requests"],
    queryFn: async () => {
      try {
        return await api.get<{ requests: QuotaRequestRow[] }>("/storage/quota-requests");
      } finally {
        // Read usage after the decision so a newly approved request cannot
        // appear next to a cached quota from before the approval.
        await queryClient.invalidateQueries({ queryKey: ["storage-summary"] });
      }
    },
    enabled: open,
    refetchInterval: 30_000,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  const dirty = Boolean(quotaGb || expiresAt || draft.incompleteExpiry || reason);
  const cloudRequests = (requestsQ.data?.requests ?? []).filter(
    (request) => request.scope === "cloud" && request.scopeId === "global",
  );
  const pending = cloudRequests.find((request) => request.status === "pending");
  async function withdraw(id: string) {
    if (submittingRef.current || id !== pending?.id || id !== confirmWithdrawal) return;
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await api.post(`/storage/quota-requests/${id}/withdraw`, {});
      toast.success(t("files.quota.withdrawn"));
      setView("history");
    } catch (error) {
      setSubmitError(
        error instanceof ApiError && error.status === 409
          ? t("files.quota.withdrawConflict")
          : toUserFacingError(error, t("files.quota.withdrawFailed")),
      );
    } finally {
      setConfirmWithdrawal(null);
      await requestsQ.refetch();
      submittingRef.current = false;
      setSubmitting(false);
    }
  }
  const source = cloudRequests.find((request) => request.id === draft.sourceRequestId);
  const hasHistory = cloudRequests.length > 0 || targetRequestId !== undefined;
  const showForm =
    !pending &&
    !requestsQ.isError &&
    !requestsQ.isLoading &&
    summary?.policy.requestMode !== "disabled" &&
    (!hasHistory || view === "form" || (view === null && dirty && targetRequestId === undefined));
  useEffect(() => {
    if (open && showForm && view === null) {
      formRef.current?.querySelector<HTMLElement>("#storage-quota-gb")?.focus();
    }
  }, [open, showForm, view]);
  const requestedGb = Number(quotaGb);
  const requestedBytes = requestedGb * 1024 ** 3;
  const expiry = expiresAt ? new Date(expiresAt) : null;
  const impact =
    summary &&
    !draft.incompleteExpiry &&
    Number.isInteger(requestedGb) &&
    requestedGb > 0 &&
    (!expiry || expiry.getTime() > Date.now())
      ? quotaRequestImpact(
          summary.policy.defaultQuotaBytes,
          summary.activePeriods ?? (summary.activeGrant ? [summary.activeGrant] : []),
          requestedBytes,
          expiry?.toISOString() ?? null,
        )
      : null;
  const summaryUnavailable =
    summaryLoading ||
    Boolean(summaryError) ||
    !summary ||
    summary.policy.requestMode === "disabled";
  function describeImpact() {
    if (!summary || summaryUnavailable) return null;
    if (!quotaGb && Number.isFinite(summary.availableBytes)) {
      return t("files.quota.available", { value: formatQuota(summary.availableBytes) });
    }
    if (!impact) return null;
    const limit = summary.policy.maxQuotaBytes;
    if (limit != null && requestedBytes > limit) return null;
    if (impact.redundant) {
      const total = Math.ceil((impact.currentBytes + requestedBytes) / 1024 ** 3);
      if (limit != null && total * 1024 ** 3 > limit) return t("files.quota.noIncrease");
      return t("files.quota.covered", {
        current: formatQuota(impact.currentBytes),
        extra: requestedGb,
        total,
      });
    }
    const value = formatQuota(requestedBytes);
    return impact.effectiveAfter
      ? t("files.quota.deferred", {
          date: new Date(impact.effectiveAfter).toLocaleString(i18n.language),
          value,
        })
      : t("files.quota.afterApproval", { value });
  }
  const impactText = describeImpact();
  const submit = async (form: HTMLFormElement) => {
    if (submittingRef.current || summaryUnavailable || !summary || !showForm) return;
    const invalid = (field: string, key: string) => {
      setFieldError({ field, key });
      form.querySelector<HTMLElement>(`#storage-quota-${field}`)?.focus();
    };
    setSubmitError(null);
    if (!Number.isInteger(requestedGb) || requestedGb < 1) {
      invalid("gb", "files.quota.invalidQuota");
      return;
    }
    if (draft.incompleteExpiry || expiryInputRef.current?.validity.badInput) {
      updateDraft({ ...draft, expiresAt: "", incompleteExpiry: true });
      expiryInputRef.current?.focus();
      return;
    }
    if (expiry && (!Number.isFinite(expiry.getTime()) || expiry.getTime() <= Date.now())) {
      invalid("expires-at", "files.quota.expiryMustBeFuture");
      return;
    }
    if (impact?.redundant) {
      form.querySelector<HTMLElement>("#storage-quota-gb")?.focus();
      return;
    }
    const input = StorageQuotaRequestCreateSchema.safeParse({
      scope: "cloud",
      scopeId: "global",
      requestedQuotaBytes: requestedGb * 1024 ** 3,
      requestedExpiresAt: expiry?.toISOString() ?? null,
      reason: reason.trim(),
    });
    if (!input.success) {
      if (input.error.issues[0]?.path[0] === "reason") {
        invalid("reason", "files.quota.reasonRequired");
      } else {
        invalid("gb", "files.quota.invalidQuota");
      }
      return;
    }
    if (
      summary.policy.maxQuotaBytes != null &&
      input.data.requestedQuotaBytes > summary.policy.maxQuotaBytes
    ) {
      invalid("gb", "files.quota.exceedsLimit");
      return;
    }
    setFieldError(null);
    submittingRef.current = true;
    setSubmitting(true);
    try {
      await api.post("/storage/quota-requests", input.data);
      toast.success(t("files.quota.requestCreated"));
      updateDraft(EMPTY_QUOTA_DRAFT);
      await queryClient.invalidateQueries({ queryKey: ["storage-quota-requests"] });
      setView("history");
      if (targetRequestId !== undefined) onOpenChange(true);
    } catch (error) {
      void requestsQ.refetch();
      setSubmitError(
        error instanceof ApiError && error.status === 409
          ? t("files.quota.pendingExists")
          : toUserFacingError(error, t("files.quota.requestFailed")),
      );
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const errorFor = (field: string) => fieldError?.field === field;
  const errorMessage = (field: string) =>
    errorFor(field) && fieldError ? (
      <p role="alert" id={`storage-quota-${field}-error`} className="text-xs text-status-failed">
        {t(fieldError.key)}
      </p>
    ) : null;
  return (
    <Dialog open={open} onOpenChange={(nextOpen) => !nextOpen && close()}>
      <DialogContent
        outsideDismissPolicy="when-pristine"
        dirty={dirty}
        dismissible={!submitting}
        onOpenAutoFocus={(event) => {
          if (!(event.currentTarget instanceof HTMLElement)) return;
          const target = event.currentTarget.querySelector<HTMLElement>(
            'summary[aria-current="true"], #storage-quota-gb',
          );
          if (target) {
            event.preventDefault();
            target.focus();
          }
        }}
        onCloseAutoFocus={(event) => {
          if (!onCloseFocus) return;
          event.preventDefault();
          onCloseFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("files.quota.title")}</DialogTitle>
          <DialogDescription>{t("files.quota.description")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-5">
          {summaryLoading ? (
            <StatusMessage icon={<Loader2 className="animate-spin motion-reduce:animate-none" />}>
              {t("files.quota.summaryLoading")}
            </StatusMessage>
          ) : summaryError || !summary ? (
            <StatusMessage icon={<AlertCircle />} error>
              <span className="flex-1">{t("files.quota.summaryLoadFailed")}</span>
              {onRetrySummary ? (
                <Button type="button" variant="outline" size="sm" onClick={onRetrySummary}>
                  <RefreshCw />
                  {t("common.retry")}
                </Button>
              ) : null}
            </StatusMessage>
          ) : (
            <dl className="kq-summary-grid grid-cols-[1fr_1fr_auto] border-b border-border pb-4 sm:grid-cols-3">
              <Metric label={t("files.quota.current")} value={formatQuota(summary.quotaBytes)} />
              <Metric label={t("files.quota.used")} value={fmtBytes(summary.usedBytes)} />
              <Metric
                label={t("files.quota.approval")}
                value={t(`files.quota.mode.${summary.policy.requestMode}`)}
              />
              {summary.reservedBytes !== undefined && summary.reservedBytes > 0 && (
                <div className="col-span-full text-xs tabular-nums">
                  <dt className="sr-only">{t("files.netdriveUsageTitle")}</dt>
                  <dd>
                    {t("files.quota.transferSpace", {
                      reserved: fmtBytes(summary.reservedBytes),
                      available: fmtBytes(summary.availableBytes),
                    })}
                  </dd>
                </div>
              )}
            </dl>
          )}
          {pending && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span>
                {t("files.quota.pendingAmount", {
                  value: formatQuota(pending.requestedQuotaBytes),
                })}
              </span>
              {confirmWithdrawal === pending.id ? (
                <div className="flex w-full flex-wrap items-center gap-2">
                  <span role="status">{t("files.quota.withdrawHint")}</span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={submitting}
                    onClick={() => setConfirmWithdrawal(null)}
                  >
                    {t("files.quota.keepPending")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={submitting || requestsQ.isFetching}
                    onClick={() => void withdraw(pending.id)}
                  >
                    {t("files.quota.confirmWithdraw")}
                  </Button>
                </div>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={submitting || requestsQ.isFetching || requestsQ.isError}
                  onClick={() => setConfirmWithdrawal(pending.id)}
                >
                  {t("files.quota.withdraw")}
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={requestsQ.isFetching || submitting}
                onClick={() => {
                  setSubmitError(null);
                  void requestsQ.refetch();
                }}
              >
                <RefreshCw />
                {t("common.refresh")}
              </Button>
            </div>
          )}
          {requestsQ.isLoading ? (
            <StatusMessage icon={<Loader2 className="animate-spin motion-reduce:animate-none" />}>
              {t("files.quota.historyLoading")}
            </StatusMessage>
          ) : requestsQ.error ? (
            <StatusMessage icon={<AlertCircle />} error>
              <span className="flex-1">
                {toUserFacingError(requestsQ.error, t("files.quota.historyLoadFailed"))}
              </span>
              <Button type="button" variant="outline" size="sm" onClick={() => requestsQ.refetch()}>
                {t("common.retry")}
              </Button>
            </StatusMessage>
          ) : !showForm && hasHistory ? (
            <StorageQuotaHistory
              key={targetRequestId}
              requests={cloudRequests}
              targetRequestId={targetRequestId}
              onEdit={dirty || pending || summaryUnavailable ? undefined : editRequest}
            />
          ) : null}
          {showForm && (
            <form
              ref={formRef}
              className="space-y-4"
              noValidate
              onSubmit={(event) => event.preventDefault()}
            >
              {dirty && (
                <p role="status" className="text-sm text-muted-foreground">
                  {t(draftSaved ? "files.quota.draftScope" : "files.quota.draftUnavailable")}
                </p>
              )}
              <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
                <h3 className="text-base font-semibold">
                  {t(source ? "files.quota.revise" : "files.quota.action")}
                </h3>
                <div className="flex flex-wrap gap-2">
                  {!hasHistory && !dirty && (
                    <span className="text-sm text-muted-foreground">
                      {t("files.quota.noRequests")}
                    </span>
                  )}
                  {dirty && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={submitting}
                      onClick={() => {
                        if (expiryInputRef.current) expiryInputRef.current.value = "";
                        updateDraft(EMPTY_QUOTA_DRAFT);
                        editRequest();
                      }}
                    >
                      {t("files.quota.clearDraft")}
                    </Button>
                  )}
                  {hasHistory && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={submitting}
                      onClick={() => setView("history")}
                    >
                      {t("files.quota.requestHistory")}
                    </Button>
                  )}
                </div>
              </div>
              {source?.decisionNote?.trim() && (
                <dl className="flex gap-3 rounded-md bg-muted p-3 text-sm">
                  <dt className="shrink-0 font-medium">{t("files.quota.decisionNote")}</dt>
                  <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                    {source.decisionNote}
                  </dd>
                </dl>
              )}
              <fieldset disabled={submitting} className="min-w-0 space-y-4 disabled:opacity-70">
                <div className="kq-field-grid sm:grid-cols-2">
                  <div className="kq-form-field">
                    <label htmlFor="storage-quota-gb">{t("files.quota.requestedGb")}</label>
                    <Input
                      id="storage-quota-gb"
                      data-page-focus
                      presets={false}
                      aria-describedby={
                        [
                          !summaryUnavailable &&
                            summary?.policy.maxQuotaBytes != null &&
                            "storage-quota-limit",
                          errorFor("gb") && "storage-quota-gb-error",
                          impactText && "storage-quota-impact",
                        ]
                          .filter(Boolean)
                          .join(" ") || undefined
                      }
                      type="number"
                      min="1"
                      step="1"
                      max={
                        summary?.policy.maxQuotaBytes != null
                          ? summary.policy.maxQuotaBytes / 1024 ** 3
                          : undefined
                      }
                      value={quotaGb}
                      required
                      aria-invalid={errorFor("gb") || impact?.redundant}
                      onChange={(event) => {
                        updateDraft({ ...draft, quotaGb: event.target.value });
                        if (errorFor("gb")) setFieldError(null);
                      }}
                    />
                    {!summaryUnavailable && summary?.policy.maxQuotaBytes != null ? (
                      <span
                        id="storage-quota-limit"
                        className="block text-xs text-muted-foreground"
                      >
                        {t("files.quota.limit", {
                          value: formatQuota(summary.policy.maxQuotaBytes),
                        })}
                      </span>
                    ) : null}
                    {errorMessage("gb")}
                    {impactText && (
                      <p
                        className={cn(
                          "text-pretty text-xs leading-5",
                          impact?.redundant ? "text-status-failed" : "text-muted-foreground",
                        )}
                        id="storage-quota-impact"
                        role="status"
                      >
                        {impactText}
                      </p>
                    )}
                  </div>
                  <div className="kq-form-field">
                    <label htmlFor="storage-quota-expires-at">{t("files.quota.expiresAt")}</label>
                    <Input
                      id="storage-quota-expires-at"
                      ref={expiryInputRef}
                      type="datetime-local"
                      value={expiresAt}
                      aria-invalid={draft.incompleteExpiry || errorFor("expires-at")}
                      aria-describedby={
                        draft.incompleteExpiry || errorFor("expires-at")
                          ? "storage-quota-expires-at-error"
                          : undefined
                      }
                      onBlur={(event) => rememberIncompleteExpiry(event.currentTarget)}
                      onKeyUp={(event) => rememberIncompleteExpiry(event.currentTarget)}
                      onChange={(event) => updateExpiry(event.currentTarget)}
                    />
                    {draft.incompleteExpiry ? (
                      <div className="flex flex-wrap items-center gap-x-2 text-xs">
                        <p
                          role="alert"
                          id="storage-quota-expires-at-error"
                          className="text-status-failed"
                        >
                          {t("files.quota.completeExpiry")}
                        </p>
                        <Button
                          type="button"
                          variant="link"
                          size="sm"
                          className="px-0"
                          onClick={() => {
                            const input = expiryInputRef.current;
                            if (!input) return;
                            input.value = "";
                            updateDraft({ ...draft, expiresAt: "", incompleteExpiry: false });
                            input.focus();
                          }}
                        >
                          {t("files.quota.makePermanent")}
                        </Button>
                      </div>
                    ) : (
                      errorMessage("expires-at")
                    )}
                  </div>
                </div>
                <div className="kq-form-field">
                  <label htmlFor="storage-quota-reason">{t("files.quota.reason")}</label>
                  <Textarea
                    id="storage-quota-reason"
                    className="min-h-20 w-full"
                    maxLength={2000}
                    value={reason}
                    required
                    aria-invalid={errorFor("reason")}
                    aria-describedby={errorFor("reason") ? "storage-quota-reason-error" : undefined}
                    onChange={(event) => {
                      updateDraft({ ...draft, reason: event.target.value });
                      if (errorFor("reason")) setFieldError(null);
                    }}
                    placeholder={t("files.quota.reasonPlaceholder")}
                  />
                  {errorMessage("reason")}
                </div>
              </fieldset>
            </form>
          )}
          {requestsQ.isSuccess && !hasHistory && !showForm && (
            <p className="text-sm text-muted-foreground">{t("files.quota.noRequests")}</p>
          )}
        </DialogBody>
        <DialogFooter>
          {submitError ? (
            <p
              role="alert"
              className="basis-full text-sm text-status-failed [overflow-wrap:anywhere]"
            >
              {submitError}
            </p>
          ) : null}
          <Button type="button" variant="outline" onClick={close} disabled={submitting}>
            {t(
              dirty && showForm
                ? draftSaved
                  ? "files.quota.closeDraft"
                  : "common.cancel"
                : "common.close",
            )}
          </Button>
          {/* Only explicit activation may send the request, including when resuming a valid draft. */}
          {showForm ? (
            <Button
              key="submit-request"
              type="button"
              onClick={() => {
                if (formRef.current) void submit(formRef.current);
              }}
              disabled={submitting || summaryUnavailable || Boolean(impact?.redundant)}
            >
              {submitting ? (
                <Loader2 className="animate-spin motion-reduce:animate-none" />
              ) : (
                <Send />
              )}
              {t(submitting ? "files.quota.submitting" : "files.quota.submit")}
            </Button>
          ) : !pending && !summaryUnavailable && requestsQ.isSuccess ? (
            <Button key="edit-request" type="button" onClick={() => editRequest()}>
              {t(dirty ? "files.quota.continueDraft" : "files.quota.action")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function StatusMessage({
  children,
  icon,
  error = false,
}: {
  children: ReactNode;
  icon: ReactNode;
  error?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex min-h-12 items-center gap-2 px-3 py-2 text-xs",
        error ? " text-status-failed" : "border-border text-muted-foreground",
      )}
      role={error ? "alert" : "status"}
    >
      <span className="[&_svg]:h-4 [&_svg]:w-4">{icon}</span>
      {children}
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
