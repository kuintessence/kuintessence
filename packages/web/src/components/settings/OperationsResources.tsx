import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { useActiveOrganizationId } from "../../lib/active-organization";
import { useCpDashboard } from "../../lib/use-cp-dashboard";
import { toUserFacingError } from "../../lib/user-facing-error";
import { AgentRegistrationPage } from "../cp/AgentRegistrationPage";
import { CpAccountsPage } from "../cp/CpAccountsPage";
import { CpAgentsTable } from "../cp/CpAgentsTable";
import { CpQueuesPage } from "../cp/CpQueuesPage";
import { SoftwarePolicyTable } from "../cp/SoftwarePolicyTable";
import { FunctionMaps } from "../function-maps/FunctionMaps";
import { PageHeader } from "../ui/page";
import { RefreshButton } from "../ui/refresh-button";
import { OperationsAttentionCards } from "./OperationsAttentionCards";
import { PlatformUsersTable } from "./PlatformUsersTable";

const resourceAreas = [
  "overview",
  "clusters",
  "queues",
  "accounts",
  "software",
  "users",
  "registration",
] as const;
type ResourceArea = (typeof resourceAreas)[number];
export function isOperationsResourceArea(area: string): area is ResourceArea {
  return resourceAreas.some((candidate) => candidate === area);
}

export function OperationsResources({
  area,
  canManageAudit = false,
}: {
  area: ResourceArea;
  canManageAudit?: boolean;
}) {
  const organizationId = useActiveOrganizationId();
  return (
    <div className="space-y-5" data-testid="operations-resources">
      <Fragment key={`${area}:${organizationId ?? "all"}`}>
        {area === "overview" && <OperationsOverview />}
        {area === "clusters" && <CpAgentsTable registrationHref="/operations#registration" />}
        {area === "registration" && <AgentRegistrationPage resourceView="operator" />}
        {area === "queues" && <CpQueuesPage registrationHref="/operations#registration" />}
        {area === "accounts" && (
          <CpAccountsPage
            registrationHref="/operations#registration"
            mapAction={<FunctionMaps ids={["G29"]} />}
          />
        )}
        {area === "software" && <SoftwarePolicyTable canManage />}
        {area === "users" && <PlatformUsersTable canManageAudit={canManageAudit} />}
      </Fragment>
    </div>
  );
}

function OperationsOverview() {
  const { t } = useTranslation();
  const query = useCpDashboard();
  const k = query.data;
  const counts = [
    {
      label: "cp.nav.agents",
      value: k ? k.agentsHealthy + k.agentsSick + k.agentsOffline : null,
      href: "/operations#clusters",
    },
    {
      label: "cp.dashboard.kpi.agentsHealthy",
      value: k?.agentsHealthy,
      href: "/operations?status=healthy#clusters",
    },
    {
      label: "cp.dashboard.kpi.agentsOffline",
      value: k?.agentsOffline,
      href: "/operations?status=offline#clusters",
    },
    {
      label: "cp.dashboard.kpi.agentsSick",
      value: k?.agentsSick,
      href: "/operations?status=sick#clusters",
    },
  ];
  return (
    <div className="space-y-6">
      <PageHeader title={t("settings.operations.pageTitle")} />
      {query.error ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-status-failed">
          <span>{toUserFacingError(query.error, t("cp.dashboard.loadFailed"))}</span>
          <RefreshButton
            variant="outline"
            onClick={() => void query.refetch()}
            label={t("cp.common.refresh")}
          ></RefreshButton>
        </div>
      ) : null}
      <dl className="grid grid-cols-2 gap-5 md:grid-cols-4">
        {counts.map((item) => (
          <div key={item.label}>
            <dt className="text-sm text-muted-foreground">{t(item.label)}</dt>
            <dd className="mt-2 text-3xl font-semibold tabular-nums">
              <a
                className="rounded-sm hover:text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                href={item.href}
                aria-label={`${t(item.label)} ${query.error ? "—" : (item.value ?? "—")}`}
              >
                {query.error ? "—" : (item.value ?? "—")}
              </a>
            </dd>
          </div>
        ))}
      </dl>
      <OperationsAttentionCards />
    </div>
  );
}
