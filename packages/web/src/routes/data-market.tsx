import { createFileRoute, useRouterState } from "@tanstack/react-router";
import { DataMarketPage } from "../components/data-market/DataMarketPage";
import { ProtectedRoute } from "../components/ProtectedRoute";
import { cloudHistoryScope } from "../lib/cloud-browser-history";

export const Route = createFileRoute("/data-market")({
  component: DataMarketRoute,
});

function DataMarketRoute() {
  const navigate = Route.useNavigate();
  const lookup = useRouterState({ select: (state) => state.location.state.datasetLookup });
  const scope = cloudHistoryScope();
  const saved = lookup?.scope === scope ? lookup : undefined;
  return (
    <ProtectedRoute>
      <DataMarketPage
        key={scope}
        initialSearch={saved?.query}
        location={saved}
        onLookupCloud={(query) => {
          void navigate({ to: "/files", state: { cloudLocation: { scope, prefix: "", query } } });
        }}
      />
    </ProtectedRoute>
  );
}
