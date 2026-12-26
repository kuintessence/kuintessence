import { hasRole, Role, type RoleName } from "@kuintessence/shared/browser";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, GitBranch, ListTodo, Server } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, api } from "../../lib/api-client";
import { getAuthState } from "../../lib/auth";
import {
  type AgentRow,
  type AuditEntry,
  activeJobCount,
  activeWorkflowCount,
  bucketHourly,
  type JobRow,
  onlineAgentCount,
  type ThroughputBucket,
  type WorkflowRunRow,
} from "../../lib/dashboard-data";
import { isLocalMode, useLocalCapabilities } from "../../lib/local-mode";
import { usePlatformCapability } from "../../lib/platform-capabilities";
import { toUserFacingError } from "../../lib/user-facing-error";
import { FunctionMaps } from "../function-maps/FunctionMaps";
import { CardContent, CardHeader, CardTitle } from "../ui/card";
import { LoadingState } from "../ui/content-state";
import { PageHeader, PageShell } from "../ui/page";
import { AgentsTable } from "./AgentsTable";
import { EventsList } from "./EventsList";
import { QuickStart } from "./QuickStart";
import { StatCard } from "./StatCard";
import { ThroughputChart } from "./ThroughputChart";

const REFETCH_MS = 10_000;

interface JobsResp {
  jobs: JobRow[];
  total?: number;
  summary?: {
    active: number;
    total: number;
    from: string;
    to: string;
    buckets: ThroughputBucket[];
  };
}
interface WorkflowsResp {
  runs: WorkflowRunRow[];
  total?: number;
  summary?: { active: number };
}
interface AgentsResp {
  agents: AgentRow[];
}
interface AuditResp {
  entries: AuditEntry[];
}

