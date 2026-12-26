import { Role } from "@kuintessence/shared/browser";
import { useQuery } from "@tanstack/react-query";
import { BellRing, ClipboardCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useActiveOrganizationId } from "../../lib/active-organization";
import { api, listSoftwareAccessRequests } from "../../lib/api-client";
import { getAuthState } from "../../lib/auth";
import {
  listSandboxAgentSecurityViews,
  listSandboxMappingReviewQueue,
  type SandboxAgentSecurityView,
} from "../../lib/sandbox-client";
import {
  AttentionOverviewCard,
  type AttentionOverviewItem,
} from "../dashboard/AttentionOverviewCard";

interface PlatformAttentionSnapshot {
  pendingSoftwareRequests: number | null;
  pendingStorageRequests: number | null;
  pendingAccountMappings: number | null;
  sandboxAgents: SandboxAgentSecurityView[] | null;
  authorizationDeadLetters: number | null;
  authorizationDiffs: number | null;
  approvalsPartialFailure: boolean;
  alertsPartialFailure: boolean;
}

interface StorageQuotaRequestsResponse {
  requests: Array<{ status: string }>;
}

interface AuthzReadinessResponse {
  success: true;
  data: {
    outbox: { dead: number };
    shadowDiffs: number;
  };
}

function settledValue<T>(result: PromiseSettledResult<T>): T | null {
  return result.status === "fulfilled" ? result.value : null;
}

function canManagePlatformAttention(role: string | null): boolean {
  return role === Role.PLATFORM_ADMIN || role === Role.SUPER_ADMIN;
}

async function getPlatformAttentionSnapshot(
  canManagePlatform: boolean,
  organizationId: string | null,
): Promise<PlatformAttentionSnapshot> {
  if (!canManagePlatform) {
    const [agentsResult, mappingsResult] = await Promise.allSettled([
      listSandboxAgentSecurityViews(),
      listSandboxMappingReviewQueue(),
    ]);
    const allAgents = settledValue(agentsResult);
    const accountMappings = settledValue(mappingsResult);
    const sandboxAgents = organizationId
      ? allAgents?.filter((agent) => agent.providerOrgId === organizationId)
      : allAgents;
    return {
      pendingSoftwareRequests: null,
      pendingStorageRequests: null,
      pendingAccountMappings: accountMappings?.length ?? null,
      sandboxAgents: sandboxAgents ?? null,
      authorizationDeadLetters: null,
      authorizationDiffs: null,
      approvalsPartialFailure: mappingsResult.status === "rejected",
      alertsPartialFailure: agentsResult.status === "rejected",
    };
  }
  const results = await Promise.allSettled([
    listSoftwareAccessRequests({ status: "pending" }),
    api.get<StorageQuotaRequestsResponse>(
      "/admin/storage/quota-requests?scope=cloud&scopeId=global",
    ),
    listSandboxMappingReviewQueue(),
    listSandboxAgentSecurityViews(),
    api.get<AuthzReadinessResponse>("/admin/authz/readiness"),
  ]);
  const softwareRequests = settledValue(results[0]);
  const storageRequests = settledValue(results[1]);
  const accountMappings = settledValue(results[2]);
  const allAgents = settledValue(results[3]);
  const sandboxAgents = organizationId
    ? allAgents?.filter((agent) => agent.providerOrgId === organizationId)
    : allAgents;
  const authz = settledValue(results[4]);

  return {
    pendingSoftwareRequests: softwareRequests?.length ?? null,
    pendingStorageRequests:
      storageRequests?.requests.filter((request) => request.status === "pending").length ?? null,
    pendingAccountMappings: accountMappings?.length ?? null,
    sandboxAgents: sandboxAgents ?? null,
    authorizationDeadLetters: authz?.data.outbox.dead ?? null,
    authorizationDiffs: authz?.data.shadowDiffs ?? null,
    approvalsPartialFailure: results.slice(0, 3).some((result) => result.status === "rejected"),
    alertsPartialFailure: results.slice(3).some((result) => result.status === "rejected"),
  };
}

