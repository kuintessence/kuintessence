import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/cp/software")({
  validateSearch: (search: Record<string, unknown>): { agentId?: string } => ({
    agentId: typeof search.agentId === "string" ? search.agentId : undefined,
  }),
});
