import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  ArrowRight,
  Bell,
  Database,
  Folder,
  GitBranch,
  KeyRound,
  ListTodo,
  MailCheck,
} from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { api } from "../../lib/api-client";
import { Button } from "../ui/button";
import { FormField } from "../ui/form-field";
import { Input } from "../ui/input";
import { PaginationControls } from "../ui/pagination-controls";
import { RefreshButton } from "../ui/refresh-button";
import { UnsavedChangesDialog } from "../ui/unsaved-changes-dialog";

interface Preferences {
  emailAvailable: boolean;
  emailEnabled: boolean;
  webhookUrl: string | null;
}
interface Item {
  id: string;
  kind: string;
  subjectId: string | null;
  jobName?: string;
  message: string;
  readAt: string | null;
  createdAt: string;
}

function DeliverySettings({ account }: { account: string }) {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const queryKey = ["notifications", account, "preferences"];
  const prefs = useQuery({
    queryKey,
    queryFn: () => api.get<Preferences>("/notifications/preferences"),
  });
  const [secret, setSecret] = useState("");
  const [email, setEmail] = useState<boolean>();
  const [url, setUrl] = useState<string>();
  const address = url ?? prefs.data?.webhookUrl ?? "";
  const save = useMutation({
    mutationFn: () =>
      api.put<Preferences>("/notifications/preferences", {
        emailEnabled: email ?? prefs.data?.emailEnabled ?? false,
        webhookUrl: address.trim() || null,
        ...(address.trim() && secret ? { webhookSecret: secret } : {}),
      }),
    onSuccess: (value) => {
      setSecret("");
      setEmail(undefined);
      setUrl(undefined);
      cache.setQueryData(queryKey, value);
    },
  });
  if (!prefs.data) {
    if (prefs.isError)
      return (
        <p role="alert">
          {t("notifications.loadDeliveryFailed")}{" "}
          <Button variant="outline" onClick={() => void prefs.refetch()}>
            {t("common.retry")}
          </Button>
        </p>
      );
    return <p role="status">{t("common.loading")}</p>;
  }
  const needsSecret = Boolean(address.trim()) && address.trim() !== prefs.data.webhookUrl;
  return (
    <form
      onChange={() => save.reset()}
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <UnsavedChangesDialog
        title={t("notifications.delivery")}
        changed={() =>
          save.isPending ||
          !!secret ||
          (email !== undefined && email !== prefs.data.emailEnabled) ||
          address.trim() !== (prefs.data.webhookUrl ?? "")
        }
        saving={save.isPending}
      />
      <fieldset className="max-w-xl space-y-4 pt-4" disabled={save.isPending}>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={email ?? prefs.data.emailEnabled}
            disabled={!prefs.data.emailAvailable && !prefs.data.emailEnabled}
            onChange={(event) => setEmail(event.target.checked)}
          />
          {t("notifications.email")}
          {!prefs.data.emailAvailable && (
            <span className="text-muted-foreground">{t("notifications.mailUnavailable")}</span>
          )}
        </label>
        <FormField label={t("notifications.webhook")} description={t("notifications.addressHint")}>
          {(props) => (
            <Input
              {...props}
              type="url"
              autoComplete="off"
              pattern="https://.+"
              maxLength={2048}
              value={address}
              onChange={(event) => {
                setUrl(event.target.value);
                setSecret("");
              }}
            />
          )}
        </FormField>
        {address.trim() && (
          <FormField
            label={t("notifications.secret")}
            description={t(needsSecret ? "notifications.newSecret" : "notifications.keepSecret")}
          >
            {(props) => (
              <Input
                {...props}
                type="password"
                autoComplete="new-password"
                minLength={16}
                maxLength={256}
                required={needsSecret}
                value={secret}
                onChange={(event) => setSecret(event.target.value)}
              />
            )}
          </FormField>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit">{t("common.save")}</Button>
          {save.isError && (
            <p role="alert" className="text-sm text-status-failed">
              {t("notifications.failed")}
            </p>
          )}
          {save.isSuccess && (
            <p role="status" className="text-sm">
              {t("notifications.saved")}
            </p>
          )}
        </div>
      </fieldset>
    </form>
  );
}

const eventIcons: Record<string, typeof Bell> = {
  "cloud-quota": Folder,
  "execution-account": KeyRound,
  job: ListTodo,
  workflow: GitBranch,
  "data-access": Database,
};

function NotificationItem({
  item,
  onRead,
  saving,
}: {
  item: Item;
  onRead: () => void;
  saving: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { subjectId, kind } = item;
  const [source = ""] = kind.split(".");
  const Icon = eventIcons[source] ?? Bell;
  const title = t(`notifications.events.${kind}`, {
    defaultValue: item.message,
    amount: item.message,
  });
  const detail = source === "workflow" || source === "execution-account" ? item.message : subjectId;
  const open = !item.readAt && !saving ? onRead : undefined;
  return (
    <li className="flex min-w-0 items-start gap-3 py-4">
      <div className="relative mt-0.5">
        <Icon
          className={item.readAt ? "size-5 text-muted-foreground" : "size-5 text-brand"}
          aria-hidden
        />
        {!item.readAt && (
          <span className="absolute -right-1 -top-1 size-2 rounded-full bg-brand ring-2 ring-background">
            <span className="sr-only">{t("notifications.unread")}</span>
          </span>
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-x-5 gap-y-2 sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
          <p className={item.readAt ? "font-medium" : "font-semibold"}>{title}</p>
          {source === "job" && item.jobName && (
            <p className="text-sm font-medium">{item.jobName}</p>
          )}
          {source !== "cloud-quota" && detail && detail !== title && (
            <p
              className={
                item.jobName ? "text-xs text-muted-foreground" : "whitespace-pre-wrap text-sm"
              }
            >
              {detail}
            </p>
          )}
          <time
            className="block text-xs tabular-nums text-muted-foreground"
            dateTime={item.createdAt}
          >
            {new Date(item.createdAt).toLocaleString(i18n.language)}
          </time>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {!item.readAt && (
            <Button variant="ghost" size="sm" disabled={saving} onClick={onRead}>
              <MailCheck aria-hidden />
              {t("notifications.read")}
            </Button>
          )}
          {subjectId && source === "cloud-quota" && (
            <Button variant="outline" size="sm" asChild>
              <Link to="/files" search={{ quotaRequest: subjectId }} onClick={open}>
                {t("notifications.viewRequest")}
                <ArrowRight aria-hidden />
              </Link>
            </Button>
          )}
          {subjectId && source === "execution-account" && (
            <Button variant="outline" size="sm" asChild>
              <Link to="/settings" hash="personal/execution-accounts" onClick={open}>
                {t("notifications.viewAccount")}
                <ArrowRight aria-hidden />
              </Link>
            </Button>
          )}
          {subjectId && source === "job" && (
            <Button variant="outline" size="sm" asChild>
              <Link to="/jobs/$jobId" params={{ jobId: subjectId }} onClick={open}>
                {t("notifications.viewJob")}
                <ArrowRight aria-hidden />
              </Link>
            </Button>
          )}
          {subjectId && source === "workflow" && (
            <Button variant="outline" size="sm" asChild>
              <Link to="/workflows/$runId" params={{ runId: subjectId }} onClick={open}>
                {t("notifications.viewRun")}
                <ArrowRight aria-hidden />
              </Link>
            </Button>
          )}
          {source === "data-access" && (
            <Button variant="outline" size="sm" asChild>
              <Link to="/data-market" onClick={open}>
                {t("nav.dataMarket")}
                <ArrowRight aria-hidden />
              </Link>
            </Button>
          )}
        </div>
      </div>
    </li>
  );
}

export function NotificationsPanel({ account }: { account: string }) {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const filters = useRef<HTMLInputElement>(null);
  const [offset, setOffset] = useState(0);
  const [unread, setUnread] = useState(false);
  const [configure, setConfigure] = useState(false);
  const list = useQuery({
    queryKey: ["notifications", account, "items", unread, offset],
    queryFn: () =>
      api.get<{ items: Item[]; hasNext: boolean }>(
        `/notifications?offset=${offset}&unread=${unread}`,
      ),
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: 30_000,
  });
  function refresh() {
    return cache.invalidateQueries({ queryKey: ["notifications", account] });
  }
  const read = useMutation({
    mutationFn: (id: string) => api.post(`/notifications/${id}/read`, {}),
    onSuccess: () => {
      if (unread && list.data?.items.length === 1 && !list.data.hasNext) {
        setOffset(Math.max(0, offset - 25));
      }
      return refresh();
    },
    onError: () => toast.error(t("notifications.readFailed")),
  });
  const items = list.data?.items ?? [];
  const emptyMessage = unread ? "notifications.noUnread" : "notifications.empty";
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
        <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm">
          <input
            ref={filters}
            type="checkbox"
            checked={unread}
            onChange={(event) => {
              setUnread(event.target.checked);
              setOffset(0);
            }}
          />
          {t("notifications.unreadOnly")}
        </label>
        <RefreshButton disabled={list.isFetching} onClick={() => void refresh()} />
      </div>
      {list.isError ? (
        <p role="alert" className="py-4">
          {t("notifications.loadFailed")}{" "}
          <Button variant="outline" onClick={() => void refresh()}>
            {t("common.retry")}
          </Button>
        </p>
      ) : list.isLoading ? (
        <p role="status" className="py-4">
          {t("common.loading")}
        </p>
      ) : items.length === 0 ? (
        <p role="status" className="border-t py-8 text-muted-foreground">
          {t(offset ? "notifications.end" : emptyMessage)}
        </p>
      ) : (
        <ul className="divide-y border-t">
          {items.map((item) => (
            <NotificationItem
              key={item.id}
              item={item}
              saving={read.isPending && read.variables === item.id}
              onRead={() => {
                if (document.activeElement instanceof HTMLButtonElement) {
                  const row = document.activeElement.closest("li");
                  const nextRow = row?.nextElementSibling ?? row?.previousElementSibling;
                  const action = unread
                    ? nextRow?.querySelector("button")
                    : row?.querySelector("a");
                  (action ?? filters.current)?.focus();
                }
                read.mutate(item.id);
              }}
            />
          ))}
        </ul>
      )}
      {(offset > 0 || list.data?.hasNext) && (
        <PaginationControls
          className="py-3"
          previous={{ disabled: offset === 0, onClick: () => setOffset(offset - 25) }}
          next={{ disabled: !list.data?.hasNext, onClick: () => setOffset(offset + 25) }}
        />
      )}
      <details
        className="border-t py-4"
        onToggle={(event) => setConfigure(event.currentTarget.open)}
      >
        <summary className="cursor-pointer font-medium">{t("notifications.delivery")}</summary>
        {configure && <DeliverySettings account={account} />}
      </details>
    </div>
  );
}