export function OperationsAttentionCards() {
  const { t } = useTranslation();
  const organizationId = useActiveOrganizationId();
  const canManagePlatform = canManagePlatformAttention(getAuthState().role);
  const query = useQuery({
    queryKey: [
      "platform-operations-attention",
      canManagePlatform ? "manage" : "observe",
      organizationId ?? "all",
    ],
    queryFn: () => getPlatformAttentionSnapshot(canManagePlatform, organizationId),
    refetchInterval: 30_000,
    retry: false,
  });
  const snapshot = query.data;
  const approvals: AttentionOverviewItem[] = [
    {
      key: "software",
      label: t("settings.operations.attention.approvals.software"),
      count: snapshot?.pendingSoftwareRequests ?? null,
      href: "/software#access-requests",
      external: true,
    },
    {
      key: "storage",
      label: t("settings.operations.attention.approvals.storage"),
      count: snapshot?.pendingStorageRequests ?? null,
      href: "/operations?review=storage#metering",
    },
    {
      key: "accounts",
      label: t("settings.operations.attention.approvals.accounts"),
      count: snapshot?.pendingAccountMappings ?? null,
      href: "/operations?review=accounts#accounts",
      external: true,
    },
  ];
  function sandboxAlert(readiness: "critical" | "degraded") {
    const agents = snapshot?.sandboxAgents?.filter(
      (agent) =>
        agent.sandboxCapabilities?.enabled !== false && agent.sandboxReadiness === readiness,
    );
    return {
      count: agents?.length ?? null,
      href: canManagePlatform ? `/operations?review=${readiness}#security` : undefined,
      details: canManagePlatform
        ? undefined
        : agents?.map((agent) => ({
            id: agent.agentId,
            label: agent.siteName || agent.agentId,
          })),
    };
  }
  const alerts: AttentionOverviewItem[] = [
    {
      key: "sandboxCritical",
      label: t("settings.operations.attention.alerts.sandboxCritical"),
      ...sandboxAlert("critical"),
    },
    {
      key: "sandboxDegraded",
      label: t("settings.operations.attention.alerts.sandboxDegraded"),
      ...sandboxAlert("degraded"),
    },
    ...(canManagePlatform
      ? [
          {
            key: "authzDeadLetters",
            label: t("settings.operations.attention.alerts.authzDeadLetters"),
            count: snapshot?.authorizationDeadLetters ?? null,
            href: "/operations?review=dead#security",
          },
          {
            key: "authzDiffs",
            label: t("settings.operations.attention.alerts.authzDiffs"),
            count: snapshot?.authorizationDiffs ?? null,
            href: "/operations?review=diffs#security",
          },
        ]
      : []),
  ];
  const queryFailed = Boolean(query.error);

  return (
    <section
      className="grid items-start gap-3 xl:grid-cols-2"
      aria-label={t("settings.operations.attention.label")}
    >
      {canManagePlatform || getAuthState().role === "operator" ? (
        <AttentionOverviewCard
          compact
          title={t("settings.operations.attention.approvals.title")}
          icon={ClipboardCheck}
          items={
            canManagePlatform ? approvals : approvals.filter((item) => item.key === "accounts")
          }
          emptyLabel={t("settings.operations.attention.approvals.empty")}
          partialFailureLabel={t("settings.operations.attention.partialFailure")}
          partialFailure={queryFailed || Boolean(snapshot?.approvalsPartialFailure)}
          tone="pending"
          testId="operations-approval-attention"
        />
      ) : null}
      <AttentionOverviewCard
        compact
        title={t("settings.operations.attention.alerts.title")}
        icon={BellRing}
        items={alerts}
        emptyLabel={t("settings.operations.attention.alerts.empty")}
        partialFailureLabel={t("settings.operations.attention.partialFailure")}
        partialFailure={queryFailed || Boolean(snapshot?.alertsPartialFailure)}
        tone="failed"
        testId="operations-alert-attention"
      />
    </section>
  );
}
