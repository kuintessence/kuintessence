import { createFileRoute, useRouterState } from "@tanstack/react-router";
import { DataMarketPage } from "../components/data-market/DataMarketPage";
import { ProtectedRoute } from "../components/ProtectedRoute";
import { cloudHistoryScope } from "../lib/cloud-browser-history";

export const Route = createFileRoute("/data-market")({
  component: DataMarketRoute,
});

function DataMarketRoute() {
  const lookup = useRouterState({ select: (state) => state.location.state.datasetLookup });
  return (
    <ProtectedRoute>
      <DataMarketPage initialSearch={lookup?.scope === cloudHistoryScope() ? lookup.query : ""} />
    </ProtectedRoute>
  );
}
