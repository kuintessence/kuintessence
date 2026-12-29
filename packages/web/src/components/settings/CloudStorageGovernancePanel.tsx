import {
  type CloudStorageOverview,
  type StorageQuotaRequestStatus,
  StorageQuotaRequestStatusSchema,
} from "@kuintessence/shared/browser";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock3, Database, HardDrive, Loader2, Save } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { api } from "../../lib/api-client";
import { useMobileMutationBlocked } from "../../lib/use-mobile-mutation-blocked";
import { toUserFacingError } from "../../lib/user-facing-error";
import { formatQuota } from "../files/path-picker-utils";
import { Button } from "../ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { FormField } from "../ui/form-field";
import { Input } from "../ui/input";
import { NativeSelect } from "../ui/native-select";
import { ResourceSelectField } from "../ui/resource-select-field";
import { RequestReviewQueue } from "./RequestReviewQueue";

const GB = 1024 ** 3;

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
  impact?: { currentBytes: number; effectiveAfter: string | null; redundant: boolean };
  requestedQuotaBytes: number;
  requestedExpiresAt: string | null;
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

export function CloudStorageGovernancePanel({ reviewOnly = false }: { reviewOnly?: boolean }) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const mobileReadOnly = useMobileMutationBlocked("/admin/storage/policy");
  const [draft, setDraft] = useState<PolicyDraft>(EMPTY_DRAFT);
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
  const [granting, setGranting] = useState(false);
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

  useEffect(() => {
    if (!policyQ.data) return;
    const source = policyQ.data.policy ?? {
      ...policyQ.data.effectivePolicy,
      enabled: true,
    };
    setDraft({
      defaultQuotaGb: bytesToGbInput(source.defaultQuotaBytes),
      maxQuotaGb: source.maxQuotaBytes == null ? "" : bytesToGbInput(source.maxQuotaBytes),
      requestMode: source.requestMode,
      autoApproveLimitGb:
        source.autoApproveLimitBytes == null ? "" : bytesToGbInput(source.autoApproveLimitBytes),
      enabled: source.enabled,
    });
  }, [policyQ.data]);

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
      return invalid("defaultQuotaGb", "填写默认配额，最小为 0 GB。");
    }
    if (draft.maxQuotaGb && (maxQuotaBytes == null || maxQuotaBytes <= 0)) {
      return invalid("maxQuotaGb", "上限需大于 0 GB。不限额时留空。");
    }
    if (maxQuotaBytes != null && defaultQuotaBytes > maxQuotaBytes) {
      return invalid("maxQuotaGb", "单用户上限不能低于默认配额。");
    }
    if (draft.autoApproveLimitGb && (autoApproveLimitBytes == null || autoApproveLimitBytes <= 0)) {
      return invalid(
        draft.requestMode === "auto" ? "autoApproveLimitGb" : "requestMode",
        draft.requestMode === "auto"
          ? "自动审批上限需大于 0 GB。"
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
      await queryClient.invalidateQueries({ queryKey: ["admin-storage-policy"] });
    } catch (error) {
      toast.error(toUserFacingError(error, "保存云存储策略失败，请稍后重试。"));
    } finally {
      setSaving(false);
    }
  };

  const createGrant = async () => {
    const quotaBytes = gbInputToBytes(grantQuotaGb);
    if (!selectedUser || quotaBytes == null || quotaBytes <= 0) {
      toast.error("请选择用户并填写有效配额");
      return;
    }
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
      await queryClient.invalidateQueries({ queryKey: ["admin-storage-overview"] });
    } catch (error) {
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
        const impact = pending ? request.impact : undefined;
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
          decidedAt: request.decidedAt,
          decisionNote: request.decisionNote,
          title: name,
          summary: (
            <div className="space-y-2 rounded-md bg-muted/60 px-4 py-3">
              <dl
                className={
                  impact
                    ? "kq-summary-grid grid-cols-2 sm:grid-cols-[1fr_1fr_1.25fr]"
                    : "kq-summary-grid grid-cols-[auto_1fr]"
                }
              >
                {impact && (
                  <div>
                    <dt>{t("files.quota.current")}</dt>
                    <dd>{formatQuota(impact.currentBytes)}</dd>
                  </div>
                )}
                <div>
                  <dt>{t("files.quota.requestedTotal")}</dt>
                  <dd className="text-xl font-semibold leading-6 text-brand">{amount}</dd>
                </div>
                <div className={impact ? "col-span-2 sm:col-span-1" : undefined}>
                  <dt>{periodLabel}</dt>
                  <dd>{period}</dd>
                </div>
              </dl>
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
            timing,
          ]
            .filter(Boolean)
            .join("\n"),
          requester: request.userEmail || name,
          identifiers: {
            [t("settings.review.requestId")]: request.id,
            [t("files.quota.applicantId")]: request.userId,
            ...(request.decidedBy ? { [t("settings.review.reviewerId")]: request.decidedBy } : {}),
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
        void queryClient.invalidateQueries({ queryKey: ["admin-storage-overview"] });
      }}
      refresh={() => requestsQ.refetch()}
    />
  );
  if (reviewOnly) return quotaReview;

  const queries = [policyQ, overviewQ, requestsQ];
  const failed = queries.filter((query) => query.error);
  if (failed.length || queries.some((query) => query.isPending)) {
    return (
      <Card data-testid="cloud-storage-governance-panel">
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
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Database className="h-4 w-4" />
          云存储与配额治理
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          <Metric label="实时占用" value={formatBytes(overview?.usedBytes ?? 0)} />
          <Metric label="对象数量" value={`${overview?.fileCount ?? 0}`} />
          <Metric
            label="近 30 天传输"
            value={formatBytes(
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
              label="默认配额（GB）"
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
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, defaultQuotaGb: event.target.value }))
                  }
                />
              )}
            </FormField>
            <FormField
              label="单用户上限（GB）"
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
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, maxQuotaGb: event.target.value }))
                  }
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
                    setDraft((current) => ({
                      ...current,
                      requestMode: event.target.value as PolicyDraft["requestMode"],
                    }))
                  }
                >
                  <option value="auto">自动审批</option>
                  <option value="manual">人工审批</option>
                  <option value="disabled">关闭申请</option>
                </NativeSelect>
              )}
            </FormField>
            <FormField
              label="自动审批上限（GB）"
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
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, autoApproveLimitGb: event.target.value }))
                  }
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
              <FormField label="总配额（GB）">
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
                    type="datetime-local"
                    value={grantExpiresAt}
                    onChange={(event) => setGrantExpiresAt(event.target.value)}
                  />
                )}
              </FormField>
            </div>
            <Button
              className="w-full"
              onClick={() => void createGrant()}
              disabled={granting || !selectedUser || !(Number(grantQuotaGb) > 0)}
            >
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
  return Math.round(number * GB);
}

function bytesToGbInput(value: number): string {
  return `${Math.round((value / GB) * 100) / 100}`;
}

function formatBytes(bytes: number): string {
  if (bytes >= GB) return `${(bytes / GB).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function formatByteHours(byteHours: number): string {
  return `${(byteHours / GB).toFixed(1)} GB h`;
}
