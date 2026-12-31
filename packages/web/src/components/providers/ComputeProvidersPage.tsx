import {
  type ComputeProvider,
  type ComputeProviderDirectory,
  ComputeProviderInputSchema,
  ProviderProfileSchema,
} from "@kuintessence/shared/browser";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useActiveOrganizationId } from "../../lib/active-organization";
import { api } from "../../lib/api-client";
import { getAuthState } from "../../lib/auth";
import { usePlatformCapability } from "../../lib/platform-capabilities";
import { useCompactLayout } from "../../lib/use-compact-layout";
import { useMobileMutationBlocked } from "../../lib/use-mobile-mutation-blocked";
import { toUserFacingError } from "../../lib/user-facing-error";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { Input, Textarea } from "../ui/input";
import { PageHeader, PageShell } from "../ui/page";
import { PaginationControls } from "../ui/pagination-controls";
import { RefreshButton } from "../ui/refresh-button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";

const fields = ["description", "contactName", "phone", "email", "website", "address"] as const;
type Mode = "provider" | "operator";
export function ComputeProvidersPage({ mode }: { mode: Mode }) {
  const { t } = useTranslation();
  const orgId = useActiveOrganizationId();
  const access = usePlatformCapability(
    mode === "provider" ? "workspace.provider.view" : "workspace.platform.view",
  );
  if (!access.ready) return null;
  if (access.error)
    return (
      <div role="alert">
        {toUserFacingError(access.error, t("providers.loadFailed"))}
        <Button onClick={access.retry}>{t("providers.retry")}</Button>
      </div>
    );
  if (!access.allowed) return <p>{t("providers.denied")}</p>;
  return (
    <Directory key={`${mode}:${orgId}:${getAuthState().revision}`} mode={mode} orgId={orgId} />
  );
}
function Directory({ mode, orgId }: { mode: Mode; orgId: string | null }) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string | null>(null);
  const providerTrigger = useRef<HTMLButtonElement | null>(null);
  const [editing, setEditing] = useState(false);
  const endpoint = `/compute-providers/${mode}`;
  const [measure, compactRows] = useCompactLayout(704);
  const mobileReadOnly = useMobileMutationBlocked(`${endpoint}/organizations`);
  const query = useQuery({
    queryKey: ["compute-providers", mode, orgId, getAuthState().revision, search, page],
    queryFn: () =>
      api.get<ComputeProviderDirectory>(
        `${endpoint}/list?search=${encodeURIComponent(search)}&page=${page}`,
      ),
    refetchInterval: 15_000,
  });
  const data = query.data;
  const canEdit = data?.canManage === true && !mobileReadOnly;
  const item = data?.items.find((p) => p.id === selected);
  useEffect(() => {
    if (query.error || !canEdit) setEditing(false);
    if (query.error) setSelected(null);
  }, [query.error, canEdit]);
  function openProvider(id: string, edit = false) {
    const active = document.activeElement;
    providerTrigger.current = active instanceof HTMLButtonElement ? active : null;
    setSelected(id);
    setEditing(edit);
  }
  async function refresh() {
    await Promise.all([
      client.invalidateQueries({ queryKey: ["compute-providers"] }),
      client.invalidateQueries({ queryKey: ["me", "active-organization"] }),
      client.invalidateQueries({ queryKey: ["interconnect"] }),
      client.invalidateQueries({ queryKey: ["admin", "authz"] }),
    ]);
  }
  function countLink(provider: ComputeProvider, kind: "centers" | "agents" | "members") {
    const links = {
      centers: {
        href: `${mode === "operator" ? "/interconnect" : "/cp/interconnect"}?organizationId=${encodeURIComponent(provider.id)}#availability-zones`,
        count: provider.centerCount,
        label: "providers.viewCenters",
      },
      agents: {
        href: `${mode === "operator" ? "/operations" : "/cp/agents"}?organizationId=${encodeURIComponent(provider.id)}${mode === "operator" ? "#clusters" : ""}`,
        count: provider.agentCount,
        label: "providers.viewAgents",
      },
      members: {
        href: `${mode === "operator" ? "/operations" : "/cp/users"}?organizationId=${encodeURIComponent(provider.id)}${mode === "operator" ? "#users" : ""}`,
        count: provider.memberCount,
        label: "providers.viewMembers",
      },
    } as const;
    const { href, count, label } = links[kind];
    return (
      <a
        className="text-brand underline underline-offset-4"
        href={href}
        aria-label={t(label, { name: provider.name, count })}
      >
        {count}
      </a>
    );
  }
  const title = t(mode === "operator" ? "providers.title" : "providers.selfTitle");
  return (
    <PageShell data-testid="compute-providers-page">
      <PageHeader
        title={title}
        actions={
          mode === "operator" && canEdit && !query.error ? (
            <Button
              onClick={() => {
                setSelected(null);
                setEditing(true);
              }}
            >
              {t("providers.create")}
            </Button>
          ) : null
        }
      />
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <form
          className="flex min-w-0 max-w-lg flex-1 gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            setSearch(String(new FormData(event.currentTarget).get("search") ?? "").trim());
            setPage(1);
            setSelected(null);
            setEditing(false);
          }}
        >
          <Input
            name="search"
            type="search"
            aria-label={t("providers.search")}
            placeholder={t("providers.search")}
            maxLength={255}
            className="min-w-0 flex-1"
          />
          <Button type="submit" variant="outline">
            {t("providers.searchButton")}
          </Button>
        </form>
        <RefreshButton
          variant="outline"
          onClick={() => query.refetch()}
          label={t("providers.refresh")}
        ></RefreshButton>
      </div>
      {data?.canManage && mobileReadOnly && (
        <p className="text-sm text-muted-foreground">{t("providers.desktopEdit")}</p>
      )}
      {query.error ? (
        <div role="alert" className="space-y-2">
          <p>{toUserFacingError(query.error, t("providers.loadFailed"))}</p>
          <Button onClick={() => query.refetch()}>{t("providers.retry")}</Button>
        </div>
      ) : !data ? (
        <p role="status">{t("providers.loading")}</p>
      ) : (
        <>
          <div ref={measure} className="min-w-0 overflow-x-auto">
            {compactRows ? (
              <ul className="divide-y divide-border">
                {data.items.map((provider) => (
                  <li key={provider.id} className="space-y-2 py-3 first:pt-0">
                    <div className="flex items-start justify-between gap-3">
                      <button
                        type="button"
                        className="min-w-0 text-left font-medium text-brand [overflow-wrap:anywhere] hover:underline"
                        title={provider.name}
                        onClick={() => openProvider(provider.id)}
                      >
                        {provider.name}
                      </button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => openProvider(provider.id, canEdit)}
                      >
                        {t(canEdit ? "providers.edit" : "providers.view")}
                      </Button>
                    </div>
                    <dl className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
                      {(
                        [
                          ["contactName", provider.profile.contactName || "—"],
                          ["centers", countLink(provider, "centers")],
                          ["agents", countLink(provider, "agents")],
                          ["members", countLink(provider, "members")],
                        ] as const
                      ).map(([key, value]) => (
                        <div key={key} className="min-w-0">
                          <dt className="text-xs text-muted-foreground">{t(`providers.${key}`)}</dt>
                          <dd className="tabular-nums [overflow-wrap:anywhere]">{value}</dd>
                        </div>
                      ))}
                    </dl>
                  </li>
                ))}
              </ul>
            ) : (
              <Table className="w-full text-left text-sm">
                <TableHeader className="border-b border-border ">
                  <TableRow>
                    {["name", "contactName", "centers", "agents", "members", "actions"].map(
                      (key) => (
                        <TableHead key={key} className="whitespace-nowrap px-4 py-3 font-medium">
                          {t(`providers.${key}`)}
                        </TableHead>
                      ),
                    )}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.items.map((provider) => (
                    <TableRow key={provider.id} className="border-b border-border ">
                      <TableCell className="min-w-44 px-4 py-3">
                        <button
                          type="button"
                          className="min-w-0 text-left font-medium text-brand [overflow-wrap:anywhere] hover:underline"
                          title={provider.name}
                          onClick={() => openProvider(provider.id)}
                        >
                          {provider.name}
                        </button>
                      </TableCell>
                      <TableCell className="px-4 py-3">
                        {provider.profile.contactName || "—"}
                      </TableCell>
                      <TableCell className="px-4 py-3 tabular-nums">
                        {countLink(provider, "centers")}
                      </TableCell>
                      <TableCell className="px-4 py-3 tabular-nums">
                        {countLink(provider, "agents")}
                      </TableCell>
                      <TableCell className="px-4 py-3 tabular-nums">
                        {countLink(provider, "members")}
                      </TableCell>
                      <TableCell className="px-4 py-3">
                        <Button
                          className="-ms-3"
                          variant="ghost"
                          size="sm"
                          onClick={() => openProvider(provider.id, canEdit)}
                        >
                          {t(canEdit ? "providers.edit" : "providers.view")}
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            {!data.items.length && (
              <p className="p-8 text-center text-muted-foreground">{t("providers.empty")}</p>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span>{t("providers.total", { count: data.total })}</span>
            <PaginationControls
              previous={{
                disabled: page === 1,
                onClick: () => {
                  setPage(page - 1);
                  setSelected(null);
                },
                children: t("providers.previous"),
              }}
              next={{
                disabled: page * 20 >= data.total,
                onClick: () => {
                  setPage(page + 1);
                  setSelected(null);
                },
                children: t("providers.next"),
              }}
            >
              <span>{page}</span>
            </PaginationControls>
          </div>
          {item && !editing && (
            <Dialog
              open
              onOpenChange={(open) => {
                if (!open) setSelected(null);
              }}
            >
              <DialogContent aria-describedby={undefined}>
                <DialogHeader>
                  <DialogTitle>{item.name}</DialogTitle>
                </DialogHeader>
                <DialogBody>
                  <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-3 text-sm [overflow-wrap:anywhere]">
                    {fields.map((key) => (
                      <div key={key} className="contents">
                        <dt className="text-muted-foreground">{t(`providers.${key}`)}</dt>
                        <dd className="min-w-0 whitespace-pre-wrap break-words">
                          {item.profile[key] || "—"}
                        </dd>
                      </div>
                    ))}
                    <dt className="text-muted-foreground">{t("providers.updatedAt")}</dt>
                    <dd>{new Date(item.updatedAt).toLocaleString(i18n?.language)}</dd>
                  </dl>
                </DialogBody>
                {canEdit && (
                  <DialogFooter>
                    <Button onClick={() => setEditing(true)}>{t("providers.edit")}</Button>
                  </DialogFooter>
                )}
              </DialogContent>
            </Dialog>
          )}
          {editing && canEdit && (item || (mode === "operator" && !selected)) && (
            <ProviderEditor
              key={item?.id ?? "new"}
              item={item}
              allowDelete={mode === "operator"}
              endpoint={endpoint}
              onCloseAutoFocus={() => {
                if (item) providerTrigger.current?.focus({ preventScroll: true });
              }}
              onClose={() => {
                setEditing(false);
                setSelected(null);
              }}
              onSaved={refresh}
            />
          )}
        </>
      )}
    </PageShell>
  );
}
function ProviderEditor({
  item,
  allowDelete,
  endpoint,
  onCloseAutoFocus,
  onClose,
  onSaved,
}: {
  item?: ComputeProvider;
  allowDelete: boolean;
  endpoint: string;
  onCloseAutoFocus: () => void;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const id = useId();
  const submissionPending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  function requestClose() {
    if (submissionPending.current) return;
    if (!dirty || window.confirm(t("common.discardConfirm"))) onClose();
  }
  const [error, setError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const defaults = item?.profile ?? ProviderProfileSchema.parse({});
  async function remove() {
    if (submissionPending.current) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    submissionPending.current = true;
    setBusy(true);
    setError("");
    try {
      await api.delete(`${endpoint}/organizations/${item?.id}`);
      await onSaved();
      onClose();
    } catch (e) {
      setError(
        e && typeof e === "object" && "status" in e && e.status === 409
          ? t("providers.inUse")
          : toUserFacingError(e, t("providers.deleteFailed")),
      );
    } finally {
      submissionPending.current = false;
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) requestClose();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        onCloseAutoFocus={onCloseAutoFocus}
        dismissible={!busy}
        dirty={dirty}
        outsideDismissPolicy="never"
      >
        <DialogHeader>
          <DialogTitle>{t(item ? "providers.edit" : "providers.create")}</DialogTitle>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-col overflow-hidden"
          onChangeCapture={() => setDirty(true)}
          onSubmit={async (event) => {
            event.preventDefault();
            if (submissionPending.current) return;
            const form = new FormData(event.currentTarget);
            const parsed = ComputeProviderInputSchema.safeParse({
              name: form.get("name"),
              profile: Object.fromEntries(
                fields.map((key) => [key, String(form.get(key) ?? "").trim()]),
              ),
            });
            if (!parsed.success) {
              setError(
                t("providers.invalidFields", {
                  fields: [
                    ...new Set(
                      parsed.error.issues.map((issue) =>
                        t(`providers.${String(issue.path.at(-1) ?? "name")}`),
                      ),
                    ),
                  ].join(", "),
                }),
              );
              return;
            }
            submissionPending.current = true;
            setBusy(true);
            setError("");
            try {
              if (item) await api.put(`${endpoint}/organizations/${item.id}`, parsed.data);
              else await api.post(`${endpoint}/organizations`, parsed.data);
              await onSaved();
              onClose();
            } catch (e) {
              setError(toUserFacingError(e, t("providers.saveFailed")));
            } finally {
              submissionPending.current = false;
              setBusy(false);
            }
          }}
        >
          <DialogBody>
            <div className="kq-field-grid sm:grid-cols-2">
              <div className="kq-form-field col-span-full">
                <label htmlFor={`${id}-name`}>{t("providers.name")}</label>
                <Input
                  id={`${id}-name`}
                  name="name"
                  required
                  maxLength={255}
                  defaultValue={item?.name ?? ""}
                  disabled={busy}
                />
              </div>
              {fields.map((key) => (
                <div
                  key={key}
                  className={
                    key === "description" || key === "address"
                      ? "kq-form-field col-span-full"
                      : "kq-form-field"
                  }
                >
                  <label htmlFor={`${id}-${key}`}>{t(`providers.${key}`)}</label>
                  {key === "description" ? (
                    <Textarea
                      id={`${id}-${key}`}
                      name={key}
                      rows={3}
                      maxLength={2000}
                      defaultValue={defaults[key]}
                      disabled={busy}
                      className="w-full"
                    />
                  ) : (
                    <Input
                      id={`${id}-${key}`}
                      name={key}
                      type={key === "email" ? "email" : key === "website" ? "url" : "text"}
                      maxLength={
                        { contactName: 120, email: 254, phone: 80, address: 500, website: 2048 }[
                          key
                        ]
                      }
                      defaultValue={defaults[key]}
                      disabled={busy}
                    />
                  )}
                </div>
              ))}
            </div>
          </DialogBody>
          <DialogFooter>
            {confirmDelete && (
              <p
                role="status"
                className="w-full text-sm text-status-failed [overflow-wrap:anywhere]"
              >
                {t("providers.deleteWarning", { name: item?.name })}
              </p>
            )}
            {error && (
              <p
                role="alert"
                className="w-full text-sm text-status-failed [overflow-wrap:anywhere]"
              >
                {error}
              </p>
            )}
            {item && allowDelete && (
              <Button type="button" variant="destructive" disabled={busy} onClick={remove}>
                {t(confirmDelete ? "providers.confirmDelete" : "providers.delete")}
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              className="ml-auto"
              disabled={busy}
              onClick={requestClose}
            >
              {t("providers.cancel")}
            </Button>
            <Button type="submit" disabled={busy}>
              {t(busy ? "providers.saving" : "providers.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
