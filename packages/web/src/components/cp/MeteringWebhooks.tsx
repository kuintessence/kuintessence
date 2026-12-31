import { Loader2, Plus, Trash2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  type CreateWebhookInput,
  useCreateWebhook,
  useDeleteWebhook,
  useMeteringWebhooks,
} from "../../lib/use-metering-webhooks";
import { toUserFacingError } from "../../lib/user-facing-error";
import { Button } from "../ui/button";
import { Card, CardContent, CardHeader } from "../ui/card";
import { Input } from "../ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { UnsavedChangesDialog } from "../ui/unsaved-changes-dialog";

const MIN_SECRET_LENGTH = 8;

/**
 * CP metering webhook-subscriber management: list / create / delete external
 * billing endpoints that receive `usage.daily` / `usage.monthly` summaries.
 * Rendered at the bottom of the metering page, independent of usage rows.
 */
export function MeteringWebhooks({ organizationId = null }: { organizationId?: string | null }) {
  const { t } = useTranslation();
  const list = useMeteringWebhooks(organizationId);
  const create = useCreateWebhook();
  const remove = useDeleteWebhook();

  const [url, setUrl] = useState("");
  const [secret, setSecret] = useState("");
  const [daily, setDaily] = useState(false);
  const [monthly, setMonthly] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const createDisabled = Boolean(list.error) || create.isPending;

  function resetForm() {
    setUrl("");
    setSecret("");
    setDaily(false);
    setMonthly(false);
    setEnabled(true);
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (createDisabled) return;
    const trimmedUrl = url.trim();
    if (trimmedUrl.length === 0) {
      toast.error(t("cp.metering.webhooks.invalidUrl"));
      return;
    }
    if (secret.length < MIN_SECRET_LENGTH) {
      toast.error(t("cp.metering.webhooks.invalidSecret"));
      return;
    }
    const events: string[] = [];
    if (daily) events.push("usage.daily");
    if (monthly) events.push("usage.monthly");
    if (events.length === 0) {
      toast.error(t("cp.metering.webhooks.invalidEvents"));
      return;
    }
    const input: CreateWebhookInput = { url: trimmedUrl, secret, events, enabled };
    create.mutate(input, {
      onSuccess: () => {
        toast.success(t("cp.metering.webhooks.created"));
        resetForm();
      },
      onError: (err: unknown) => {
        toast.error(toUserFacingError(err, t("cp.metering.webhooks.createFailed")));
      },
    });
  }

  function onDelete(id: string) {
    remove.mutate(id, {
      onSuccess: () => {
        toast.success(t("cp.metering.webhooks.deleted"));
      },
      onError: (err: unknown) => {
        toast.error(toUserFacingError(err, t("cp.metering.webhooks.createFailed")));
      },
    });
  }

  const items = list.data ?? [];

  return (
    <Card data-testid="metering-webhooks">
      <CardHeader>
        <h2
          className="kq-section-title text-base font-semibold"
          data-flow-target="g10.n4"
          tabIndex={-1}
        >
          {t("cp.metering.webhooks.title")}
        </h2>
        <p className="text-sm text-muted-foreground">{t("cp.metering.webhooks.subtitle")}</p>
      </CardHeader>
      <CardContent className="space-y-4">
        <UnsavedChangesDialog
          title={t("cp.metering.webhooks.title")}
          changed={() =>
            create.isPending || !!url.trim() || !!secret || daily || monthly || !enabled
          }
          saving={create.isPending}
        />
        {list.error ? (
          <div className="text-sm text-status-failed" data-testid="webhooks-error">
            {toUserFacingError(list.error, t("cp.metering.webhooks.loadFailed"))}
          </div>
        ) : list.isPaused ? (
          <p role="status">{t("cp.metering.paused")}</p>
        ) : list.isLoading || !list.isFetchedAfterMount ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            {t("cp.metering.loading")}
          </div>
        ) : items.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="webhooks-empty">
            {t("cp.metering.webhooks.empty")}
          </p>
        ) : (
          <div
            className="overflow-x-auto overscroll-x-contain border-border"
            data-testid="webhook-table-scroll"
          >
            <Table className="min-w-[52rem] w-full text-sm" data-testid="webhook-table">
              <TableHeader className=" text-left text-xs uppercase tracking-wide text-muted-foreground">
                <TableRow>
                  <TableHead className="px-3 py-2 font-medium">
                    {t("cp.metering.webhooks.col.url")}
                  </TableHead>
                  <TableHead className="px-3 py-2 font-medium">
                    {t("cp.metering.webhooks.col.events")}
                  </TableHead>
                  <TableHead className="px-3 py-2 font-medium">
                    {t("cp.metering.webhooks.col.enabled")}
                  </TableHead>
                  <TableHead className="px-3 py-2 font-medium text-right">
                    {t("cp.metering.webhooks.col.failures")}
                  </TableHead>
                  <TableHead className="px-3 py-2 font-medium text-right">
                    {t("cp.metering.webhooks.col.actions")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((w, i) => (
                  <TableRow
                    key={w.id}
                    data-testid={`webhook-row-${i}`}
                    className=" border-border last:border-b-0"
                  >
                    <TableCell className="px-3 py-2 font-mono text-xs">{w.url}</TableCell>
                    <TableCell className="px-3 py-2 text-xs">{w.events.join(", ")}</TableCell>
                    <TableCell className="px-3 py-2 text-xs">
                      {w.enabled ? t("cp.metering.webhooks.yes") : t("cp.metering.webhooks.no")}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right font-mono text-xs tabular-nums">
                      {w.failures}
                    </TableCell>
                    <TableCell className="px-3 py-2 text-right">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        data-testid={`webhook-delete-${i}`}
                        onClick={() => onDelete(w.id)}
                        disabled={remove.isPending}
                        aria-label={t("cp.metering.webhooks.delete")}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}

        <form className="@container space-y-4" onSubmit={onSubmit}>
          <div className="kq-field-grid @min-[34rem]:grid-cols-2">
            <div className="kq-form-field">
              <label htmlFor="webhook-url">{t("cp.metering.webhooks.urlLabel")}</label>
              <Input
                id="webhook-url"
                data-testid="webhook-url"
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://billing.example/hook"
                disabled={createDisabled}
              />
            </div>
            <div className="kq-form-field">
              <label htmlFor="webhook-secret">{t("cp.metering.webhooks.secretLabel")}</label>
              <Input
                id="webhook-secret"
                aria-describedby="webhook-secret-hint"
                data-testid="webhook-secret"
                type="password"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                disabled={createDisabled}
              />
              <p id="webhook-secret-hint" className="text-xs text-muted-foreground">
                {t("cp.metering.webhooks.secretHint")}
              </p>
            </div>
          </div>
          <fieldset className="flex flex-wrap gap-x-5 gap-y-1">
            <legend className="mb-1 text-sm font-medium">
              {t("cp.metering.webhooks.eventsLabel")}
            </legend>
            <label className="flex min-h-9 items-center gap-2 text-sm max-sm:min-h-11">
              <input
                type="checkbox"
                data-testid="webhook-event-daily"
                checked={daily}
                onChange={(e) => setDaily(e.target.checked)}
                disabled={createDisabled}
              />
              usage.daily
            </label>
            <label className="flex min-h-9 items-center gap-2 text-sm max-sm:min-h-11">
              <input
                type="checkbox"
                data-testid="webhook-event-monthly"
                checked={monthly}
                onChange={(e) => setMonthly(e.target.checked)}
                disabled={createDisabled}
              />
              usage.monthly
            </label>
          </fieldset>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <label className="flex min-h-9 items-center gap-2 text-sm max-sm:min-h-11">
              <input
                type="checkbox"
                data-testid="webhook-enabled"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                disabled={createDisabled}
              />
              {t("cp.metering.webhooks.enabledLabel")}
            </label>
            <Button type="submit" data-testid="webhook-add" disabled={createDisabled}>
              {create.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Plus className="h-3.5 w-3.5" />
              )}
              {create.isPending ? t("cp.metering.webhooks.adding") : t("cp.metering.webhooks.add")}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
