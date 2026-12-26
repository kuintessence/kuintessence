import { useQuery } from "@tanstack/react-query";
import { BellRing, ClipboardCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useActiveOrganizationId } from "../../lib/active-organization";
import { getSoftwareOverview } from "../../lib/cp-client";
import { dataMarketClient } from "../../lib/data-market-client";
import { usePlatformCapability } from "../../lib/platform-capabilities";
import { listSandboxMappingReviewQueue } from "../../lib/sandbox-client";
import {
  AttentionOverviewCard,
  type AttentionOverviewItem,
} from "../dashboard/AttentionOverviewCard";

interface CpAttentionCardsProps {
  windowFrom?: string;
  windowTo?: string;
  failedJobs: number | null;
  sickAgents: number | null;
  offlineAgents: number | null;
}

interface CpApprovalSnapshot {
  accountMappings: number | null;
  preinstalledMappings: number | null;
  partialFailure: boolean;
}

function settledValue<T>(result: PromiseSettledResult<T>): T | null {
  return result.status === "fulfilled" ? result.value : null;
}

async function getCpApprovalSnapshot(): Promise<CpApprovalSnapshot> {
  const results = await Promise.allSettled([
    listSandboxMappingReviewQueue(),
    getSoftwareOverview(),
  ]);
  const accountMappings = settledValue(results[0]);
  const softwareOverview = settledValue(results[1]);

  return {
    accountMappings: accountMappings?.length ?? null,
    preinstalledMappings:
      softwareOverview?.agents.reduce(
        (sum, agent) =>
          sum + agent.preinstalledMappings.filter((mapping) => mapping.auditedAt == null).length,
        0,
      ) ?? null,
    partialFailure: results.some((result) => result.status === "rejected"),
  };
}

export function CpAttentionCards({
  windowFrom,
  windowTo,
  failedJobs,
  sickAgents,
  offlineAgents,
}: CpAttentionCardsProps) {
  const { t } = useTranslation();
  const management = usePlatformCapability("workspace.provider.manage");
  const organizationId = useActiveOrganizationId();
  const query = useQuery({
    queryKey: ["cp-operations-attention", organizationId],
    queryFn: getCpApprovalSnapshot,
    refetchInterval: 30_000,
    retry: false,
    enabled: management.allowed,
  });
  const pendingAccess = useQuery({
    queryKey: ["cp-data", organizationId, "access-requests", "pending", { limit: 1 }],
    queryFn: () => dataMarketClient.cpAccessRequests({ status: "pending", limit: 1 }),
    enabled: management.allowed && Boolean(organizationId),
    refetchInterval: 30_000,
    retry: false,
  });
  const snapshot = query.data;
  const approvals: AttentionOverviewItem[] = [
    {
      key: "accounts",
      label: t("cp.dashboard.attention.approvals.accounts"),
      count: snapshot?.accountMappings ?? null,
      href: "/cp/accounts?review=accounts",
    },
    {
      key: "software",
      label: t("cp.dashboard.attention.approvals.software"),
      count: snapshot?.preinstalledMappings ?? null,
      href: "/cp/software",
    },
  ];
  if (organizationId && (pendingAccess.isError || pendingAccess.data?.total !== 0)) {
    approvals.push({
      key: "data",
      label: t("cp.dashboard.attention.approvals.data"),
      count: pendingAccess.isError ? null : (pendingAccess.data?.total ?? null),
      href: "/cp/data?status=pending#data-requests",
    });
  }
  const center = organizationId ?? "current";
  const failures =
    windowFrom && windowTo
      ? new URLSearchParams({
          status: "failed",
          view: "failures",
          center,
          from: windowFrom,
          to: windowTo,
        })
      : null;
  const alerts: AttentionOverviewItem[] = [
    {
      key: "failedJobs",
      label: t("cp.dashboard.attention.alerts.failedJobs"),
      count: failedJobs,
      href: failures ? `/jobs?${failures}` : undefined,
    },
    {
      key: "sickAgents",
      label: t("cp.dashboard.attention.alerts.sickAgents"),
      count: sickAgents,
      href: management.allowed ? "/cp/agents?status=sick" : undefined,
    },
    {
      key: "offlineAgents",
      label: t("cp.dashboard.attention.alerts.offlineAgents"),
      count: offlineAgents,
      href: management.allowed ? "/cp/agents?status=offline" : undefined,
    },
  ];
  const partialFailure =
    Boolean(query.error) || Boolean(snapshot?.partialFailure) || pendingAccess.isError;

  return (
    <section
      className={`kq-ops-alerts grid items-start gap-3 ${management.allowed ? "xl:grid-cols-2" : ""}`}
      aria-label={t("cp.dashboard.attention.label")}
    >
      {management.allowed ? (
        <AttentionOverviewCard
          title={t("cp.dashboard.attention.approvals.title")}
          icon={ClipboardCheck}
          items={approvals}
          emptyLabel={t("cp.dashboard.attention.approvals.empty")}
          partialFailureLabel={t("cp.dashboard.attention.partialFailure")}
          partialFailure={partialFailure}
          tone="pending"
          testId="cp-approval-attention"
        />
      ) : null}
      <AttentionOverviewCard
        title={t("cp.dashboard.attention.alerts.title")}
        icon={BellRing}
        items={alerts}
        note={
          !management.allowed && management.ready
            ? t("cp.dashboard.attention.alerts.readOnly")
            : undefined
        }
        emptyLabel={t("cp.dashboard.attention.alerts.empty")}
        partialFailureLabel={t("cp.dashboard.attention.partialFailure")}
        partialFailure={false}
        tone="failed"
        testId="cp-alert-attention"
      />
    </section>
  );
}
