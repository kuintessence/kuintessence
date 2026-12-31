import { Loader2, Plus, Save, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useEffectEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { api } from "../../lib/api-client";
import { getAuthState } from "../../lib/auth";
import { useMobileMutationBlocked } from "../../lib/use-mobile-mutation-blocked";
import { toUserFacingError } from "../../lib/user-facing-error";
import { Button } from "../ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { Input } from "../ui/input";
import { ResourceSelectField } from "../ui/resource-select-field";
import { UnsavedChangesDialog } from "../ui/unsaved-changes-dialog";

interface CostRateDirectory {
  clusters: Array<{ id: string; organizationName: string; zoneName: string; clusterName: string }>;
  rates: Record<string, number>;
  legacyRates: Record<string, number>;
}

interface RateRow {
  id: string;
  cluster: string;
  rate: string;
}

function rateRows(rates: Record<string, number>): RateRow[] {
  return Object.entries(rates).map(([cluster, rate]) => ({
    id: cluster,
    cluster,
    rate: String(rate),
  }));
}

function ratesChanged(rows: RateRow[], saved: Record<string, number>): boolean {
  if (rows.length !== Object.keys(saved).length) return true;
  const clusters = new Set<string>();
  for (const { cluster, rate } of rows) {
    if (clusters.has(cluster) || !rate.trim() || Number(rate) !== saved[cluster]) return true;
    clusters.add(cluster);
  }
  return false;
}

export function CostRatesForm({
  organizationId,
  showHeading = !organizationId,
}: {
  organizationId?: string;
  showHeading?: boolean;
} = {}) {
  const { t } = useTranslation();
  const path = organizationId
    ? `/preferences/org/${organizationId}/cost-rates`
    : "/preferences/global/cost-rates";
  const mobileReadOnly = useMobileMutationBlocked(path);
  const [directory, setDirectory] = useState<CostRateDirectory | null>(null);
  const [rows, setRows] = useState<RateRow[] | null>(null);
  const [fieldError, setFieldError] = useState<{ id: string; message: string } | null>(null);
  const heading = showHeading && (
    <CardHeader>
      <CardTitle>{t("settings.costRates.title")}</CardTitle>
    </CardHeader>
  );
  const feedback = fieldError && (
    <p
      id="cost-rate-error"
      role="alert"
      className="text-xs text-status-failed [overflow-wrap:anywhere]"
    >
      {fieldError.message}
    </p>
  );
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const onLoadError = useEffectEvent((error: unknown) => {
    setLoadError(toUserFacingError(error, t("settings.costRates.loadFailed")));
  });
  useEffect(() => {
    if (loadError) return;
    let cancelled = false;
    setRows(null);
    setFieldError(null);
    api
      .get<CostRateDirectory>(path)
      .then((res) => {
        if (cancelled) return;
        setDirectory(res);
        setRows(rateRows(res.rates));
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        onLoadError(err);
      });
    return () => {
      cancelled = true;
    };
  }, [loadError, path]);

  if (loadError) {
    return (
      <Card data-testid="cost-rates-form">
        {heading}
        <CardContent>
          <div className="text-sm text-status-failed" data-testid="cost-rates-load-error">
            {loadError}
          </div>
          <Button className="mt-3" variant="outline" onClick={() => setLoadError(null)}>
            {t("common.retry")}
          </Button>
        </CardContent>
      </Card>
    );
  }

  if (!directory || rows === null) {
    return (
      <Card data-testid="cost-rates-form">
        {heading}
        <CardContent>
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            {t("common.loading", { defaultValue: "Loading…" })}
          </div>
        </CardContent>
      </Card>
    );
  }

  const clusterLabel = (id: string) => {
    const cluster = directory?.clusters.find((item) => item.id === id);
    return cluster
      ? `${cluster.organizationName} – ${cluster.zoneName} – ${cluster.clusterName}`
      : id;
  };

  function updateRow(idx: number, patch: Partial<RateRow>) {
    setFieldError(null);
    setRows((prev) =>
      prev ? prev.map((row, i) => (i === idx ? { ...row, ...patch } : row)) : prev,
    );
  }

  function addRow() {
    setRows((prev) =>
      prev ? [...prev, { id: crypto.randomUUID(), cluster: "", rate: "" }] : prev,
    );
  }

  function removeRow(idx: number) {
    setFieldError(null);
    setRows((prev) => (prev ? prev.filter((_, i) => i !== idx) : prev));
  }

  async function onSave(e: FormEvent) {
    e.preventDefault();
    if (!rows || !directory || saving || mobileReadOnly) return;

    function invalid(id: string, message: string) {
      setFieldError({ id, message });
      document.getElementById(id)?.focus();
    }
    setFieldError(null);
    const costRates: Record<string, number> = {};
    for (const row of rows) {
      const cluster = row.cluster.trim();
      if (!directory.clusters.some((item) => item.id === cluster)) {
        invalid(
          `cluster-${row.id}`,
          t("settings.costRates.errorEmptyCluster", {
            defaultValue: "Cluster name cannot be empty",
          }),
        );
        return;
      }
      if (cluster in costRates) {
        invalid(
          `cluster-${row.id}`,
          t("settings.costRates.errorDuplicateCluster", {
            defaultValue: "Duplicate cluster name: {{cluster}}",
            cluster: clusterLabel(cluster),
          }),
        );
        return;
      }
      const rate = Number(row.rate);
      if (!row.rate.trim() || !Number.isFinite(rate) || rate < 0) {
        invalid(
          `rate-${row.id}`,
          t("settings.costRates.errorInvalidRate", {
            defaultValue: "Enter a rate of zero or more.",
          }),
        );
        return;
      }
      costRates[cluster] = rate;
    }

    setSaving(true);
    try {
      const res = await api.put<CostRateDirectory>(
        path,
        costRates,
        organizationId ? { organizationId, authRevision: getAuthState().revision } : undefined,
      );
      setDirectory(res);
      setRows(rateRows(res.rates));
      toast.success(t("settings.costRates.saved", { defaultValue: "Cost rates saved" }));
    } catch (err) {
      toast.error(
        toUserFacingError(
          err,
          t("settings.costRates.saveFailed", { defaultValue: "保存费率失败，请稍后重试。" }),
        ),
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card data-testid="cost-rates-form">
      {heading}
      <CardContent className="space-y-4">
        <UnsavedChangesDialog
          title={t("settings.costRates.title")}
          changed={() => saving || ratesChanged(rows, directory.rates)}
          saving={saving}
        />
        <p className="text-sm text-muted-foreground">
          {t(
            organizationId
              ? "settings.costRates.providerDescription"
              : "settings.costRates.description",
          )}
        </p>
        {directory && Object.keys(directory.legacyRates).length > 0 && (
          <details className="text-sm text-muted-foreground">
            <summary className="cursor-pointer">{t("settings.costRates.legacyRates")}</summary>
            <dl className="divide-y divide-border">
              {Object.entries(directory.legacyRates).map(([label, rate]) => (
                <div className="flex justify-between gap-2 py-1" key={label}>
                  <dt>{label}</dt>
                  <dd>{rate}</dd>
                </div>
              ))}
            </dl>
          </details>
        )}
        <form
          aria-label={t("settings.costRates.title")}
          className="min-w-0 space-y-3"
          onSubmit={onSave}
        >
          {mobileReadOnly && (
            <p className="text-sm text-muted-foreground">{t("settings.desktopManage")}</p>
          )}
          <fieldset disabled={saving || mobileReadOnly} className="min-w-0 space-y-3">
            {rows.length === 0 ? (
              <p className="text-sm text-muted-foreground" data-testid="cost-rates-empty">
                {t("settings.costRates.empty", {
                  defaultValue: "No cluster rates configured yet.",
                })}
              </p>
            ) : null}
            {rows.map((row, idx) => (
              <div
                key={row.id}
                data-testid={`cost-rates-row-${idx}`}
                className="grid min-w-0 items-start gap-2 sm:grid-cols-[minmax(0,1fr)_13rem]"
              >
                {mobileReadOnly && row.cluster ? (
                  <div className="col-span-full text-sm [overflow-wrap:anywhere]">
                    {clusterLabel(row.cluster)}
                  </div>
                ) : (
                  <div className="kq-form-field col-span-full sm:col-auto">
                    <label
                      htmlFor={`cluster-${row.id}`}
                      className={idx > 0 ? "sm:sr-only" : undefined}
                    >
                      {t("settings.costRates.clusterPlaceholder")}
                    </label>
                    <ResourceSelectField
                      id={`cluster-${row.id}`}
                      aria-invalid={fieldError?.id === `cluster-${row.id}`}
                      aria-describedby={
                        fieldError?.id === `cluster-${row.id}` ? "cost-rate-error" : undefined
                      }
                      resourceType="clusters"
                      data-testid={`cost-rates-cluster-${idx}`}
                      aria-label={t("settings.costRates.clusterPlaceholder")}
                      value={row.cluster}
                      onChange={(event) => updateRow(idx, { cluster: event.target.value })}
                      wrapLabel
                      disabled={saving || mobileReadOnly}
                    >
                      <option value="">{t("settings.costRates.clusterPlaceholder")}</option>
                      {row.cluster &&
                        !directory?.clusters.some((item) => item.id === row.cluster) && (
                          <option value={row.cluster}>
                            {t("settings.costRates.unavailableCluster", { id: row.cluster })}
                          </option>
                        )}
                      {directory?.clusters.map(({ id }) => (
                        <option
                          key={id}
                          value={id}
                          disabled={
                            row.cluster !== id && rows.some((entry) => entry.cluster === id)
                          }
                        >
                          {clusterLabel(id)}
                        </option>
                      ))}
                    </ResourceSelectField>
                    {fieldError?.id === `cluster-${row.id}` && feedback}
                  </div>
                )}
                {mobileReadOnly ? (
                  <p className="col-span-full text-sm tabular-nums">
                    {t("settings.costRates.rateLabel")}　{row.rate}
                  </p>
                ) : (
                  <div className="kq-form-field">
                    <label
                      htmlFor={`rate-${row.id}`}
                      className={idx > 0 ? "sm:sr-only" : undefined}
                    >
                      {t("settings.costRates.rateLabel")}
                    </label>
                    <div className="flex items-start gap-2">
                      <Input
                        id={`rate-${row.id}`}
                        aria-invalid={fieldError?.id === `rate-${row.id}`}
                        aria-describedby={
                          fieldError?.id === `rate-${row.id}` ? "cost-rate-error" : undefined
                        }
                        data-testid={`cost-rates-rate-${idx}`}
                        aria-label={t("settings.costRates.rateLabel")}
                        type="text"
                        inputMode="decimal"
                        value={row.rate}
                        onChange={(e) => updateRow(idx, { rate: e.target.value })}
                        placeholder={t("settings.costRates.ratePlaceholder", {
                          defaultValue: "0.00",
                        })}
                        className="min-w-0 w-full tabular-nums"
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        data-testid={`cost-rates-remove-${idx}`}
                        onClick={() => removeRow(idx)}
                        aria-label={t("common.remove", { defaultValue: "Remove" })}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                    {fieldError?.id === `rate-${row.id}` && feedback}
                  </div>
                )}
              </div>
            ))}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="cost-rates-add"
                disabled={
                  !directory?.clusters.some(({ id }) => !rows.some((row) => row.cluster === id)) ||
                  rows.some((row) => !row.cluster)
                }
                onClick={addRow}
              >
                <Plus className="h-3.5 w-3.5" />
                {t("settings.costRates.addRow", { defaultValue: "Add cluster" })}
              </Button>
              {directory?.clusters.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  {t("settings.costRates.noClusters")}{" "}
                  <a
                    href={organizationId ? "/cp/interconnect#clusters" : "/interconnect#clusters"}
                    className="text-brand underline"
                  >
                    {t("settings.costRates.openClusters")}
                  </a>
                </p>
              )}
              <Button type="submit" size="sm" data-testid="cost-rates-save" disabled={saving}>
                {saving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                {t("settings.costRates.save", { defaultValue: "Save" })}
              </Button>
            </div>
          </fieldset>
        </form>
      </CardContent>
    </Card>
  );
}
