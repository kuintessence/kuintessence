import type { ClusterFileRootCheckResponse } from "@kuintessence/shared/browser";
import {
  Activity,
  ExternalLink,
  FileKey2,
  FolderTree,
  ListFilter,
  Loader2,
  ShieldX,
  X,
} from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { api } from "../../lib/api-client";
import { getAuthState } from "../../lib/auth";
import type { CpAgentCert } from "../../lib/cp-client";
import {
  useCpAgentCerts,
  useCpAgentClusterFileRoots,
  useCpAgents,
  useRevokeCpAgentCert,
} from "../../lib/use-cp-agents";
import { useMobileMutationBlocked } from "../../lib/use-mobile-mutation-blocked";
import { useOrganizationName } from "../../lib/use-organization-name";
import { toUserFacingError } from "../../lib/user-facing-error";
import { AgentCertRevokeDialog } from "../agent/AgentCertRevokeDialog";
import { AgentUpdates } from "../agents/AgentUpdates";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { PageHeader } from "../ui/page";
import { RefreshButton } from "../ui/refresh-button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";

function statusVariant(status: string): "running" | "cancelled" | "failed" | "default" {
  const s = status.toLowerCase();
  if (s === "online" || s === "healthy") return "running";
  if (s === "offline" || s === "draining") return "cancelled";
  if (s === "sick" || s === "unhealthy") return "failed";
  return "default";
}

function readClusterFilter(embedded: boolean) {
  const status = new URLSearchParams(window.location.search).get("status");
  if (!embedded && (status === "healthy" || status === "sick" || status === "offline")) {
    return status;
  }
  return null;
}

