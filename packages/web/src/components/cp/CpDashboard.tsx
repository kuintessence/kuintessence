import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  HardDrive,
  Layers,
  ServerOff,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { usePlatformCapability } from "../../lib/platform-capabilities";
import { useCpDashboard } from "../../lib/use-cp-dashboard";
import { useMobileMutationBlocked } from "../../lib/use-mobile-mutation-blocked";
import { toUserFacingError } from "../../lib/user-facing-error";
import { FunctionMaps } from "../function-maps/FunctionMaps";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { PageHeader } from "../ui/page";
import { CpAttentionCards } from "./CpAttentionCards";
import { KpiTile } from "./KpiTile";

function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return { amount: "0", unit: "B" };
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  let unitIndex = 0;
  let amount = bytes;
  while (amount >= 1024 && unitIndex < units.length - 1) {
    amount /= 1024;
    unitIndex += 1;
  }
  const decimals = amount >= 100 || unitIndex === 0 ? 0 : 1;
  return { amount: amount.toFixed(decimals), unit: units[unitIndex] };
}

const agentMetrics = [
  { key: "agentsHealthy", status: "healthy", icon: Layers, tone: "succeeded" },
  { key: "agentsSick", status: "sick", icon: AlertTriangle, tone: "failed" },
  { key: "agentsOffline", status: "offline", icon: ServerOff, tone: "default" },
] as const;

