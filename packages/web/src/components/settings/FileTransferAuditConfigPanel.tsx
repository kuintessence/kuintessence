import type {
  FileTransferAuditConfigView,
  FileTransferDownloadEvidenceMode,
} from "@kuintessence/shared/browser";
import { AlertTriangle, Loader2, Save } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { api } from "../../lib/api-client";
import { useMobileMutationBlocked } from "../../lib/use-mobile-mutation-blocked";
import { toUserFacingError } from "../../lib/user-facing-error";
import { Button } from "../ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { Input, Textarea } from "../ui/input";
import { NativeSelect } from "../ui/native-select";
import { UnsavedChangesDialog } from "../ui/unsaved-changes-dialog";

interface FormState {
  userPlatformRetentionDays: string;
  platformClusterRetentionDays: string;
  downloadEvidenceMode: FileTransferDownloadEvidenceMode;
  changeReason: string;
}

function toForm(config: FileTransferAuditConfigView): FormState {
  return {
    userPlatformRetentionDays: String(config.userPlatformRetentionDays),
    platformClusterRetentionDays: String(config.platformClusterRetentionDays),
    downloadEvidenceMode: config.downloadEvidenceMode,
    changeReason: "",
  };
}

function parseRetentionDays(value: string): number | null {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 3650 ? parsed : null;
}