export function Dashboard() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  // Audit log is operator+ on the platform branch. Skip the request when the
  // local role can't see it, otherwise every dashboard load eats a 403 in
  // the browser console (and a wasted round-trip). The queryFn still defends
  // against role drift between localStorage and the server.
  const local = isLocalMode();
  const role = getAuthState().role;
  const auditAccess = usePlatformCapability("audit.view");
  const canViewAuditLog =
    !local && (auditAccess.allowed || (role ? hasRole(role as RoleName, Role.OPERATOR) : false));

  // A bare-node local server may not back an agent registry (capability false →
  // /api/agents 501s). Skip the fetch in that case to avoid a console error,
  // mirroring the audit-log skip above. Server mode always fetches.
  const localCaps = useLocalCapabilities();
  const canViewAgents = !local || localCaps?.agents === true;

  const jobsQ = useQuery({
    queryKey: ["dashboard", "jobs"],
    queryFn: () => api.get<JobsResp>(local ? "/jobs" : "/jobs?summary=1"),
    refetchInterval: REFETCH_MS,
  });
  const workflowsQ = useQuery({
    queryKey: ["dashboard", "workflows"],
    queryFn: () => api.get<WorkflowsResp>("/workflows"),
    refetchInterval: REFETCH_MS,
  });
  const agentsQ = useQuery({
    queryKey: ["dashboard", "agents"],
    queryFn: () => api.get<AgentsResp>("/agents"),
    refetchInterval: REFETCH_MS,
    enabled: canViewAgents,
  });
  const auditQ = useQuery({
    queryKey: ["dashboard", "audit"],
    queryFn: async () => {
      try {
        return await api.get<AuditResp>("/audit-log?limit=10");
      } catch (err) {
        if (err instanceof ApiError && err.status === 403) {
          return { entries: [], forbidden: true } satisfies AuditResp & { forbidden: true };
        }
        throw err;
      }
    },
    refetchInterval: REFETCH_MS,
    retry: false,
    enabled: canViewAuditLog,
  });

  const jobs = jobsQ.data?.jobs;
  const runs = workflowsQ.data?.runs;
  const agents = agentsQ.data?.agents ?? [];
  const dashboardError = jobsQ.error ?? workflowsQ.error ?? agentsQ.error;

  const summary = jobsQ.data?.summary;
  const totalJobs = jobsQ.data?.total ?? jobs?.length ?? 0;
  const totalRuns = workflowsQ.data?.total ?? runs?.length ?? 0;
  const partialJobs = !summary && totalJobs > (jobs?.length ?? 0);
  const partialRuns = !workflowsQ.data?.summary && totalRuns > (runs?.length ?? 0);
  const buckets = useMemo(() => summary?.buckets ?? bucketHourly(jobs), [jobs, summary]);
  const submissionSearch = summary
    ? new URLSearchParams({ view: "submissions", from: summary.from, to: summary.to })
    : null;
  const hourlyTotal = useMemo(() => buckets.reduce((acc, b) => acc + b.count, 0), [buckets]);

  // The map applies the default view once per visit. Wait for a real history
  // result so a slow request is never treated as an empty workspace.
  const noHistory = totalJobs === 0 && totalRuns === 0;
  const waitingForHistory = jobsQ.isPending || workflowsQ.isPending;
  const waitingForResources = !local && agentsQ.isPending;
  if (noHistory && !dashboardError && (waitingForHistory || waitingForResources)) {
    return (
      <PageShell className="kq-list-page kq-overview space-y-6" data-testid="dashboard">
        <PageHeader title={t("dashboard.title")} />
        <LoadingState>{t("common.loading")}</LoadingState>
      </PageShell>
    );
  }
  const bootstrap = noHistory && jobs !== undefined && runs !== undefined;
  const resourcesKnown = local || agentsQ.data !== undefined;
  const showThroughput =
    !partialJobs && (jobsQ.isPending || Boolean(jobsQ.error) || hourlyTotal > 0);

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  };

  return (
    <PageShell className="kq-list-page kq-overview space-y-6" data-testid="dashboard">
      <PageHeader title={t("dashboard.title")} />
      <FunctionMaps
        ids={["D01"]}
        recommended={bootstrap ? "diagram" : "data"}
        common={
          <>
            {dashboardError ? (
              <div
                className=" p-3 text-sm text-status-failed"
                data-testid="dashboard-load-error"
                role="alert"
              >
                {toUserFacingError(dashboardError, t("dashboard.loadFailed"))}
              </div>
            ) : null}

            {bootstrap && resourcesKnown ? (
              <QuickStart
                onSubmitted={refresh}
                checkResources={!local && onlineAgentCount(agents) === 0}
              />
            ) : null}
          </>
        }
        dashboard={
          <div className="space-y-6">
            <div className="kq-stats grid grid-cols-2 gap-3 fluent:md:gap-4 xl:grid-cols-4">
              <StatCard
                title={t("dashboard.activeJobs")}
                icon={ListTodo}
                tone="running"
                href={summary ? "/jobs?view=active" : undefined}
                value={
                  !jobsQ.isSuccess || partialJobs ? "—" : (summary?.active ?? activeJobCount(jobs))
                }
                hint={
                  !jobsQ.isSuccess
                    ? t("dashboard.unavailable")
                    : partialJobs
                      ? t("dashboard.partial", { count: totalJobs })
                      : t("common.total", { count: totalJobs })
                }
                testId="stat-active-jobs"
              />
              <StatCard
                title={t("dashboard.workflowsInFlight")}
                icon={GitBranch}
                tone="running"
                value={
                  !workflowsQ.isSuccess || partialRuns
                    ? "—"
                    : (workflowsQ.data?.summary?.active ?? activeWorkflowCount(runs))
                }
                hint={
                  !workflowsQ.isSuccess
                    ? t("dashboard.unavailable")
                    : partialRuns
                      ? t("dashboard.partial", { count: totalRuns })
                      : t("common.total", { count: totalRuns })
                }
                testId="stat-active-workflows"
              />
              <StatCard
                title={t("dashboard.agentsOnline")}
                icon={Server}
                value={agentsQ.error ? "—" : onlineAgentCount(agents)}
                hint={
                  agentsQ.error
                    ? t("dashboard.unavailable")
                    : t("common.registered", { count: agents.length })
                }
                testId="stat-agents-online"
              />
              <StatCard
                title={t("dashboard.submissions24h")}
                icon={Activity}
                href={submissionSearch ? `/jobs?${submissionSearch}` : undefined}
                value={!jobsQ.isSuccess || partialJobs ? "—" : hourlyTotal}
                hint={
                  !jobsQ.isSuccess || partialJobs
                    ? t("dashboard.unavailable")
                    : t("dashboard.hourlyBuckets")
                }
                testId="stat-throughput-total"
              />
            </div>
            <div
              className={
                showThroughput
                  ? "grid grid-cols-1 items-start fluent:items-stretch gap-4 lg:grid-cols-3"
                  : "space-y-4"
              }
            >
              {showThroughput ? (
                <section className="kq-list-surface lg:col-span-2" data-testid="throughput-card">
                  <CardHeader>
                    <CardTitle className="kq-section-title">
                      {t("dashboard.submissionsLast24h")}
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    {jobsQ.error ? (
                      <div className="flex h-32 items-center justify-center text-sm text-muted-foreground">
                        {t("dashboard.unavailable")}
                      </div>
                    ) : (
                      <ThroughputChart data={buckets} />
                    )}
                  </CardContent>
                </section>
              ) : null}

              <section className="kq-list-surface fluent:self-stretch" data-testid="agents-card">
                <CardHeader>
                  <CardTitle className="kq-section-title">{t("dashboard.agents")}</CardTitle>
                </CardHeader>
                <CardContent>
                  {agentsQ.error ? (
                    <div className="flex h-32 items-center justify-center text-sm text-muted-foreground">
                      {t("dashboard.unavailable")}
                    </div>
                  ) : (
                    <AgentsTable agents={agents} />
                  )}
                </CardContent>
              </section>
            </div>
            {canViewAuditLog ? (
              <section className="kq-list-surface" data-testid="events-card">
                <CardHeader>
                  <CardTitle className="kq-section-title">
                    {t("dashboard.recentActivity")}
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <EventsList
                    entries={auditQ.data?.entries ?? []}
                    forbidden={
                      !canViewAuditLog ||
                      (auditQ.data as { forbidden?: boolean } | undefined)?.forbidden
                    }
                  />
                </CardContent>
              </section>
            ) : null}
          </div>
        }
      />
    </PageShell>
  );
}
