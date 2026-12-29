import { createFileRoute } from "@tanstack/react-router";
import { FilesPage } from "../components/files/FilesPage";
import { ProtectedRoute } from "../components/ProtectedRoute";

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
  return (
    <ProtectedRoute>
      <FilesPage
        quotaRequest={quotaRequest}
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
