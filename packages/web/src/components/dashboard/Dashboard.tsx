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
  forbidden?: boolean;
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
  const workflowAccess = usePlatformCapability("workflow.submit");
  const accountAccess = usePlatformCapability("workspace.personal.access");
  const canViewAuditLog =
    !local && (auditAccess.allowed || (role ? hasRole(role as RoleName, Role.OPERATOR) : false));

  // A bare-node local server may not back an agent registry (capability false →
  // /api/agents 501s). Skip the fetch in that case to avoid a console error,
  // mirroring the audit-log skip above. Server mode always fetches.
  const localCaps = useLocalCapabilities();
  const canViewWorkflows = !local || localCaps?.workflows === true;
  const canViewAgents = !local || localCaps?.agents === true;

  const jobsQ = useQuery({
    queryKey: ["dashboard", "jobs"],
    queryFn: () => api.get<JobsResp>(local ? "/jobs" : "/jobs?summary=1"),
    refetchInterval: REFETCH_MS,
  });
  const workflowsQ = useQuery({
    queryKey: ["dashboard", "workflows"],
    enabled: canViewWorkflows,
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
          return { entries: [], forbidden: true };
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
  const agents = agentsQ.data?.agents;
  const loading = t("common.loading");
  const unavailable = t("dashboard.unavailable");
  const loadingPanel = <LoadingState>{loading}</LoadingState>;
  const unavailablePanel = (
    <p
      role="status"
      className="flex h-32 items-center justify-center text-sm text-muted-foreground"
    >
      {unavailable}
    </p>
  );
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

  // A slow history request must not be treated as an empty workspace.
  const noHistory = totalJobs === 0 && totalRuns === 0;
  const waitingForHistory = jobsQ.isPending || (canViewWorkflows && workflowsQ.isPending);
  const waitingForResources = canViewAgents && agentsQ.isPending;
  if (noHistory && !dashboardError && (waitingForHistory || waitingForResources)) {
    return (
      <PageShell className="kq-list-page kq-overview space-y-6" data-testid="dashboard">
        <PageHeader title={t("dashboard.title")} />
        <LoadingState>{t("common.loading")}</LoadingState>
      </PageShell>
    );
  }
  const showJobExample = jobsQ.isSuccess && totalJobs === 0;
  const showWorkflowExample =
    canViewWorkflows &&
    workflowsQ.isSuccess &&
    totalRuns === 0 &&
    (local || workflowAccess.allowed);
  const showThroughput =
    !partialJobs && (jobsQ.isPending || Boolean(jobsQ.error) || hourlyTotal > 0);

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  };

  return (
    <PageShell className="kq-list-page kq-overview space-y-6" data-testid="dashboard">
      <PageHeader
        title={t("dashboard.title")}
        mapAction={<FunctionMaps ids={["D01"]} />}
        flowTarget="d01.scope"
      />
      {dashboardError ? (
        <div className="text-sm text-status-failed" data-testid="dashboard-load-error" role="alert">
          {toUserFacingError(dashboardError, t("dashboard.loadFailed"))}
        </div>
      ) : null}

      {showJobExample || showWorkflowExample ? (
        <QuickStart
          onSubmitted={refresh}
          showJob={showJobExample}
          showWorkflow={showWorkflowExample}
          checkResources={!local && (!agentsQ.isSuccess || onlineAgentCount(agents) === 0)}
          canViewAccounts={accountAccess.allowed}
          collapsed={!noHistory}
        />
      ) : null}

      <div
        className={
          canViewWorkflows && canViewAgents
            ? "kq-stats grid grid-cols-2 gap-3 fluent:md:gap-4 xl:grid-cols-4"
            : "kq-stats grid grid-cols-2 gap-3 fluent:md:gap-4"
        }
      >
        <StatCard
          title={t("dashboard.activeJobs")}
          icon={ListTodo}
          tone="running"
          href={summary ? "/jobs?view=active" : undefined}
          value={!jobsQ.isSuccess || partialJobs ? "—" : (summary?.active ?? activeJobCount(jobs))}
          hint={
            jobsQ.isPending
              ? loading
              : jobsQ.isError
                ? unavailable
                : t(partialJobs ? "dashboard.partial" : "common.total", { count: totalJobs })
          }
          testId="stat-active-jobs"
        />
        {canViewWorkflows && (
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
              workflowsQ.isPending
                ? loading
                : workflowsQ.isError
                  ? unavailable
                  : t(partialRuns ? "dashboard.partial" : "common.total", { count: totalRuns })
            }
            testId="stat-active-workflows"
          />
        )}
        {canViewAgents && (
          <StatCard
            title={t("dashboard.agentsOnline")}
            href={canViewAgents && !local ? "/agents" : undefined}
            icon={Server}
            value={canViewAgents && agentsQ.isSuccess ? onlineAgentCount(agents) : "—"}
            hint={
              waitingForResources
                ? loading
                : !canViewAgents || !agentsQ.isSuccess
                  ? unavailable
                  : t("dashboard.monitoredAgents", { count: agentsQ.data.agents.length })
            }
            testId="stat-agents-online"
          />
        )}
        <StatCard
          title={t("dashboard.submissions24h")}
          icon={Activity}
          href={submissionSearch ? `/jobs?${submissionSearch}` : undefined}
          value={!jobsQ.isSuccess || partialJobs ? "—" : hourlyTotal}
          hint={
            jobsQ.isPending
              ? loading
              : jobsQ.isError || partialJobs
                ? unavailable
                : t("dashboard.hourlyBuckets")
          }
          testId="stat-throughput-total"
        />
      </div>
      <div
        className={
          showThroughput && canViewAgents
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
              {jobsQ.isPending ? (
                loadingPanel
              ) : jobsQ.isError ? (
                unavailablePanel
              ) : (
                <ThroughputChart data={buckets} />
              )}
            </CardContent>
          </section>
        ) : null}

        {canViewAgents && (
          <section className="kq-list-surface fluent:self-stretch" data-testid="agents-card">
            <CardHeader>
              <CardTitle className="kq-section-title">{t("dashboard.agents")}</CardTitle>
            </CardHeader>
            <CardContent>
              {waitingForResources ? (
                loadingPanel
              ) : canViewAgents && agentsQ.isSuccess ? (
                <AgentsTable agents={agentsQ.data.agents} />
              ) : (
                unavailablePanel
              )}
            </CardContent>
          </section>
        )}
      </div>
      {canViewAuditLog ? (
        <section className="kq-list-surface" data-testid="events-card">
          <CardHeader>
            <CardTitle className="kq-section-title">{t("dashboard.recentActivity")}</CardTitle>
          </CardHeader>
          <CardContent>
            {auditQ.isPending ? (
              loadingPanel
            ) : auditQ.isError ? (
              unavailablePanel
            ) : (
              <EventsList entries={auditQ.data.entries} forbidden={auditQ.data.forbidden} />
            )}
          </CardContent>
        </section>
      ) : null}
    </PageShell>
  );
}
