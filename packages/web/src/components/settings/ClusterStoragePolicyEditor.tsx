import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Loader2, Save, X } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api-client";
import { useMobileMutationBlocked } from "../../lib/use-mobile-mutation-blocked";
import { toUserFacingError } from "../../lib/user-facing-error";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { NativeSelect } from "../ui/native-select";
import { usePolicyDraft } from "./use-policy-draft";

const GiB = 1024 ** 3;

interface PolicyResponse {
  policy: {
    defaultQuotaBytes: number;
    maxQuotaBytes: number | null;
    requestMode: "auto" | "manual" | "disabled";
    autoApproveLimitBytes: number | null;
  } | null;
  effectivePolicy: {
    defaultQuotaBytes: number;
    maxQuotaBytes: number | null;
    requestMode: "auto" | "manual" | "disabled";
    autoApproveLimitBytes: number | null;
  };
}

interface RequestRow {
  id: string;
  userId: string;
  requestedQuotaBytes: number;
  status: string;
  reason: string;
}

function policyFields(response?: PolicyResponse) {
  const policy = response?.policy ?? response?.effectivePolicy;
  return {
    defaultGb: policy ? bytesToGb(policy.defaultQuotaBytes) : "",
    maxGb: policy?.maxQuotaBytes == null ? "" : bytesToGb(policy.maxQuotaBytes),
    autoLimitGb:
      policy?.autoApproveLimitBytes == null ? "" : bytesToGb(policy.autoApproveLimitBytes),
    requestMode: policy?.requestMode ?? "manual",
  };
}

