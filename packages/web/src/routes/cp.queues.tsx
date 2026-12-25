import { createFileRoute } from "@tanstack/react-router";
import { CpManageBoundary } from "../components/cp/CpManageBoundary";
import { CpQueuesPage } from "../components/cp/CpQueuesPage";

export const Route = createFileRoute("/cp/queues")({
  validateSearch: (search: Record<string, unknown>) => {
    const queueId = typeof search.queueId === "number" ? String(search.queueId) : search.queueId;
    const provider = search.provider;
    if (
      typeof queueId === "string" &&
      queueId.length > 0 &&
      queueId.length <= 255 &&
      typeof provider === "string" &&
      provider.length > 0 &&
      provider.length <= 64
    ) {
      return { queueId, provider };
    }
    return {};
  },
  component: QueueRoute,
});

function QueueRoute() {
  const { queueId, provider } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <CpManageBoundary>
      <CpQueuesPage
        key={JSON.stringify([provider, queueId])}
        target={queueId && provider ? { queueId, provider } : undefined}
        onClearTarget={() => navigate({ search: {}, replace: true })}
      />
    </CpManageBoundary>
  );
}
