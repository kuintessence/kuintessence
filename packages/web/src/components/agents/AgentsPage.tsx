import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { api } from "../../lib/api-client";
import { getAuthState } from "../../lib/auth";
import { isLocalMode } from "../../lib/local-mode";
import { toCapabilitySet, useMeCapabilities } from "../../lib/platform-capabilities";
import { toUserFacingError } from "../../lib/user-facing-error";
import { ListPageHeader } from "../ListPageHeader";
import { CollectionView } from "../ui/collection-view";
import { PageShell } from "../ui/page";
import { AgentCard, type AgentRow } from "./AgentCard";

export function AgentsPage() {
  const { t } = useTranslation();
  const auth = getAuthState();
  const local = isLocalMode();
  const capabilityState = useMeCapabilities(auth.isAuthenticated && !local);
  const capabilities = toCapabilitySet(capabilityState.data);
  const canOpenSsh = !local && capabilities.has("terminal.open");
  const agentsQ = useQuery({
    queryKey: ["agents-list"],
    queryFn: () => api.get<{ agents: AgentRow[] }>("/agents"),
    refetchInterval: 10_000,
  });

  const loadError = agentsQ.error;
  const agents = loadError ? [] : (agentsQ.data?.agents ?? []);
  const onlineCount = agents.filter((a) => a.status.toLowerCase() === "online").length;

  return (
    <PageShell className="kq-list-page" data-testid="agents-page">
      <ListPageHeader
        title={t("agents.title")}
        actions={
          <span
            className="font-mono text-[11px] fluent:font-sans fluent:text-sm text-muted-foreground tabular-nums"
            data-testid="agents-count"
          >
            {t("agents.countHint", {
              online: agentsQ.isSuccess ? onlineCount : "—",
              total: agentsQ.isSuccess ? agents.length : "—",
            })}
          </span>
        }
      />

      <div className="kq-list-surface fluent:[&_.kq-fill-row]:max-w-sm">
        <CollectionView
          errorTestId="agents-list-error"
          emptyTestId="agents-empty"
          emptyTitle={t("dashboard.noAgents")}
          emptyDescription={!local && t("quickStart.noAgents")}
          emptyActions={
            !local && capabilities.has("workspace.personal.access") ? (
              <Link
                to="/settings"
                hash="personal/execution-accounts"
                className="text-sm text-brand underline underline-offset-4"
              >
                {t("quickStart.checkAccounts")}
              </Link>
            ) : undefined
          }
          data={agents}
          columns={[{ accessorKey: "siteName", header: t("ui.name") }]}
          table={{ pageSize: 10 }}
          getKey={(agent) => agent.agentId}
          matches={(agent, query) =>
            [agent.agentId, agent.siteName, agent.schedulerType, agent.status]
              .join(" ")
              .toLocaleLowerCase()
              .includes(query)
          }
          renderItem={(agent) => <AgentCard agent={agent} canOpenSsh={canOpenSsh} />}
          loading={agentsQ.isLoading}
          error={loadError ? toUserFacingError(loadError, t("agents.loadFailed")) : undefined}
          onRetry={() => void agentsQ.refetch()}
          contentClassName="grid auto-rows-fr grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))] gap-3"
          data-testid="agents-grid"
        />
      </div>
    </PageShell>
  );
}