export function CpDashboard() {
  const { t } = useTranslation();
  const dashboard = useCpDashboard();
  const management = usePlatformCapability("workspace.provider.manage");
  const registrationReadOnly = useMobileMutationBlocked("/cp/agent-registration-tokens");

  const metrics = dashboard.error ? undefined : dashboard.data;
  const isLoading = dashboard.isLoading || !metrics;
  const transfer = formatBytes(metrics?.bytesTransferred ?? 0);
  const terminalJobs = (metrics?.jobsCompleted ?? 0) + (metrics?.jobsFailed ?? 0);
  const agentTotal =
    (metrics?.agentsHealthy ?? 0) + (metrics?.agentsSick ?? 0) + (metrics?.agentsOffline ?? 0);
  const successRate =
    terminalJobs > 0 ? Math.round(((metrics?.jobsCompleted ?? 0) / terminalJobs) * 100) : 0;
  const healthyAgentRate =
    agentTotal > 0 ? Math.round(((metrics?.agentsHealthy ?? 0) / agentTotal) * 100) : 0;

  return (
    <div className="space-y-6" data-testid="cp-dashboard">
      <PageHeader
        title={t("cp.dashboard.title")}
        mapAction={<FunctionMaps ids={["D02"]} />}
        flowTarget="d02.scope"
      />
      {dashboard.error ? (
        <p role="alert" className="text-sm text-status-failed" data-testid="cp-dashboard-error">
          {toUserFacingError(dashboard.error, t("cp.dashboard.loadFailed"))}
        </p>
      ) : null}
      <CpAttentionCards
        windowFrom={metrics?.windowFrom}
        windowTo={metrics?.windowTo}
        failedJobs={isLoading ? null : metrics.jobsFailed}
        sickAgents={isLoading ? null : metrics.agentsSick}
        offlineAgents={isLoading ? null : metrics.agentsOffline}
      />
      <section className="min-w-0 space-y-2" aria-labelledby="cp-jobs-heading">
        <div className="flex flex-col items-start gap-x-4 gap-y-1 sm:flex-row sm:flex-wrap sm:items-baseline sm:justify-between">
          <h2 id="cp-jobs-heading" className="kq-section-title text-sm font-semibold">
            {t("cp.dashboard.groups.workload")}
            <span className="ml-2 text-sm font-normal text-muted-foreground">
              {t("cp.dashboard.summary.last24Hours")}
            </span>
          </h2>
          <OperationalSummary
            label={t("cp.dashboard.summary.successRate")}
            value={
              isLoading
                ? "—"
                : terminalJobs > 0
                  ? `${successRate}%`
                  : t("cp.dashboard.summary.noJobs")
            }
          />
        </div>
        <div className="kq-ops-workload grid grid-cols-2 gap-1 border-y border-border py-2 lg:grid-cols-4">
          <KpiTile
            title={t("cp.dashboard.kpi.jobsCompleted")}
            titleSuffix={t("cp.dashboard.kpi.period24Hours")}
            icon={CheckCircle2}
            tone={!isLoading && metrics.jobsCompleted > 0 ? "succeeded" : "default"}
            value={isLoading ? "—" : metrics.jobsCompleted}
            testId="cp-kpi-jobsCompleted"
          />
          <KpiTile
            title={t("cp.dashboard.kpi.jobsFailed")}
            titleSuffix={t("cp.dashboard.kpi.period24Hours")}
            icon={AlertTriangle}
            tone={!isLoading && metrics.jobsFailed > 0 ? "failed" : "default"}
            value={isLoading ? "—" : metrics.jobsFailed}
            testId="cp-kpi-jobsFailed"
          />
          <KpiTile
            title={t("cp.dashboard.kpi.queueDepthPeak")}
            titleSuffix={t("cp.dashboard.kpi.period24Hours")}
            icon={Activity}
            value={isLoading ? "—" : metrics.queueDepthPeak}
            testId="cp-kpi-queueDepthPeak"
          />
          <KpiTile
            title={t("cp.dashboard.kpi.bytesTransferred")}
            titleSuffix={t("cp.dashboard.kpi.period24Hours")}
            icon={HardDrive}
            value={isLoading ? "—" : transfer.amount}
            unit={isLoading ? undefined : transfer.unit}
            testId="cp-kpi-bytesTransferred"
          />
        </div>
      </section>
      <section className="space-y-2" aria-labelledby="cp-health-heading">
        <div className="flex flex-col items-start gap-x-4 gap-y-1 sm:flex-row sm:flex-wrap sm:items-baseline sm:justify-between">
          <h2 id="cp-health-heading" className="kq-section-title text-sm font-semibold">
            {t("cp.dashboard.groups.agents")}
          </h2>
          {isLoading || agentTotal > 0 ? (
            <OperationalSummary
              label={t("cp.dashboard.summary.healthyAgentRate")}
              value={isLoading ? "—" : `${healthyAgentRate}%`}
            />
          ) : (
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm text-muted-foreground">
              <span>{t("cp.dashboard.summary.noAgents")}</span>
              {management.allowed &&
                (registrationReadOnly ? (
                  <span>{t("cp.agents.registerOnDesktop")}</span>
                ) : (
                  <a
                    className="inline-flex items-center gap-1 text-brand hover:underline"
                    href="/cp/agent-registration"
                  >
                    {t("cp.agents.register")}
                    <ArrowUpRight aria-hidden="true" className="size-4" />
                  </a>
                ))}
            </div>
          )}
        </div>
        <div className="kq-ops-health grid grid-cols-1 gap-x-3 gap-y-1 border-y border-border py-2 sm:grid-cols-3">
          {agentMetrics.map(({ key, status, icon, tone }) => {
            const value = isLoading ? null : metrics[key];
            const tile = (
              <KpiTile
                key={key}
                title={t(`cp.dashboard.kpi.${key}`)}
                icon={icon}
                tone={value ? tone : "default"}
                value={value ?? "—"}
                testId={`cp-kpi-${key}`}
              />
            );
            if (!management.allowed || isLoading || agentTotal === 0) return tile;
            return (
              <a
                key={key}
                href={`/cp/agents?status=${status}`}
                className="grid min-w-0 rounded-lg text-brand hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                {tile}
              </a>
            );
          })}
        </div>
      </section>

      <div className="grid grid-cols-1 gap-x-3 gap-y-6 border-t border-border pt-4 fluent:pt-1 lg:grid-cols-3">
        <Card data-testid="cp-top-users">
          <CardHeader>
            <CardTitle className="kq-section-title">{t("cp.dashboard.topUsers")}</CardTitle>
          </CardHeader>
          <CardContent>
            {!isLoading && metrics.topUsers.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t("cp.dashboard.noTopUsers")}</p>
            ) : (
              <ul className="space-y-1 text-sm fluent:space-y-2">
                {(metrics?.topUsers ?? []).map((u) => (
                  <li
                    key={u.userId}
                    className="flex items-center justify-between gap-3"
                    data-testid={`cp-top-user-${u.userId}`}
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-foreground">
                        <span title={u.userId}>{u.displayName ?? u.email ?? u.userId}</span>
                      </span>
                      <span className="block truncate text-[11px] fluent:text-xs text-muted-foreground">
                        {[u.organizationName, u.displayName ? u.email : null]
                          .filter(Boolean)
                          .join(", ")}
                      </span>
                    </span>
                    <span className="font-mono fluent:font-sans tabular-nums text-xs fluent:text-sm fluent:font-medium text-muted-foreground">
                      {u.jobs}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card data-testid="cp-top-apps">
          <CardHeader>
            <CardTitle className="kq-section-title">{t("cp.dashboard.topApps")}</CardTitle>
          </CardHeader>
          <CardContent>
            {!isLoading && metrics.topApps.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t("cp.dashboard.noTopApps")}</p>
            ) : (
              <ul className="space-y-1 text-sm fluent:space-y-2">
                {(metrics?.topApps ?? []).map((a) => (
                  <li
                    key={a.appKey}
                    className="flex items-center justify-between gap-3"
                    data-testid={`cp-top-app-${a.appKey}`}
                  >
                    <span className="truncate font-mono fluent:font-sans text-xs fluent:text-sm text-foreground">
                      {a.appKey}
                    </span>
                    <span className="font-mono fluent:font-sans tabular-nums text-xs fluent:text-sm fluent:font-medium text-muted-foreground">
                      {a.jobs}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card data-testid="cp-agents-health">
          <CardHeader>
            <CardTitle className="kq-section-title">{t("cp.dashboard.agentsHealth")}</CardTitle>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <p className="text-sm text-muted-foreground">
                {dashboard.error ? "—" : t("cp.common.loading")}
              </p>
            ) : agentTotal === 0 ? (
              <p className="text-sm text-muted-foreground">{t("cp.queues.noAgents")}</p>
            ) : (
              <AgentsHealthBar
                healthy={metrics.agentsHealthy}
                sick={metrics.agentsSick}
                offline={metrics.agentsOffline}
              />
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function OperationalSummary({ label, value }: { label: string; value: string }) {
  return (
    <dl className="flex items-baseline gap-2 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-semibold tabular-nums">{value}</dd>
    </dl>
  );
}

interface AgentsHealthBarProps {
  healthy: number;
  sick: number;
  offline: number;
}

function AgentsHealthBar({ healthy, sick, offline }: AgentsHealthBarProps) {
  const { t } = useTranslation();
  const total = Math.max(healthy + sick + offline, 1);
  const pct = (n: number) => `${Math.round((n / total) * 100)}%`;
  return (
    <div className="space-y-2 text-xs">
      <div className="flex h-2 overflow-hidden rounded-sm bg-muted">
        <div
          data-testid="cp-agents-health-healthy"
          className="bg-status-succeeded"
          style={{ width: pct(healthy) }}
        />
        <div
          data-testid="cp-agents-health-sick"
          className="bg-status-failed"
          style={{ width: pct(sick) }}
        />
        <div
          data-testid="cp-agents-health-offline"
          className="bg-muted-foreground"
          style={{ width: pct(offline) }}
        />
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
        <span data-testid="cp-agents-health-label-healthy">
          {t("cp.common.agentStatus.healthy")} {healthy}
        </span>
        <span data-testid="cp-agents-health-label-sick">
          {t("cp.common.agentStatus.sick")} {sick}
        </span>
        <span data-testid="cp-agents-health-label-offline">
          {t("cp.common.agentStatus.offline")} {offline}
        </span>
      </div>
    </div>
  );
}
