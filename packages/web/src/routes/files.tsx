import { createFileRoute, useRouterState } from "@tanstack/react-router";
import { FilesPage } from "../components/files/FilesPage";
import { ProtectedRoute } from "../components/ProtectedRoute";
import { cloudHistoryScope } from "../lib/cloud-browser-history";

export const Route = createFileRoute("/files")({
  validateSearch: (search: Record<string, unknown>): { quotaRequest?: string } => {
    if (search.quotaRequest === undefined) return {};
    return { quotaRequest: typeof search.quotaRequest === "string" ? search.quotaRequest : "" };
  },
  component: FilesRoute,
});

function FilesRoute() {
  const { quotaRequest } = Route.useSearch();
  const navigate = Route.useNavigate();
  const entry = useRouterState({ select: (state) => state.location.state });
  const folder = entry.cloudLocation;
  return (
    <ProtectedRoute>
      <FilesPage
        quotaRequest={quotaRequest}
        historyEntry={entry.__TSR_key}
        historyFolder={folder?.scope === cloudHistoryScope() ? folder : undefined}
        onBrowseFolder={(prefix, selected) => {
          void navigate({
            search: (current) => current,
            state: { cloudLocation: { scope: cloudHistoryScope(), prefix, query: "", selected } },
            resetScroll: false,
          });
        }}
        onLookupDataset={(query) => {
          void navigate({
            to: "/data-market",
            hash: "private",
            state: { datasetLookup: { scope: cloudHistoryScope(), query } },
          });
        }}
        onClearQuotaRequest={() =>
          navigate({
            search: (current) => ({ ...current, quotaRequest: undefined }),
            hash: true,
            replace: true,
            resetScroll: false,
          })
        }
      />
    </ProtectedRoute>
  );
}
