import {
  type CloudStorageOverview,
  type QuotaPeriod,
  quotaRequestImpact,
  type StorageQuotaRequestStatus,
  StorageQuotaRequestStatusSchema,
} from "@kuintessence/shared/browser";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock3, Database, HardDrive, Loader2, Save } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { api } from "../../lib/api-client";
import { useMobileMutationBlocked } from "../../lib/use-mobile-mutation-blocked";
import { toUserFacingError } from "../../lib/user-facing-error";
import { fmtBytes, formatQuota } from "../files/path-picker-utils";
import { Button } from "../ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { FormField } from "../ui/form-field";
import { Input } from "../ui/input";
import { NativeSelect } from "../ui/native-select";
import { ResourceSelectField } from "../ui/resource-select-field";
import { UnsavedChangesDialog } from "../ui/unsaved-changes-dialog";
import { RequestReviewQueue } from "./RequestReviewQueue";
import { usePolicyDraft } from "./use-policy-draft";

const GiB = 1024 ** 3;

interface StoragePolicyRow {
  defaultQuotaBytes: number;
  maxQuotaBytes: number | null;
  requestMode: "auto" | "manual" | "disabled";
  autoApproveLimitBytes: number | null;
  enabled: boolean;
}

interface PolicyResponse {
  policy: StoragePolicyRow | null;
  effectivePolicy: Omit<StoragePolicyRow, "enabled">;
}

interface QuotaRequestRow {
  id: string;
  userId: string;
  userDisplayName?: string | null;
  userEmail?: string | null;
  currentQuotaBytes?: number;
  impact?: { currentBytes: number; effectiveAfter: string | null; redundant: boolean };
  requestedQuotaBytes: number;
  requestedExpiresAt: string | null;
  grantExpired?: boolean;
  reason: string;
  status: StorageQuotaRequestStatus;
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  decisionNote: string | null;
}

interface PolicyDraft {
  defaultQuotaGb: string;
  maxQuotaGb: string;
  requestMode: StoragePolicyRow["requestMode"];
  autoApproveLimitGb: string;
  enabled: boolean;
}

const EMPTY_DRAFT: PolicyDraft = {
  defaultQuotaGb: "50",
  maxQuotaGb: "",
  requestMode: "manual",
  autoApproveLimitGb: "",
  enabled: true,
};

function policyDraft(response: PolicyResponse): PolicyDraft {
  const source = response.policy ?? { ...response.effectivePolicy, enabled: true };
  return {
    defaultQuotaGb: bytesToGbInput(source.defaultQuotaBytes),
    maxQuotaGb: source.maxQuotaBytes == null ? "" : bytesToGbInput(source.maxQuotaBytes),
    requestMode: source.requestMode,
    autoApproveLimitGb:
      source.autoApproveLimitBytes == null ? "" : bytesToGbInput(source.autoApproveLimitBytes),
    enabled: source.enabled,
  };
}

