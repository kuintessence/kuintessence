import { Link } from "@tanstack/react-router";
import {
  AlertCircle,
  ArrowUpRight,
  Boxes,
  Container,
  DatabaseZap,
  Network,
  RefreshCw,
  ServerCog,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { getAuthState } from "../../lib/auth";
import { useCpAgents } from "../../lib/use-cp-agents";
import { useCpSoftwareOverview } from "../../lib/use-cp-software";
import { FunctionMaps } from "../function-maps/FunctionMaps";
import { acquisitionState, infrastructureRuntime } from "../function-maps/runtime";
import { Button } from "../ui/button";
import { PageHeader } from "../ui/page";
import { KpiTile } from "./KpiTile";

const LINKS = [
  { to: "/cp/software", key: "software", icon: DatabaseZap },
  { to: "/cp/queues", key: "queues", icon: Boxes },
  { to: "/cp/agent-registration", key: "registration", icon: Network },
  { to: "/cp/accounts", key: "accounts", icon: ServerCog },
  { to: "/settings", key: "sandbox", icon: Container },
] as const;

export function CpInfrastructurePage() {
  const { t } = useTranslation();
  const agentsQuery = useCpAgents();
  const softwareQuery = useCpSoftwareOverview();
  const agents = agentsQuery.data ?? [];
  const summary = softwareQuery.data?.summary;
  const hasError = agentsQuery.isError || softwareQuery.isError;
  const role = getAuthState().role;
  const canManagePlatform = role === "platform_admin" || role === "super_admin";

  const retryFailed = () => {
    if (agentsQuery.isError) void agentsQuery.refetch();
    if (softwareQuery.isError) void softwareQuery.refetch();
  };

  return (
    <div className="space-y-5" data-testid="cp-infrastructure-page">
      <PageHeader
        title={t("cp.infrastructure.title")}
        subtitle={t("cp.infrastructure.subtitle")}
        mapAction={
          <FunctionMaps
            ids={["G05"]}
            runtime={{
              ...infrastructureRuntime({
                agents: agentsQuery.data,
                overview: softwareQuery.data,
                state: acquisitionState(agentsQuery),
                overviewState: acquisitionState(softwareQuery),
                fetchedAt: agentsQuery.dataUpdatedAt,
                overviewFetchedAt: softwareQuery.dataUpdatedAt,
              }),
              refresh: () => {
                void agentsQuery.refetch();
                void softwareQuery.refetch();
              },
              refreshing: agentsQuery.isFetching || softwareQuery.isFetching,
            }}
          />
        }
      />
      {hasError ? (
        <div
          className="flex flex-wrap items-center justify-between gap-3 p-4"
          data-testid="cp-infrastructure-error"
          role="alert"
        >
          <div className="flex min-w-0 items-start gap-3">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-status-failed" />
            <div>
              <p className="text-sm font-medium">{t("cp.infrastructure.loadError")}</p>
              <p className="text-xs text-muted-foreground">
                {t("cp.infrastructure.loadErrorDescription")}
              </p>
            </div>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={retryFailed}>
            <RefreshCw />
            {t("common.retry")}
          </Button>
        </div>
      ) : null}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <KpiTile
          title={t("cp.infrastructure.agents")}
          value={agentsQuery.isSuccess ? agents.length : "--"}
        />
        <KpiTile
          title={t("cp.infrastructure.clusters")}
          value={softwareQuery.isSuccess ? (summary?.clusters ?? 0) : "--"}
        />
        <KpiTile
          title={t("cp.infrastructure.software")}
          value={softwareQuery.isSuccess ? (summary?.installedSpecs ?? 0) : "--"}
        />
      </div>
      <div className="grid gap-x-3 md:grid-cols-2 xl:grid-cols-3">
        {LINKS.map(({ to, key, icon: Icon }) =>
          key === "sandbox" && !canManagePlatform ? (
            <div
              key={key}
              className="flex min-h-16 items-center gap-3 border-b border-border py-3 text-muted-foreground"
              data-testid="cp-infrastructure-sandbox-restricted"
            >
              <Icon className="size-5 shrink-0" aria-hidden />
              <span className="min-w-0">
                <span className="block text-sm font-semibold">
                  {t(`cp.infrastructure.link.${key}.title`)}
                </span>
                <span className="mt-1 block text-xs leading-5 text-muted-foreground">
                  {t("cp.infrastructure.link.sandbox.restricted")}
                </span>
              </span>
            </div>
          ) : (
            <Link
              key={key}
              to={to}
              hash={key === "sandbox" ? "security/sandbox-security" : undefined}
              className="flex min-h-16 items-center gap-3 border-b border-border py-3 transition-colors hover:text-brand"
            >
              <Icon className="size-5 shrink-0 text-brand" aria-hidden />
              <span className="min-w-0 text-sm font-semibold">
                {t(`cp.infrastructure.link.${key}.title`)}
              </span>
              <ArrowUpRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            </Link>
          ),
        )}
      </div>
    </div>
  );
}
