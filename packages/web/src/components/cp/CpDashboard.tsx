import { Activity, AlertTriangle, CheckCircle2, HardDrive, Layers, ServerOff } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useCpDashboard } from "../../lib/use-cp-dashboard";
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

export function CpDashboard() {
  const { t } = useTranslation();
  const dashboard = useCpDashboard();

  const metrics = dashboard.error ? undefined : dashboard.data;
  const isLoading = dashboard.isLoading || !metrics;
  const transfer = formatBytes(metrics?.bytesTransferred ?? 0);
  const terminalJobs = (metrics?.jobsCompleted ?? 0) + (metrics?.jobsFailed ?? 0);
  const agentTotal =
    (metrics?.agentsHealthy ?? 0) + (metrics?.agentsSick ?? 0) + (metrics?.agentsOffline ?? 0);
  const successRate =
    terminalJobs > 0 ? Math.round(((metrics?.jobsCompleted ?? 0) / terminalJobs) * 100) : 0;
  const availableAgentRate =
    agentTotal > 0
      ? Math.round(
          (((metrics?.agentsHealthy ?? 0) + (metrics?.agentsSick ?? 0)) / agentTotal) * 100,
        )
      : 0;

  return (
    <div className="space-y-6" data-testid="cp-dashboard">
      <PageHeader title={t("cp.dashboard.title")} />
      <FunctionMaps
        ids={["D02"]}
        common={
          <>
            {dashboard.error ? (
              <p
                role="alert"
                className="text-sm text-status-failed"
                data-testid="cp-dashboard-error"
              >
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
          </>
        }
        dashboard={
          <div className="space-y-6">
            <div className="kq-ops-workload grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
              <section className="min-w-0 space-y-2" aria-labelledby="cp-jobs-heading">
                <h2 id="cp-jobs-heading" className="kq-section-title text-sm font-semibold">
                  {t("cp.dashboard.groups.jobs")}
                </h2>
                <div className="grid gap-1 border-y border-border py-2 sm:grid-cols-3">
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
                </div>
              </section>
              <section className="min-w-0 space-y-2" aria-labelledby="cp-transfer-heading">
                <h2 id="cp-transfer-heading" className="kq-section-title text-sm font-semibold">
                  {t("cp.dashboard.groups.transfers")}
                </h2>
                <div className="border-y border-border py-2 fluent:grid">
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
            </div>
            <section className="space-y-2" aria-labelledby="cp-health-heading">
              <h2 id="cp-health-heading" className="kq-section-title text-sm font-semibold">
                {t("cp.dashboard.groups.clusters")}
              </h2>
              <div className="kq-ops-health grid grid-cols-1 gap-1 border-y border-border py-2 sm:grid-cols-3">
                <KpiTile
                  title={t("cp.dashboard.kpi.agentsHealthy")}
                  icon={Layers}
                  tone={!isLoading && metrics.agentsHealthy > 0 ? "succeeded" : "default"}
                  value={isLoading ? "—" : metrics.agentsHealthy}
                  testId="cp-kpi-agentsHealthy"
                />
                <KpiTile
                  title={t("cp.dashboard.kpi.agentsSick")}
                  icon={AlertTriangle}
                  tone={!isLoading && metrics.agentsSick > 0 ? "failed" : "default"}
                  value={isLoading ? "—" : metrics.agentsSick}
                  testId="cp-kpi-agentsSick"
                />
                <KpiTile
                  title={t("cp.dashboard.kpi.agentsOffline")}
                  icon={ServerOff}
                  value={isLoading ? "—" : metrics.agentsOffline}
                  testId="cp-kpi-agentsOffline"
                />
              </div>
            </section>

            <div className="grid gap-x-6 gap-y-1 sm:grid-cols-3">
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
              <OperationalSummary
                label={t("cp.dashboard.summary.agentAvailability")}
                value={
                  isLoading
                    ? "—"
                    : agentTotal > 0
                      ? `${availableAgentRate}%`
                      : t("cp.dashboard.summary.noAgents")
                }
              />
              <OperationalSummary
                label={t("cp.dashboard.summary.window")}
                value={t("cp.dashboard.summary.last24Hours")}
              />
            </div>

            <div className="grid grid-cols-1 gap-6 border-t border-border pt-4 fluent:pt-1 lg:grid-cols-3">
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
                  <CardTitle className="kq-section-title">
                    {t("cp.dashboard.agentsHealth")}
                  </CardTitle>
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
        }
      />
    </div>
  );
}

function OperationalSummary({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3 px-3 py-2">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="font-mono fluent:font-sans text-sm fluent:text-base font-semibold tabular-nums">
        {value}
      </span>
    </div>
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