export function CloudStorageGovernancePanel({ reviewOnly = false }: { reviewOnly?: boolean }) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const mobileReadOnly = useMobileMutationBlocked("/admin/storage/policy");
  const [saving, setSaving] = useState(false);
  const [policyError, setPolicyError] = useState<{
    field: keyof PolicyDraft;
    message: string;
  } | null>(null);
  const [grantUserId, setGrantUserId] = useState("");
  const [userSearch, setUserSearch] = useState("");
  const usersQ = useQuery({
    enabled: !reviewOnly,
    queryKey: ["storage-grant-users", userSearch],
    queryFn: () =>
      api.get<{
        data: {
          users: Array<{ id: string; email: string; displayName: string | null }>;
          moreUsers: boolean;
        };
      }>(`/admin/authz/membership-options?${new URLSearchParams({ user: userSearch })}`),
  });
  const selectedUser =
    !usersQ.error && usersQ.data?.data.users.find((user) => user.id === grantUserId);
  const [grantQuotaGb, setGrantQuotaGb] = useState("");
  const [grantExpiresAt, setGrantExpiresAt] = useState("");
  const expiryRef = useRef<HTMLInputElement>(null);
  const [incompleteExpiry, setIncompleteExpiry] = useState(false);
  function updateExpiry(input: HTMLInputElement) {
    setGrantExpiresAt(input.value);
    setIncompleteExpiry(input.validity.badInput);
  }
  const [granting, setGranting] = useState(false);
  const grantContext = useQuery({
    enabled: !!selectedUser,
    queryKey: ["admin-storage-grant-context", grantUserId],
    queryFn: () =>
      api.get<{
        defaultQuotaBytes: number;
        maxQuotaBytes: number | null;
        activePeriods: QuotaPeriod[];
      }>(`/admin/storage/cloud-grant-context?userId=${encodeURIComponent(grantUserId)}`),
    retry: false,
    gcTime: 0,
  });
  const quotaBytes = gbInputToBytes(grantQuotaGb);
  const expiry = grantExpiresAt ? new Date(grantExpiresAt) : null;
  const invalidExpiry = incompleteExpiry || (expiry && !(expiry.getTime() > Date.now()));
  const grantInfo = selectedUser && !grantContext.error ? grantContext.data : undefined;
  const impact =
    grantInfo && !invalidExpiry
      ? quotaRequestImpact(
          grantInfo.defaultQuotaBytes,
          grantInfo.activePeriods,
          quotaBytes ?? 0,
          expiry?.toISOString() ?? null,
        )
      : null;
  const grantError = incompleteExpiry
    ? t("files.quota.completeExpiry")
    : invalidExpiry
      ? t("files.quota.expiryMustBeFuture")
      : !grantQuotaGb
        ? null
        : !quotaBytes
          ? t("files.quota.invalidQuota")
          : grantInfo?.maxQuotaBytes != null && quotaBytes > grantInfo.maxQuotaBytes
            ? t("files.quota.grantLimit", { value: formatQuota(grantInfo.maxQuotaBytes) })
            : impact?.redundant
              ? t("files.quota.grantCovered")
              : null;
  const canGrant =
    !!selectedUser &&
    !!quotaBytes &&
    !!impact &&
    !grantError &&
    !grantContext.isFetching &&
    !granting;
  const policyQ = useQuery({
    enabled: !reviewOnly,
    queryKey: ["admin-storage-policy", "cloud", "global"],
    queryFn: () => api.get<PolicyResponse>("/admin/storage/policy?scope=cloud&scopeId=global"),
  });
  const overviewQ = useQuery({
    enabled: !reviewOnly,
    queryKey: ["admin-storage-overview"],
    queryFn: () => api.get<CloudStorageOverview>("/admin/storage/overview"),
    refetchInterval: 30_000,
  });
  const requestsQ = useQuery({
    queryKey: ["admin-storage-quota-requests", "cloud", "global"],
    queryFn: () =>
      api.get<{ requests: QuotaRequestRow[] }>(
        "/admin/storage/quota-requests?scope=cloud&scopeId=global",
      ),
    refetchInterval: 30_000,
  });

  const savedPolicy = policyQ.data ? policyDraft(policyQ.data) : EMPTY_DRAFT;
  const { draft, dirty: policyChanged, update, reset } = usePolicyDraft(savedPolicy);
  const grantChanged = !!grantQuotaGb || !!grantExpiresAt || incompleteExpiry;
  const writing = saving || granting;

  const savePolicy = async () => {
    const defaultQuotaBytes = gbInputToBytes(draft.defaultQuotaGb);
    const maxQuotaBytes = draft.maxQuotaGb ? gbInputToBytes(draft.maxQuotaGb) : null;
    const autoApproveLimitBytes = draft.autoApproveLimitGb
      ? gbInputToBytes(draft.autoApproveLimitGb)
      : null;
    function invalid(field: keyof PolicyDraft, message: string) {
      setPolicyError({ field, message });
      document.getElementById(`storage-policy-${field}`)?.focus();
    }
    if (defaultQuotaBytes == null) {
      return invalid("defaultQuotaGb", "填写默认配额，最小为 0 GiB。");
    }
    if (draft.maxQuotaGb && (maxQuotaBytes == null || maxQuotaBytes <= 0)) {
      return invalid("maxQuotaGb", "上限需大于 0 GiB。不限额时留空。");
    }
    if (maxQuotaBytes != null && defaultQuotaBytes > maxQuotaBytes) {
      return invalid("maxQuotaGb", "单用户上限不能低于默认配额。");
    }
    if (draft.autoApproveLimitGb && (autoApproveLimitBytes == null || autoApproveLimitBytes <= 0)) {
      return invalid(
        draft.requestMode === "auto" ? "autoApproveLimitGb" : "requestMode",
        draft.requestMode === "auto"
          ? "自动审批上限需大于 0 GiB。"
          : "请切换到自动审批，修正或清空自动审批上限。",
      );
    }
    if (
      maxQuotaBytes != null &&
      autoApproveLimitBytes != null &&
      autoApproveLimitBytes > maxQuotaBytes
    ) {
      return invalid("maxQuotaGb", "单用户上限不能低于自动审批上限。");
    }
    setPolicyError(null);
    setSaving(true);
    try {
      await api.put("/admin/storage/policy", {
        scope: "cloud",
        scopeId: "global",
        defaultQuotaBytes,
        maxQuotaBytes,
        requestMode: draft.requestMode,
        autoApproveLimitBytes,
        enabled: draft.enabled,
      });
      toast.success("云存储配额策略已保存");
      await Promise.all(
        [
          "admin-storage-policy",
          "admin-storage-grant-context",
          "admin-storage-quota-requests",
          "storage-summary",
        ].map((key) => queryClient.invalidateQueries({ queryKey: [key] })),
      );
      reset();
    } catch (error) {
      toast.error(toUserFacingError(error, "保存云存储策略失败，请稍后重试。"));
    } finally {
      setSaving(false);
    }
  };

  const createGrant = async () => {
    if (expiryRef.current?.validity.badInput || (expiry && expiry.getTime() <= Date.now())) {
      if (expiryRef.current) updateExpiry(expiryRef.current);
      expiryRef.current?.focus();
      return;
    }
    if (!canGrant || !selectedUser || !quotaBytes) return;
    setGranting(true);
    try {
      await api.post("/admin/storage/grants", {
        userId: selectedUser.id,
        scope: "cloud",
        scopeId: "global",
        quotaBytes,
        expiresAt: grantExpiresAt ? new Date(grantExpiresAt).toISOString() : null,
        note: grantExpiresAt ? "平台分配临时配额" : "平台手动分配配额",
      });
      setGrantUserId("");
      setGrantQuotaGb("");
      setGrantExpiresAt("");
      toast.success("存储配额已分配");
      await Promise.all(
        ["admin-storage-overview", "admin-storage-quota-requests", "storage-summary"].map((key) =>
          queryClient.invalidateQueries({ queryKey: [key] }),
        ),
      );
    } catch (error) {
      void grantContext.refetch();
      toast.error(toUserFacingError(error, "分配配额失败，请稍后重试。"));
    } finally {
      setGranting(false);
    }
  };

  const overview = overviewQ.data;

  const quotaReview = (
    <RequestReviewQueue
      title={t("settings.operations.attention.approvals.storage")}
      loading={requestsQ.isPending}
      failed={requestsQ.isError}
      readOnly={mobileReadOnly}
      noteMode="optional"
      noteVisibility={t("files.quota.noteVisible")}
      statusLabels={Object.fromEntries(
        StorageQuotaRequestStatusSchema.options.map((status) => [
          status,
          t(`files.quota.status.${status}`),
        ]),
      )}
      searchPlaceholder={t("settings.review.searchWithNotes")}
      requests={(requestsQ.data?.requests ?? []).map((request) => {
        const name = request.userDisplayName || request.userEmail || request.userId;
        const expires = request.requestedExpiresAt ? new Date(request.requestedExpiresAt) : null;
        const pending = request.status === "pending";
        const grantExpired = request.status === "approved" && request.grantExpired;
        const impact = pending ? request.impact : undefined;
        const currentQuota = impact?.currentBytes ?? request.currentQuotaBytes;
        const periodLabel = t("files.quota.requestedPeriod");
        const period = expires?.toLocaleString(i18n?.language) ?? t("settings.review.permanent");
        const amount = formatQuota(request.requestedQuotaBytes);
        const timing =
          impact?.effectiveAfter && !impact.redundant
            ? t("files.quota.deferred", {
                date: new Date(impact.effectiveAfter).toLocaleString(i18n?.language),
                value: amount,
              })
            : null;
        return {
          id: request.id,
          status: request.status,
          additionalStatus: grantExpired ? "expired" : undefined,
          decidedAt: request.decidedAt,
          decidedAtLabel: request.status === "cancelled" ? t("files.quota.withdrawnAt") : undefined,
          decisionNote: request.decisionNote,
          title: name,
          summary: (
            <div className="space-y-2 rounded-md bg-muted/60 px-4 py-3">
              <dl
                className={
                  currentQuota !== undefined
                    ? "kq-summary-grid grid-cols-2 sm:grid-cols-[1fr_1fr_1.25fr]"
                    : "kq-summary-grid grid-cols-[auto_1fr]"
                }
              >
                {currentQuota !== undefined && (
                  <div>
                    <dt>{t("files.quota.current")}</dt>
                    <dd>{formatQuota(currentQuota)}</dd>
                  </div>
                )}
                <div>
                  <dt>{t("files.quota.requestedTotal")}</dt>
                  <dd className="text-xl font-semibold leading-6 text-brand">{amount}</dd>
                </div>
                <div
                  className={currentQuota !== undefined ? "col-span-2 sm:col-span-1" : undefined}
                >
                  <dt>{periodLabel}</dt>
                  <dd>{period}</dd>
                </div>
              </dl>
              {grantExpired && <p className="text-sm">{t("files.quota.grantExpired")}</p>}
              {timing && <p className="text-sm">{timing}</p>}
            </div>
          ),
          target: [
            impact
              ? t("files.quota.compare", {
                  current: formatQuota(impact.currentBytes),
                  value: amount,
                })
              : `${t("files.quota.requestedTotal")} ${amount}`,
            `${periodLabel} ${period}`,
            grantExpired && t("files.quota.grantExpired"),
            timing,
          ]
            .filter(Boolean)
            .join("\n"),
          requester: request.userEmail || name,
          identifiers: {
            [t("settings.review.requestId")]: request.id,
            [t("files.quota.applicantId")]: request.userId,
            ...(request.decidedBy
              ? {
                  [t(
                    request.status === "cancelled"
                      ? "files.quota.withdrawnBy"
                      : "settings.review.reviewerId",
                  )]: request.decidedBy,
                }
              : {}),
          },
          reason: request.reason,
          createdAt: request.createdAt,
          approvalBlocked:
            pending && expires && expires.getTime() <= Date.now()
              ? t("settings.review.expired")
              : impact?.redundant
                ? t("files.quota.noIncrease")
                : undefined,
        };
      })}
      decide={async (requestId, decision, note) => {
        await api.post(`/admin/storage/quota-requests/${requestId}/decision`, { decision, note });
        for (const key of [
          "admin-storage-overview",
          "admin-storage-grant-context",
          "storage-summary",
        ])
          void queryClient.invalidateQueries({ queryKey: [key] });
      }}
      refresh={() => requestsQ.refetch()}
    />
  );
  if (reviewOnly) return quotaReview;
  const guard = (
    <UnsavedChangesDialog
      title={t("settings.operations.meteringSettings")}
      changed={() => writing || policyChanged || grantChanged}
      saving={writing}
    />
  );

  const queries = [policyQ, overviewQ, requestsQ];
  const failed = queries.filter((query) => query.error);
  if (failed.length || queries.some((query) => query.isPending)) {
    return (
      <Card data-testid="cloud-storage-governance-panel">
        {guard}
        <CardHeader>
          <CardTitle>云存储与配额治理</CardTitle>
        </CardHeader>
        <CardContent>
          {failed.length ? (
            <div role="alert" className="space-y-3 text-sm">
              <p>云存储配置或用量读取失败，请重试后再操作。</p>
              <Button
                variant="outline"
                onClick={() => void Promise.all(failed.map((query) => query.refetch()))}
              >
                重试
              </Button>
            </div>
          ) : (
            <p role="status" className="text-sm text-muted-foreground">
              正在加载云存储配置与用量…
            </p>
          )}
        </CardContent>
      </Card>
    );
  }

  return (
    <Card data-testid="cloud-storage-governance-panel">
      {guard}
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Database className="h-4 w-4" />
          云存储与配额治理
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          <Metric label="实时占用" value={fmtBytes(overview?.usedBytes ?? 0)} />
          <Metric label="对象数量" value={`${overview?.fileCount ?? 0}`} />
          <Metric
            label="近 30 天传输"
            value={fmtBytes(
              (overview?.uploadedBytes30d ?? 0) + (overview?.downloadedBytes30d ?? 0),
            )}
          />
          <Metric
            label="存储计量（近 30 天）"
            value={formatByteHours(overview?.storedByteHours30d ?? 0)}
          />
        </div>

        {mobileReadOnly && (
          <p className="text-sm text-muted-foreground">请在电脑端修改平台配置。</p>
        )}
        <fieldset
          disabled={mobileReadOnly || saving}
          className="min-w-0 space-y-4 border-y border-border py-5"
          onChange={() => setPolicyError(null)}
        >
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-base font-semibold">全局配额策略</div>
              <div className="text-xs text-muted-foreground">
                默认配额适用于未单独分配额度的用户。
              </div>
            </div>
            <Button
              size="sm"
              onClick={() => void savePolicy()}
              disabled={saving || policyQ.isLoading}
            >
              {saving ? <Loader2 className="animate-spin" /> : <Save />}
              保存策略
            </Button>
          </div>
          <div className="kq-field-grid md:grid-cols-2 xl:grid-cols-4">
            <FormField
              label="默认配额（GiB）"
              id="storage-policy-defaultQuotaGb"
              error={policyError?.field === "defaultQuotaGb" ? policyError.message : undefined}
            >
              {(props) => (
                <Input
                  {...props}
                  type="number"
                  presets={false}
                  min="0"
                  value={draft.defaultQuotaGb}
                  onChange={(event) => update("defaultQuotaGb", event.target.value)}
                />
              )}
            </FormField>
            <FormField
              label="单用户上限（GiB）"
              id="storage-policy-maxQuotaGb"
              error={policyError?.field === "maxQuotaGb" ? policyError.message : undefined}
            >
              {(props) => (
                <Input
                  {...props}
                  type="number"
                  presets={false}
                  min="1"
                  placeholder="不限制"
                  value={draft.maxQuotaGb}
                  onChange={(event) => update("maxQuotaGb", event.target.value)}
                />
              )}
            </FormField>
            <FormField
              label="申请审批方式"
              id="storage-policy-requestMode"
              error={policyError?.field === "requestMode" ? policyError.message : undefined}
            >
              {(props) => (
                <NativeSelect
                  {...props}
                  className="w-full"
                  value={draft.requestMode}
                  onChange={(event) =>
                    update("requestMode", event.target.value as PolicyDraft["requestMode"])
                  }
                >
                  <option value="auto">自动审批</option>
                  <option value="manual">人工审批</option>
                  <option value="disabled">关闭申请</option>
                </NativeSelect>
              )}
            </FormField>
            <FormField
              label="自动审批上限（GiB）"
              id="storage-policy-autoApproveLimitGb"
              error={policyError?.field === "autoApproveLimitGb" ? policyError.message : undefined}
            >
              {(props) => (
                <Input
                  {...props}
                  type="number"
                  presets={false}
                  min="1"
                  disabled={draft.requestMode !== "auto"}
                  value={draft.autoApproveLimitGb}
                  onChange={(event) => update("autoApproveLimitGb", event.target.value)}
                />
              )}
            </FormField>
          </div>
        </fieldset>

        <section className="grid gap-6 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
          {quotaReview}
          <fieldset disabled={mobileReadOnly || granting} className="min-w-0 space-y-4">
            <div>
              <div className="text-xl font-semibold">手动分配配额</div>
              <div className="text-xs text-muted-foreground">留空到期时间可分配长期配额。</div>
            </div>
            <div className="kq-form-field">
              <label htmlFor="storage-grant-user">分配给</label>
              <Input
                aria-label="搜索用户"
                placeholder="搜索姓名或邮箱"
                value={userSearch}
                onChange={(event) => {
                  setUserSearch(event.target.value);
                  setGrantUserId("");
                }}
              />
              {usersQ.error ? (
                <div role="alert">
                  用户列表读取失败。
                  <Button variant="outline" size="sm" onClick={() => void usersQ.refetch()}>
                    重试
                  </Button>
                </div>
              ) : (
                <ResourceSelectField
                  wrapLabel
                  searchable={false}
                  resourceType="users"
                  id="storage-grant-user"
                  aria-label="分配给"
                  className="w-full min-w-0"
                  value={grantUserId}
                  disabled={usersQ.isPending || granting}
                  onChange={(event) => setGrantUserId(event.target.value)}
                >
                  <option value="">
                    {usersQ.isPending
                      ? "正在加载用户…"
                      : usersQ.data?.data.users.length
                        ? "选择用户"
                        : "没有匹配的用户"}
                  </option>
                  {usersQ.data?.data.users.map((user) => (
                    <option key={user.id} value={user.id}>
                      {user.displayName || user.email}
                      {user.displayName ? ` (${user.email})` : ""}
                    </option>
                  ))}
                </ResourceSelectField>
              )}
              {usersQ.data?.data.moreUsers && <p>仅显示前 50 个匹配用户，请缩小搜索范围。</p>}
            </div>
            <div className="kq-field-grid sm:grid-cols-2">
              <FormField label="总配额（GiB）">
                {(props) => (
                  <Input
                    {...props}
                    type="number"
                    presets={false}
                    min="1"
                    value={grantQuotaGb}
                    onChange={(event) => setGrantQuotaGb(event.target.value)}
                  />
                )}
              </FormField>
              <FormField label="到期时间（可选）">
                {(props) => (
                  <Input
                    {...props}
                    ref={expiryRef}
                    type="datetime-local"
                    value={grantExpiresAt}
                    aria-invalid={!!invalidExpiry}
                    onBlur={(event) => updateExpiry(event.currentTarget)}
                    onKeyUp={(event) => updateExpiry(event.currentTarget)}
                    onChange={(event) => updateExpiry(event.currentTarget)}
                  />
                )}
              </FormField>
            </div>
            {incompleteExpiry && (
              <Button
                type="button"
                variant="link"
                size="sm"
                onClick={() => {
                  if (!expiryRef.current) return;
                  expiryRef.current.value = "";
                  setGrantExpiresAt("");
                  setIncompleteExpiry(false);
                  expiryRef.current.focus();
                }}
              >
                {t("files.quota.makePermanent")}
              </Button>
            )}
            {selectedUser &&
              (grantContext.error ? (
                <div role="alert">
                  {t("files.quota.summaryLoadFailed")}{" "}
                  <Button size="sm" variant="outline" onClick={() => void grantContext.refetch()}>
                    {t("common.retry")}
                  </Button>
                </div>
              ) : (
                <div role="status" className="space-y-1 text-sm">
                  {grantInfo ? (
                    <p>
                      {t("files.quota.current")} ·{" "}
                      {formatQuota(
                        Math.max(
                          grantInfo.defaultQuotaBytes,
                          ...grantInfo.activePeriods.map((period) => period.quotaBytes),
                        ),
                      )}
                    </p>
                  ) : (
                    t("common.loading")
                  )}
                  {grantError ? (
                    <p className="text-status-failed">{grantError}</p>
                  ) : impact && quotaBytes ? (
                    <p>
                      {impact.effectiveAfter
                        ? t("files.quota.deferred", {
                            date: new Date(impact.effectiveAfter).toLocaleString(i18n.language),
                            value: formatQuota(quotaBytes),
                          })
                        : t("files.quota.grantAfter", { value: formatQuota(quotaBytes) })}
                    </p>
                  ) : null}
                </div>
              ))}
            <Button className="w-full" onClick={() => void createGrant()} disabled={!canGrant}>
              {granting ? (
                <Loader2 className="animate-spin" />
              ) : grantExpiresAt ? (
                <Clock3 />
              ) : (
                <HardDrive />
              )}
              分配配额
            </Button>
          </fieldset>
        </section>
      </CardContent>
    </Card>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-xl font-semibold tabular-nums">{value}</div>
    </div>
  );
}

function gbInputToBytes(value: string): number | null {
  if (!value.trim()) return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return null;
  const bytes = Math.round(number * GiB);
  return Number.isSafeInteger(bytes) ? bytes : null;
}

function bytesToGbInput(value: number): string {
  return String(value / GiB);
}

function formatByteHours(byteHours: number): string {
  return `${fmtBytes(byteHours)} h`;
}