export function FileTransferAuditConfigPanel({
  canManage: managementAllowed,
}: {
  canManage: boolean;
}) {
  const { t } = useTranslation();
  const mobileReadOnly = useMobileMutationBlocked("/admin/file-transfer-audit/config");
  const canManage = managementAllowed && !mobileReadOnly;
  const [config, setConfig] = useState<FileTransferAuditConfigView | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [invalidField, setInvalidField] = useState<string | null>(null);
  function showError(id: string) {
    setInvalidField(id);
    document.getElementById(id)?.focus();
  }

  const onLoadError = useEffectEvent((error: unknown) => {
    setLoadError(toUserFacingError(error, t("settings.operations.fileTransferAudit.loadFailed")));
  });
  useEffect(() => {
    if (loadError) return;
    let cancelled = false;
    setConfig(null);
    setForm(null);
    api
      .get<FileTransferAuditConfigView>("/admin/file-transfer-audit/config")
      .then((loaded) => {
        if (cancelled) return;
        setConfig(loaded);
        setForm(toForm(loaded));
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        onLoadError(error);
      });
    return () => {
      cancelled = true;
    };
  }, [loadError]);

  if (loadError) {
    return (
      <Card data-testid="file-transfer-audit-config">
        <CardHeader>
          <CardTitle>{t("settings.operations.fileTransferAudit.title")}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="text-sm text-status-failed" data-testid="file-transfer-audit-load-error">
            {loadError}
          </div>
          <Button className="mt-3" variant="outline" onClick={() => setLoadError(null)}>
            {t("common.retry")}
          </Button>
        </CardContent>
      </Card>
    );
  }

  if (!config || !form) {
    return (
      <Card data-testid="file-transfer-audit-config">
        <CardHeader>
          <CardTitle>{t("settings.operations.fileTransferAudit.title")}</CardTitle>
        </CardHeader>
        <CardContent className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          {t("common.loading")}
        </CardContent>
      </Card>
    );
  }

  async function save() {
    if (!form) return;
    const userPlatformRetentionDays = parseRetentionDays(form.userPlatformRetentionDays);
    const platformClusterRetentionDays = parseRetentionDays(form.platformClusterRetentionDays);
    if (userPlatformRetentionDays === null || platformClusterRetentionDays === null) {
      showError(
        userPlatformRetentionDays === null
          ? "user-platform-retention-days"
          : "platform-cluster-retention-days",
      );
      return;
    }
    const changeReason = form.changeReason.trim();
    if (changeReason.length < 3) {
      showError("file-transfer-audit-change-reason");
      return;
    }

    setInvalidField(null);
    setSaving(true);
    try {
      const updated = await api.put<FileTransferAuditConfigView>(
        "/admin/file-transfer-audit/config",
        {
          userPlatformRetentionDays,
          platformClusterRetentionDays,
          downloadEvidenceMode: form.downloadEvidenceMode,
          changeReason,
        },
      );
      setConfig(updated);
      setForm(toForm(updated));
      toast.success(t("settings.operations.fileTransferAudit.saved"));
    } catch (error) {
      toast.error(toUserFacingError(error, t("settings.operations.fileTransferAudit.saveFailed")));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card data-testid="file-transfer-audit-config">
      <CardHeader>
        <CardTitle>{t("settings.operations.fileTransferAudit.title")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4" onChange={() => setInvalidField(null)}>
        <UnsavedChangesDialog
          title={t("settings.operations.fileTransferAudit.title")}
          changed={() => saving || JSON.stringify(form) !== JSON.stringify(toForm(config))}
          saving={saving}
        />
        <div className="grid gap-4 md:grid-cols-2">
          <RetentionField
            id="user-platform-retention-days"
            invalid={invalidField === "user-platform-retention-days"}
            label={t("settings.operations.fileTransferAudit.userRetention")}
            value={form.userPlatformRetentionDays}
            disabled={!canManage || saving}
            onChange={(value) =>
              setForm((current) =>
                current ? { ...current, userPlatformRetentionDays: value } : current,
              )
            }
          />
          <RetentionField
            id="platform-cluster-retention-days"
            invalid={invalidField === "platform-cluster-retention-days"}
            label={t("settings.operations.fileTransferAudit.clusterRetention")}
            value={form.platformClusterRetentionDays}
            disabled={!canManage || saving}
            onChange={(value) =>
              setForm((current) =>
                current ? { ...current, platformClusterRetentionDays: value } : current,
              )
            }
          />
        </div>
        <p className="text-xs text-muted-foreground">
          {t("settings.operations.fileTransferAudit.retentionHelp")}
        </p>

        <div className="kq-form-field">
          <label className="text-sm font-medium" htmlFor="download-evidence-mode">
            {t("settings.operations.fileTransferAudit.mode")}
          </label>
          <NativeSelect
            id="download-evidence-mode"
            data-testid="download-evidence-mode"
            className="w-full"
            value={form.downloadEvidenceMode}
            disabled={!canManage || saving}
            onChange={(event) =>
              setForm((current) =>
                current
                  ? {
                      ...current,
                      downloadEvidenceMode: event.target.value as FileTransferDownloadEvidenceMode,
                    }
                  : current,
              )
            }
          >
            <option value="controlled_gateway">
              {t("settings.operations.fileTransferAudit.controlledGateway")}
            </option>
            <option value="direct_authorization_only">
              {t("settings.operations.fileTransferAudit.directAuthorizationOnly")}
            </option>
          </NativeSelect>
          {form.downloadEvidenceMode === "controlled_gateway" && (
            <p className="text-sm text-muted-foreground">
              {t("settings.operations.fileTransferAudit.modeHelp")}
            </p>
          )}
        </div>

        {form.downloadEvidenceMode === "direct_authorization_only" ? (
          <div className="flex gap-2 p-3 text-sm" data-testid="direct-authorization-warning">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-status-warning" />
            <span>{t("settings.operations.fileTransferAudit.directWarning")}</span>
          </div>
        ) : null}

        {canManage ? (
          <div className="kq-form-field">
            <label className="text-sm font-medium" htmlFor="file-transfer-audit-change-reason">
              {t("settings.operations.fileTransferAudit.reason")}
            </label>
            <Textarea
              id="file-transfer-audit-change-reason"
              data-testid="file-transfer-audit-change-reason"
              className="min-h-20 w-full"
              maxLength={500}
              value={form.changeReason}
              disabled={saving}
              aria-invalid={invalidField === "file-transfer-audit-change-reason"}
              aria-describedby={
                invalidField === "file-transfer-audit-change-reason"
                  ? "audit-reason-error"
                  : undefined
              }
              placeholder={t("settings.operations.fileTransferAudit.reasonPlaceholder")}
              onChange={(event) => {
                setInvalidField(null);
                setForm((current) =>
                  current ? { ...current, changeReason: event.target.value } : current,
                );
              }}
            />
            {invalidField === "file-transfer-audit-change-reason" && (
              <p id="audit-reason-error" role="alert" className="text-sm text-status-failed">
                {t("settings.operations.fileTransferAudit.invalidReason")}
              </p>
            )}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            {t(
              managementAllowed && mobileReadOnly
                ? "settings.operations.fileTransferAudit.desktopOnly"
                : "settings.operations.fileTransferAudit.readOnly",
            )}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 border-border pt-3">
          <span className="text-xs text-muted-foreground">
            {t("settings.operations.fileTransferAudit.policyVersion", {
              version: config.policyVersion,
            })}
          </span>
          {canManage ? (
            <Button
              type="button"
              onClick={save}
              disabled={saving}
              data-testid="file-transfer-audit-save"
            >
              {saving ? <Loader2 className="animate-spin" /> : <Save />}
              {t("settings.operations.fileTransferAudit.save")}
            </Button>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

function RetentionField({
  id,
  invalid,
  label,
  value,
  disabled,
  onChange,
}: {
  id: string;
  invalid: boolean;
  label: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="kq-form-field">
      <label className="text-sm font-medium" htmlFor={id}>
        {label}
      </label>
      <Input
        id={id}
        data-testid={id}
        type="number"
        aria-invalid={invalid}
        aria-describedby={invalid ? `${id}-error` : undefined}
        min={1}
        max={3650}
        step={1}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
      {invalid && (
        <p id={`${id}-error`} role="alert" className="text-sm text-status-failed">
          {t("settings.operations.fileTransferAudit.invalidRetention")}
        </p>
      )}
    </div>
  );
}