export function CpAgentsTable({
  embedded = false,
  showQueueLinks = false,
  registrationHref,
}: {
  embedded?: boolean;
  showQueueLinks?: boolean;
  registrationHref?: string;
}) {
  const { t, i18n } = useTranslation();
  const q = useCpAgents();
  const registrationReadOnly = useMobileMutationBlocked("/cp/agent-registration-tokens");
  const organizationName = useOrganizationName();
  const agentList = useRef<HTMLDivElement>(null);
  const statusFilter = useRef<HTMLButtonElement>(null);
  const [alert, setAlert] = useState(() => readClusterFilter(embedded));
  useEffect(() => {
    const syncFilter = () => setAlert(readClusterFilter(embedded));
    window.addEventListener("popstate", syncFilter);
    return () => window.removeEventListener("popstate", syncFilter);
  }, [embedded]);
  useEffect(() => {
    if (alert && !window.location.hash && document.activeElement === document.body) {
      statusFilter.current?.focus();
    }
  }, [alert]);
  const items = (q.data ?? []).filter((agent) => {
    if (!alert) return true;
    const status = agent.status.toLowerCase();
    if (alert === "healthy") return status === "online" || status === "healthy";
    if (alert === "sick") return status === "unhealthy" || status === "sick";
    return status === "offline";
  });
  function clearFilter() {
    agentList.current?.querySelector("h1")?.focus();
    setAlert(null);
    const url = new URL(window.location.href);
    url.searchParams.delete("status");
    window.history.replaceState(window.history.state, "", url);
  }
  const [certAgentId, setCertAgentId] = useState<string | null>(null);
  const [rootsAgentId, setRootsAgentId] = useState<string | null>(null);

  useEffect(() => {
    if (!q.data || q.error) return;
    const anchor = window.location.hash.slice(1);
    const item = q.data.find(
      (agent) => anchor === `function-map-agent-${encodeURIComponent(agent.id)}`,
    );
    if (item)
      document.getElementById(`function-map-agent-${item.id}`)?.scrollIntoView({ block: "center" });
  }, [q.data, q.error]);

  useEffect(() => {
    if (!q.error) return;
    setCertAgentId(null);
    setRootsAgentId(null);
  }, [q.error]);

  const registration =
    !embedded && registrationHref && !registrationReadOnly ? (
      <Button asChild>
        <a href={registrationHref}>{t("cp.agents.register")}</a>
      </Button>
    ) : null;

  return (
    <div className="kq-agent-list space-y-5" data-testid="cp-agents-table" ref={agentList}>
      {embedded ? (
        <h2 className="kq-section-title text-base font-semibold">{t("cp.agents.title")}</h2>
      ) : (
        <PageHeader
          title={t("cp.agents.title")}
          flowTarget="g05.collection g05.n2"
          actions={q.data?.length ? registration : null}
        />
      )}
      {alert && (
        <Button
          ref={statusFilter}
          data-page-focus={!window.location.hash || undefined}
          type="button"
          variant="outline"
          onClick={clearFilter}
        >
          {t(`cp.common.agentStatus.${alert}`)}
          <X aria-label={t("interconnect.clearFilters")} />
        </Button>
      )}

      {q.error ? (
        <div role="alert" className=" p-3 text-sm" data-testid="cp-agents-error">
          {toUserFacingError(q.error, t("cp.dashboard.loadFailed"))}
          <RefreshButton
            variant="outline"
            className="ml-3"
            onClick={() => void q.refetch()}
            label={t("cp.common.refresh")}
          ></RefreshButton>
        </div>
      ) : null}

      {q.error ? null : q.isLoading ? (
        <div className="text-sm text-muted-foreground">{t("cp.common.loading")}</div>
      ) : items.length === 0 ? (
        <div
          className="flex min-h-40 flex-col items-center justify-center gap-3 text-center text-sm text-muted-foreground"
          data-testid="cp-agents-empty"
          role="status"
        >
          {alert && q.data?.length ? (
            <>
              <p className="text-base font-medium text-foreground">
                {t(
                  alert === "healthy"
                    ? "cp.agents.noHealthy"
                    : alert === "sick"
                      ? "cp.agents.noSick"
                      : "cp.agents.noOffline",
                )}
              </p>
              {q.dataUpdatedAt > 0 && (
                <span>
                  {t("cp.agents.checked", {
                    time: new Date(q.dataUpdatedAt).toLocaleTimeString(i18n?.language),
                  })}
                </span>
              )}
              <Button type="button" variant="outline" onClick={clearFilter}>
                {t("cp.agents.viewAll", { total: q.data.length })}
              </Button>
            </>
          ) : (
            <>
              <p className="text-base font-medium text-foreground">{t("cp.agents.empty")}</p>
              {registration}
              {!embedded && registrationHref && registrationReadOnly && (
                <p>{t("cp.agents.registerOnDesktop")}</p>
              )}
            </>
          )}
        </div>
      ) : (
        <div
          className=" border-border sm:overflow-x-auto sm:overscroll-x-contain"
          data-testid="cp-agents-table-scroll"
        >
          <Table className="block w-full text-sm sm:table sm:min-w-[48rem]">
            <TableHeader className="sr-only text-left text-xs uppercase tracking-wide text-muted-foreground sm:not-sr-only sm:table-header-group">
              <TableRow>
                <TableHead className="px-3 py-2 font-medium">{t("cp.agents.col.id")}</TableHead>
                <TableHead className="px-3 py-2 font-medium">
                  {t("cp.agents.col.hostname")}
                </TableHead>
                <TableHead className="px-3 py-2 font-medium">
                  {t("operations.resources.provider")}
                </TableHead>
                <TableHead className="px-3 py-2 font-medium">{t("cp.agents.col.status")}</TableHead>
                <TableHead className="px-3 py-2 font-medium">
                  {t("cp.agents.col.actions")}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className="block divide-y divide-border sm:table-row-group sm:divide-y-0">
              {items.map((a) => (
                <Fragment key={a.id}>
                  <TableRow
                    className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-2 p-4 sm:table-row sm:border-border sm:p-0"
                    id={`function-map-agent-${a.id}`}
                    tabIndex={-1}
                    data-flow-target={`agent:${a.id}`}
                    data-testid={`cp-agents-row-${a.id}`}
                  >
                    <TableCell className="order-3 col-span-2 min-w-0 font-mono text-xs text-muted-foreground sm:table-cell sm:px-3 sm:py-2 sm:text-foreground">
                      <span className="mr-2 font-sans text-muted-foreground sm:hidden">
                        {t("cp.agents.col.id")}
                      </span>
                      <span className="break-all sm:break-normal">{a.id}</span>
                    </TableCell>
                    <TableCell className="order-1 min-w-0 font-mono text-sm font-medium sm:table-cell sm:px-3 sm:py-2 sm:text-xs sm:font-normal">
                      <span className="break-all sm:break-normal">{a.hostname}</span>
                    </TableCell>
                    <TableCell className="order-2 col-span-2 min-w-0 font-mono text-xs text-muted-foreground sm:table-cell sm:px-3 sm:py-2 sm:text-foreground">
                      <span className="mr-2 font-sans text-muted-foreground sm:hidden">
                        {t("operations.resources.provider")}
                      </span>
                      <span className="break-all sm:break-normal">
                        {a.providerOrgId ? organizationName(a.providerOrgId) : "—"}
                      </span>
                    </TableCell>
                    <TableCell className="order-1 sm:table-cell sm:px-3 sm:py-2">
                      <Badge variant={statusVariant(a.status)}>
                        <span>
                          {t(`cp.common.agentStatus.${a.status.toLowerCase()}`, {
                            defaultValue: a.status,
                          })}
                        </span>
                      </Badge>
                    </TableCell>
                    <TableCell className="order-4 col-span-2 sm:table-cell sm:px-3 sm:py-2">
                      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
                        {showQueueLinks && a.providerOrgId && (
                          <Button
                            asChild
                            variant="outline"
                            size="sm"
                            className="col-span-2 min-h-11 sm:min-h-8"
                          >
                            <a
                              href={`/cp/queues?${new URLSearchParams({ agentId: a.id, provider: a.providerOrgId })}`}
                              data-testid={`cp-agent-queues-${a.id}`}
                              aria-label={`${t("cp.nav.queues")} · ${a.hostname}`}
                            >
                              <ListFilter className="size-3.5" aria-hidden />
                              {t("cp.nav.queues")}
                            </a>
                          </Button>
                        )}
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="min-h-11 sm:min-h-8"
                          aria-expanded={rootsAgentId === a.id}
                          aria-controls={
                            rootsAgentId === a.id ? `cp-agent-roots-detail-${a.id}` : undefined
                          }
                          onClick={() => {
                            setRootsAgentId((current) => (current === a.id ? null : a.id));
                            setCertAgentId(null);
                          }}
                          data-testid={`cp-agent-roots-toggle-${a.id}`}
                        >
                          <FolderTree className="h-3.5 w-3.5" />
                          {t("cp.agents.roots.button")}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="min-h-11 sm:min-h-8"
                          aria-expanded={certAgentId === a.id}
                          aria-controls={
                            certAgentId === a.id ? `cp-agent-certs-detail-${a.id}` : undefined
                          }
                          onClick={() => {
                            setCertAgentId((current) => (current === a.id ? null : a.id));
                            setRootsAgentId(null);
                          }}
                          data-testid={`cp-agent-certs-toggle-${a.id}`}
                        >
                          <FileKey2 className="h-3.5 w-3.5" />
                          {t("cp.agents.certs.button")}
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                  <TableRow className="block sm:table-row">
                    <TableCell colSpan={5} className="block px-4 pb-3 sm:table-cell sm:px-3">
                      <AgentUpdates agentId={a.id} slurm={a.schedulerType === "slurm"} />
                    </TableCell>
                  </TableRow>
                  {rootsAgentId === a.id ? (
                    <TableRow
                      id={`cp-agent-roots-detail-${a.id}`}
                      className="block sm:table-row sm:border-border"
                    >
                      <TableCell colSpan={5} className="block px-4 py-3 sm:table-cell sm:px-3">
                        <CpAgentClusterFileRoots agentId={a.id} />
                      </TableCell>
                    </TableRow>
                  ) : null}
                  {certAgentId === a.id ? (
                    <TableRow
                      id={`cp-agent-certs-detail-${a.id}`}
                      className="block sm:table-row sm:border-border"
                    >
                      <TableCell colSpan={5} className="block px-4 py-3 sm:table-cell sm:px-3">
                        <CpAgentCerts agentId={a.id} />
                      </TableCell>
                    </TableRow>
                  ) : null}
                </Fragment>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}

function CpAgentClusterFileRoots({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  const role = getAuthState().role;
  const canManagePlatform = role === "platform_admin" || role === "super_admin";
  const roots = useCpAgentClusterFileRoots(agentId);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [checks, setChecks] = useState<Record<string, ClusterFileRootCheckResponse>>({});

  async function checkRoot(rootId: string) {
    setCheckingId(rootId);
    try {
      const result = await api.post<ClusterFileRootCheckResponse>(
        `/admin/cluster-file-roots/${rootId}/check`,
        {},
      );
      setChecks((prev) => ({ ...prev, [rootId]: result }));
      toast.success(t("cp.agents.roots.checkComplete"));
    } catch (err) {
      toast.error(toUserFacingError(err, t("cp.agents.roots.checkFailed")));
    } finally {
      setCheckingId(null);
    }
  }

  if (roots.isLoading) {
    return (
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        {t("cp.common.loading")}
      </div>
    );
  }
  if (roots.error) {
    return (
      <div className="text-xs text-status-failed" data-testid={`cp-agent-roots-error-${agentId}`}>
        {toUserFacingError(roots.error, t("cp.agents.roots.loadFailed"))}
      </div>
    );
  }
  const rows = roots.data ?? [];
  return (
    <div className="space-y-3" data-testid={`cp-agent-roots-${agentId}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-xs font-medium">{t("cp.agents.roots.title")}</div>
          <div className="text-xs text-muted-foreground">{t("cp.agents.roots.subtitle")}</div>
        </div>
        {canManagePlatform ? (
          <Button type="button" variant="outline" size="sm" asChild>
            <a href="/settings#infrastructure/cluster-file-roots">
              <ExternalLink className="h-3.5 w-3.5" />
              {t("cp.agents.roots.manage")}
            </a>
          </Button>
        ) : (
          <p
            className="text-xs text-muted-foreground"
            data-testid={`cp-agent-roots-manage-restricted-${agentId}`}
          >
            {t("cp.agents.roots.manageRestricted")}
          </p>
        )}
      </div>
      {rows.length === 0 ? (
        <div
          className="text-xs text-muted-foreground"
          data-testid={`cp-agent-roots-empty-${agentId}`}
        >
          {t("cp.agents.roots.empty")}
        </div>
      ) : (
        <div className="space-y-2">
          {rows.map((root) => (
            <div
              key={root.id}
              className="flex flex-col gap-2 border-border px-3 py-2 text-xs sm:flex-row sm:items-center sm:justify-between"
              data-testid={`cp-agent-root-row-${root.id}`}
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <code className="break-all">{root.path}</code>
                  <Badge variant={root.enabled ? "running" : "outline"}>
                    {root.enabled ? t("cp.agents.roots.enabled") : t("cp.agents.roots.disabled")}
                  </Badge>
                  <Badge variant="outline">
                    {root.agentId === null
                      ? t("cp.agents.roots.allAgents")
                      : t("cp.agents.roots.thisAgent")}
                  </Badge>
                </div>
                <div className="text-muted-foreground">
                  {root.label},{" "}
                  {t("cp.agents.roots.visibleOrgCount", {
                    count: root.visibleOrgIds.length,
                  })}
                </div>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
                <CpAgentRootCheckBadge check={checks[root.id]} />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => checkRoot(root.id)}
                  disabled={checkingId === root.id}
                  data-testid={`cp-agent-root-check-${root.id}`}
                >
                  {checkingId === root.id ? <Loader2 className="animate-spin" /> : <Activity />}
                  {t("cp.agents.roots.check")}
                </Button>
                <code className="text-[10px] text-muted-foreground">{root.providerOrgId}</code>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function CpAgentRootCheckBadge({ check }: { check?: ClusterFileRootCheckResponse }) {
  const { t } = useTranslation();
  if (!check) {
    return <Badge variant="outline">{t("cp.agents.roots.checkIdle")}</Badge>;
  }
  return (
    <Badge
      variant={check.status === "ok" ? "succeeded" : "failed"}
      title={`${check.path} ${check.checkedAt}`}
      data-testid={`cp-agent-root-check-status-${check.rootId}`}
    >
      {t(`cp.agents.roots.checkStatus.${check.status}`)}
    </Badge>
  );
}

function certStatus(cert: CpAgentCert): "active" | "expired" | "revoked" {
  if (cert.revokedAt) return "revoked";
  if (new Date(cert.expiresAt).getTime() <= Date.now()) return "expired";
  return "active";
}

function CpAgentCerts({ agentId }: { agentId: string }) {
  const { t, i18n } = useTranslation();
  const certs = useCpAgentCerts(agentId);
  const revoke = useRevokeCpAgentCert();
  const [revokeTarget, setRevokeTarget] = useState<CpAgentCert | null>(null);

  async function onConfirmRevoke(reason?: string) {
    if (!revokeTarget) return;
    try {
      await revoke.mutateAsync({
        agentId,
        fingerprintSha256: revokeTarget.fingerprintSha256,
        reason,
      });
      setRevokeTarget(null);
      toast.success(t("cp.agents.certs.revoked"));
    } catch (err) {
      toast.error(toUserFacingError(err, t("cp.agents.certs.revokeFailed")));
    }
  }

  if (certs.isLoading) {
    return (
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        {t("cp.common.loading")}
      </div>
    );
  }
  if (certs.error) {
    return (
      <div className="text-xs text-status-failed" data-testid={`cp-agent-certs-error-${agentId}`}>
        {toUserFacingError(certs.error, t("cp.agents.certs.loadFailed"))}
      </div>
    );
  }
  const rows = certs.data ?? [];
  if (rows.length === 0) {
    return (
      <div
        className="text-xs text-muted-foreground"
        data-testid={`cp-agent-certs-empty-${agentId}`}
      >
        {t("cp.agents.certs.empty")}
      </div>
    );
  }
  return (
    <div className="space-y-2" data-testid={`cp-agent-certs-${agentId}`}>
      {rows.map((cert) => {
        const status = certStatus(cert);
        const revocable = status === "active";
        return (
          <div
            key={cert.fingerprintSha256}
            className="flex flex-col gap-2 border-border px-3 py-2 text-xs sm:flex-row sm:items-center sm:justify-between"
            data-testid={`cp-agent-cert-row-${cert.fingerprintSha256}`}
          >
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <code
                  className="min-w-0 max-w-full overflow-hidden text-ellipsis whitespace-nowrap"
                  title={cert.fingerprintSha256}
                >
                  {cert.fingerprintSha256}
                </code>
                <Badge variant={status === "active" ? "default" : "outline"}>
                  {t(`cp.agents.certs.status.${status}`)}
                </Badge>
              </div>
              <div className="text-muted-foreground">
                {new Date(cert.issuedAt).toLocaleString(i18n?.language)} →{" "}
                {new Date(cert.expiresAt).toLocaleString(i18n?.language)}
              </div>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!revocable || revoke.isPending}
              onClick={() => setRevokeTarget(cert)}
              data-testid={`cp-agent-cert-revoke-${cert.fingerprintSha256}`}
            >
              {revoke.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ShieldX className="h-3.5 w-3.5" />
              )}
              {t("cp.agents.certs.revoke")}
            </Button>
          </div>
        );
      })}
      <AgentCertRevokeDialog
        open={revokeTarget !== null}
        fingerprintSha256={revokeTarget?.fingerprintSha256 ?? null}
        pending={revoke.isPending}
        copy={{
          title: t("cp.agents.certs.revokeDialog.title"),
          description: t("cp.agents.certs.revokeDialog.description"),
          fingerprintLabel: t("cp.agents.certs.revokeDialog.fingerprint"),
          reasonLabel: t("cp.agents.certs.revokeDialog.reason"),
          reasonPlaceholder: t("cp.agents.certs.revokeDialog.reasonPlaceholder"),
          cancel: t("cp.common.cancel"),
          confirm: t("cp.agents.certs.revoke"),
        }}
        testIdPrefix="cp-agent-cert-revoke"
        onOpenChange={(open) => {
          if (!open) setRevokeTarget(null);
        }}
        onConfirm={(reason) => void onConfirmRevoke(reason)}
      />
    </div>
  );
}