export function ClusterStoragePolicyEditor({
  rootId,
  onEditStateChange,
}: {
  rootId: string;
  onEditStateChange?: (state: { dirty: boolean; saving: boolean }) => void;
}) {
  const queryClient = useQueryClient();
  const mobileReadOnly = useMobileMutationBlocked("/admin/storage/policy");
  const [saving, setSaving] = useState(false);
  const query = `scope=cluster_root&scopeId=${encodeURIComponent(rootId)}`;
  const policyQ = useQuery({
    queryKey: ["cluster-storage-policy", rootId],
    queryFn: () => api.get<PolicyResponse>(`/admin/storage/policy?${query}`),
  });
  const requestsQ = useQuery({
    queryKey: ["cluster-storage-quota-requests", rootId],
    queryFn: () => api.get<{ requests: RequestRow[] }>(`/admin/storage/quota-requests?${query}`),
  });

  const { draft, dirty, update, reset } = usePolicyDraft(policyFields(policyQ.data));
  const { defaultGb, maxGb, autoLimitGb, requestMode } = draft;
  useEffect(() => {
    onEditStateChange?.({ dirty, saving });
  }, [dirty, saving, onEditStateChange]);

  const save = async () => {
    const defaultQuotaBytes = gbToBytes(defaultGb);
    const maxQuotaBytes = maxGb ? gbToBytes(maxGb) : null;
    const autoApproveLimitBytes = autoLimitGb ? gbToBytes(autoLimitGb) : null;
    if (policyQ.isPending || requestsQ.isPending || policyQ.error || requestsQ.error || saving)
      return;
    if (
      defaultQuotaBytes == null ||
      (maxGb && maxQuotaBytes == null) ||
      (autoLimitGb && autoApproveLimitBytes == null)
    ) {
      toast.error("请输入有效的集群存储配额");
      return;
    }
    setSaving(true);
    try {
      await api.put("/admin/storage/policy", {
        scope: "cluster_root",
        scopeId: rootId,
        defaultQuotaBytes,
        maxQuotaBytes,
        requestMode,
        autoApproveLimitBytes,
        enabled: true,
      });
      toast.success("集群存储申请策略已保存");
      await queryClient.invalidateQueries({ queryKey: ["cluster-storage-policy", rootId] });
      reset();
    } catch (error) {
      toast.error(toUserFacingError(error, "保存集群存储策略失败，请稍后重试。"));
    } finally {
      setSaving(false);
    }
  };

  const decide = async (id: string, decision: "approved" | "rejected") => {
    try {
      await api.post(`/admin/storage/quota-requests/${id}/decision`, {
        decision,
        note: decision === "approved" ? "算力中心批准" : "算力中心拒绝",
      });
      await queryClient.invalidateQueries({
        queryKey: ["cluster-storage-quota-requests", rootId],
      });
    } catch (error) {
      toast.error(toUserFacingError(error, "处理申请失败，请稍后重试。"));
    }
  };

  const queries = [policyQ, requestsQ];
  const failed = queries.filter((query) => query.error);
  if (failed.length || queries.some((query) => query.isPending)) {
    return (
      <div className="space-y-3 p-3" data-testid="cluster-storage-policy">
        <h3 className="text-xs font-semibold">用户配额申请策略</h3>
        {failed.length ? (
          <div role="alert" className="space-y-2 text-sm">
            <p>集群存储策略或申请读取失败，请重试后再操作。</p>
            <Button
              variant="outline"
              onClick={() => void Promise.all(failed.map((query) => query.refetch()))}
            >
              重试
            </Button>
          </div>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            正在加载集群存储策略与申请…
          </p>
        )}
      </div>
    );
  }

  const pending = (requestsQ.data?.requests ?? []).filter((item) => item.status === "pending");
  return (
    <div className="space-y-3 p-3" data-testid="cluster-storage-policy">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-xs font-semibold">用户配额申请策略</div>
          <div className="text-[11px] text-muted-foreground">
            控制用户对该集群存储根目录的默认配额与审批方式。
          </div>
        </div>
        <Badge variant={pending.length > 0 ? "brand" : "outline"}>待审批 {pending.length}</Badge>
      </div>
      {mobileReadOnly && <p className="text-sm text-muted-foreground">请在电脑端修改平台配置。</p>}
      <fieldset disabled={mobileReadOnly || saving} className="space-y-3">
        <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-[1fr_1fr_1fr_1fr_auto]">
          <LabeledInput
            label="默认配额（GiB）"
            value={defaultGb}
            onChange={(value) => update("defaultGb", value)}
          />
          <LabeledInput
            label="单用户上限（GiB）"
            value={maxGb}
            onChange={(value) => update("maxGb", value)}
          />
          <label className="kq-form-field text-[11px]">
            <span>审批方式</span>
            <NativeSelect
              className="w-full"
              value={requestMode}
              onChange={(event) => update("requestMode", event.target.value as typeof requestMode)}
            >
              <option value="auto">自动审批</option>
              <option value="manual">人工审批</option>
              <option value="disabled">关闭申请</option>
            </NativeSelect>
          </label>
          <LabeledInput
            label="自动审批上限（GiB）"
            value={autoLimitGb}
            onChange={(value) => update("autoLimitGb", value)}
            disabled={requestMode !== "auto"}
          />
          <Button size="sm" className="self-end" onClick={() => void save()} disabled={saving}>
            {saving ? <Loader2 className="animate-spin" /> : <Save />}
            保存策略
          </Button>
        </div>
        {pending.length > 0 ? (
          <div className="grid gap-2 md:grid-cols-2">
            {pending.map((request) => (
              <div key={request.id} className="flex items-center gap-2 p-2 text-xs">
                <div className="min-w-0 flex-1">
                  <div className="truncate font-mono">{request.userId}</div>
                  <div className="font-medium">{bytesToGb(request.requestedQuotaBytes)} GiB</div>
                </div>
                <Button
                  size="icon"
                  variant="outline"
                  onClick={() => void decide(request.id, "rejected")}
                  title="拒绝"
                >
                  <X />
                </Button>
                <Button
                  size="icon"
                  onClick={() => void decide(request.id, "approved")}
                  title="批准"
                >
                  <Check />
                </Button>
              </div>
            ))}
          </div>
        ) : null}
      </fieldset>
    </div>
  );
}

function LabeledInput({
  label,
  value,
  onChange,
  disabled = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="space-y-1 text-[11px]">
      <span>{label}</span>
      <Input
        aria-label={label}
        type="number"
        min="0"
        step="0.01"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

function gbToBytes(value: string): number | null {
  if (!value.trim()) return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return null;
  return Math.round(number * GiB);
}

function bytesToGb(value: number): string {
  return `${Math.round((value / GiB) * 100) / 100}`;
}
