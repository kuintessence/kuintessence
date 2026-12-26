import { createFileRoute } from "@tanstack/react-router";
import { JobsPage } from "../components/jobs/JobsPage";
import type { JobView } from "../components/jobs/types";
import { ProtectedRoute } from "../components/ProtectedRoute";

export interface JobsSearch {
  submit?: true;
  agentId?: string;
  usecaseId?: string;
  view?: JobView["view"];
  from?: string;
  to?: string;
  center?: string;
  status?: "failed";
}

function parseJobsSearch(search: Record<string, unknown>): JobsSearch {
  const agentId = typeof search.agentId === "string" ? search.agentId.trim() : "";
  const usecaseId = typeof search.usecaseId === "string" ? search.usecaseId.trim() : "";
  const view = search.view;
  const { from, to, center } = search;
  const range =
    (view === "failures" || view === "submissions") &&
    typeof from === "string" &&
    typeof to === "string" &&
    Date.parse(from) < Date.parse(to);
  return {
    ...(search.submit === true ? { submit: true as const } : {}),
    ...(search.status === "failed" ? { status: "failed" } : {}),
    ...(view === "active" ? { view } : {}),
    ...(range ? { view, from, to, ...(typeof center === "string" ? { center } : {}) } : {}),
    ...(agentId && agentId.length <= 255 ? { agentId } : {}),
    ...(usecaseId && usecaseId.length <= 255 ? { usecaseId } : {}),
  };
}

function JobsRoutePage() {
  const { agentId, usecaseId, submit, view, from, to, center, status } = Route.useSearch();
  const jobView: JobView | undefined =
    view === "active" ? { view } : view && from && to ? { view, from, to, center } : undefined;
  const navigate = Route.useNavigate();
  return (
    <ProtectedRoute>
      <JobsPage
        key={agentId ?? "all-agents"}
        agentId={agentId}
        jobView={jobView}
        initialFailed={status === "failed"}
        onClearView={() => navigate({ search: { agentId, usecaseId }, replace: true })}
        usecaseId={usecaseId}
        submitRequested={submit}
        onClearSubmitRequest={() =>
          navigate({
            search: (current) => ({ ...current, usecaseId: undefined, submit: undefined }),
            replace: true,
          })
        }
        onClearAgentFilter={() => navigate({ search: {}, replace: true })}
      />
    </ProtectedRoute>
  );
}

export const Route = createFileRoute("/jobs")({
  validateSearch: parseJobsSearch,
  component: JobsRoutePage,
});
