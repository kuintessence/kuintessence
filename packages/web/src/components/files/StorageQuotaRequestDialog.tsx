import {
  quotaRequestImpact,
  StorageQuotaRequestCreateSchema,
  type StorageQuotaSummary,
  type StorageScope,
} from "@kuintessence/shared/browser";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, ChevronRight, Loader2, RefreshCw, Send } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { ApiError, api } from "../../lib/api-client";
import { toUserFacingError } from "../../lib/user-facing-error";
import { cn } from "../../lib/utils";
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
import { fmtBytes, formatQuota } from "./path-picker-utils";

interface StorageQuotaRequestDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  summary: StorageQuotaSummary | null;
  summaryLoading?: boolean;
  summaryError?: string | null;
  onRetrySummary?: () => void;
}

interface QuotaRequestRow {
  id: string;
  scope: StorageScope;
  scopeId: string;
  requestedQuotaBytes: number;
  requestedExpiresAt: string | null;
  status: string;
  decisionNote?: string | null;
  reason: string;
  createdAt: string;
}

export function StorageQuotaRequestDialog({
  open,
  onOpenChange,
  summary,
  summaryLoading = false,
  summaryError = null,
  onRetrySummary,
}: StorageQuotaRequestDialogProps) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const [quotaGb, setQuotaGb] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [fieldError, setFieldError] = useState<{ field: string; key: string } | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const close = () => {
    if (submittingRef.current) return;
    setFieldError(null);
    setSubmitError(null);
    onOpenChange(false);
  };
  const requestsQ = useQuery({
    queryKey: ["storage-quota-requests"],
    queryFn: () => api.get<{ requests: QuotaRequestRow[] }>("/storage/quota-requests"),
    enabled: open,
  });
  const dirty = Boolean(quotaGb || expiresAt || reason);
  const cloudRequests = (requestsQ.data?.requests ?? []).filter(
    (request) => request.scope === "cloud" && request.scopeId === "global",
  );
  const pending = cloudRequests.find((request) => request.status === "pending");
  const requestedGb = Number(quotaGb);
  const requestedBytes = requestedGb * 1024 ** 3;
  const expiry = expiresAt ? new Date(expiresAt) : null;
  const impact =
    summary &&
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
    if (!impact || !summary || summaryUnavailable) return null;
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
    if (submittingRef.current || summaryUnavailable || !summary || pending) return;
    const invalid = (field: string, key: string) => {
      setFieldError({ field, key });
      form.querySelector<HTMLElement>(`#storage-quota-${field}`)?.focus();
    };
    setSubmitError(null);
    if (!Number.isInteger(requestedGb) || requestedGb < 1) {
      invalid("gb", "files.quota.invalidQuota");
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
      setQuotaGb("");
      setExpiresAt("");
      setReason("");
      queryClient.invalidateQueries({ queryKey: ["storage-quota-requests"] });
      queryClient.invalidateQueries({ queryKey: ["storage-summary"] });
    } catch (error) {
      void requestsQ.refetch();
      void queryClient.invalidateQueries({ queryKey: ["storage-summary"] });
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
      <DialogContent outsideDismissPolicy="when-pristine" dirty={dirty} dismissible={!submitting}>
        <DialogHeader>
          <DialogTitle>{t("files.quota.title")}</DialogTitle>
          <DialogDescription className="sr-only">{t("files.quota.description")}</DialogDescription>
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
            </dl>
          )}
          {pending && (
            <div role="status" className="flex items-center justify-between gap-2 text-sm">
              <span>
                {t("files.quota.pendingAmount", {
                  value: formatQuota(pending.requestedQuotaBytes),
                })}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={requestsQ.isFetching}
                onClick={() => {
                  setSubmitError(null);
                  void requestsQ.refetch();
                  void queryClient.invalidateQueries({ queryKey: ["storage-summary"] });
                }}
              >
                <RefreshCw />
                {t("common.refresh")}
              </Button>
            </div>
          )}
          <form
            hidden={Boolean(pending)}
            id="storage-quota-form"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void submit(event.currentTarget);
            }}
          >
            <fieldset
              disabled={submitting || summary?.policy.requestMode === "disabled"}
              className="min-w-0 space-y-4 disabled:opacity-70"
            >
              <div className="kq-field-grid sm:grid-cols-2">
                <div className="kq-form-field">
                  <label htmlFor="storage-quota-gb">{t("files.quota.requestedGb")}</label>
                  <Input
                    id="storage-quota-gb"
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
                      setQuotaGb(event.target.value);
                      if (errorFor("gb")) setFieldError(null);
                    }}
                  />
                  {!summaryUnavailable && summary?.policy.maxQuotaBytes != null ? (
                    <span id="storage-quota-limit" className="block text-xs text-muted-foreground">
                      {t("files.quota.limit", { value: formatQuota(summary.policy.maxQuotaBytes) })}
                    </span>
                  ) : null}
                  {errorMessage("gb")}
                  {impact && impactText && (
                    <p
                      className={cn(
                        "text-pretty text-xs leading-5",
                        impact.redundant ? "text-status-failed" : "text-muted-foreground",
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
                    type="datetime-local"
                    value={expiresAt}
                    aria-invalid={errorFor("expires-at")}
                    aria-describedby={
                      errorFor("expires-at") ? "storage-quota-expires-at-error" : undefined
                    }
                    onChange={(event) => {
                      setExpiresAt(event.target.value);
                      if (errorFor("expires-at")) setFieldError(null);
                    }}
                  />
                  {errorMessage("expires-at")}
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
                    setReason(event.target.value);
                    if (errorFor("reason")) setFieldError(null);
                  }}
                  placeholder={t("files.quota.reasonPlaceholder")}
                />
                {errorMessage("reason")}
              </div>
            </fieldset>
          </form>
          <section className="border-t border-border pt-4">
            <h3 className="text-base font-semibold">{t("files.quota.history")}</h3>
            {requestsQ.isLoading ? (
              <StatusMessage icon={<Loader2 className="animate-spin motion-reduce:animate-none" />}>
                {t("files.quota.historyLoading")}
              </StatusMessage>
            ) : requestsQ.error ? (
              <StatusMessage icon={<AlertCircle />} error>
                <span className="flex-1">
                  {toUserFacingError(requestsQ.error, t("files.quota.historyLoadFailed"))}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => requestsQ.refetch()}
                >
                  <RefreshCw />
                  {t("common.retry")}
                </Button>
              </StatusMessage>
            ) : cloudRequests.length === 0 ? (
              <div className="mt-1 text-sm text-muted-foreground">
                {t("files.quota.noRequests")}
              </div>
            ) : (
              <div className="mt-1 divide-y divide-border">
                {cloudRequests.slice(0, 5).map((request) => (
                  <details key={request.id} className="group">
                    <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-sm py-2 text-sm hover:bg-muted/60 [&::-webkit-details-marker]:hidden">
                      <ChevronRight
                        aria-hidden
                        className="size-4 shrink-0 text-muted-foreground group-open:rotate-90"
                      />
                      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="font-semibold tabular-nums">
                          {formatQuota(request.requestedQuotaBytes)}
                        </span>
                        <Badge
                          variant={
                            request.status === "approved"
                              ? "succeeded"
                              : request.status === "rejected"
                                ? "failed"
                                : request.status === "pending"
                                  ? "pending"
                                  : "outline"
                          }
                        >
                          {t(`files.quota.status.${request.status}`)}
                        </Badge>
                        <time
                          dateTime={request.createdAt}
                          className="ml-auto text-xs text-muted-foreground tabular-nums"
                        >
                          {new Date(request.createdAt).toLocaleString(
                            i18n?.resolvedLanguage ?? i18n?.language,
                          )}
                        </time>
                      </span>
                    </summary>
                    <dl className="grid grid-cols-[fit-content(36%)_minmax(0,1fr)] gap-x-4 gap-y-2 pb-3 pl-6 pt-1 text-sm leading-5 [overflow-wrap:anywhere]">
                      <dt className="text-muted-foreground">{t("files.quota.period")}</dt>
                      <dd className="tabular-nums">
                        {request.requestedExpiresAt
                          ? t("settings.review.until", {
                              date: new Date(request.requestedExpiresAt).toLocaleString(
                                i18n?.language,
                              ),
                            })
                          : t("settings.review.permanent")}
                      </dd>
                      <dt className="text-muted-foreground">{t("files.quota.reason")}</dt>
                      <dd className="whitespace-pre-wrap">{request.reason}</dd>
                      {request.decisionNote?.trim() && (
                        <>
                          <dt className="text-muted-foreground">{t("files.quota.decisionNote")}</dt>
                          <dd className="whitespace-pre-wrap font-medium">
                            {request.decisionNote}
                          </dd>
                        </>
                      )}
                    </dl>
                  </details>
                ))}
              </div>
            )}
          </section>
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
          <Button variant="outline" onClick={close} disabled={submitting}>
            {t(pending ? "common.close" : "common.cancel")}
          </Button>
          <Button
            type="submit"
            form="storage-quota-form"
            hidden={Boolean(pending)}
            disabled={submitting || summaryUnavailable || Boolean(pending || impact?.redundant)}
          >
            {submitting ? (
              <Loader2 className="animate-spin motion-reduce:animate-none" />
            ) : (
              <Send />
            )}
            {t(submitting ? "files.quota.submitting" : "files.quota.submit")}
          </Button>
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
