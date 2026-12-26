import { createFileRoute } from "@tanstack/react-router";
import { CpManageBoundary } from "../components/cp/CpManageBoundary";
import { CpQueuesPage } from "../components/cp/CpQueuesPage";

export const Route = createFileRoute("/cp/queues")({
  validateSearch: (search: Record<string, unknown>) => {
    const provider = search.provider;
    if (typeof provider !== "string" || !provider || provider.length > 64) return {};
    const queueId = typeof search.queueId === "number" ? String(search.queueId) : search.queueId;
    if (typeof queueId === "string" && queueId && queueId.length <= 255) {
      return { queueId, provider };
    }
    const agentId = typeof search.agentId === "number" ? String(search.agentId) : search.agentId;
    if (typeof agentId === "string" && agentId && agentId.length <= 255) {
      return { agentId, provider };
    }
    return {};
  },
  component: QueueRoute,
});

function QueueRoute() {
  const { queueId, agentId, provider } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <CpManageBoundary>
      <CpQueuesPage
        key={queueId ? JSON.stringify([provider, queueId]) : undefined}
        agentTarget={agentId && provider ? { agentId, provider } : undefined}
        target={queueId && provider ? { queueId, provider } : undefined}
        onClearTarget={() => navigate({ search: {}, replace: true })}
      />
    </CpManageBoundary>
  );
}
