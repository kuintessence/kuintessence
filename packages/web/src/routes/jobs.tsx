import {
  createFileRoute,
  Outlet,
  redirect,
  useMatch,
  useRouterState,
} from "@tanstack/react-router";
import { type JobListOrigin, JobsPage } from "../components/jobs/JobsPage";
import type { JobView } from "../components/jobs/types";
import { ProtectedRoute } from "../components/ProtectedRoute";

// Keep the return position across a reload without putting a private search in the URL.
declare module "@tanstack/history" {
  interface HistoryState {
    jobListOrigin?: JobListOrigin;
  }
}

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
  const { agentId, view, from, to, center, status } = Route.useSearch();
  const submitting = useMatch({ from: "/jobs/new", shouldThrow: false });
  const origin = useRouterState({ select: (state) => state.location.state.jobListOrigin });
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
        onClearView={() => navigate({ search: { agentId }, replace: true })}
        origin={submitting ? origin : undefined}
        onStartSubmission={(options, jobListOrigin) =>
          navigate({
            to: "/jobs/new",
            state: { jobListOrigin },
            // The diagram query is a one-time entrance, not part of the list filters.
            search: { agentId, view, from, to, center, status, ...options },
          })
        }
        submission={submitting ? <Outlet /> : null}
        onClearAgentFilter={() => navigate({ search: {}, replace: true })}
      />
    </ProtectedRoute>
  );
}

export const Route = createFileRoute("/jobs")({
  validateSearch: parseJobsSearch,
  beforeLoad: ({ location, search }) => {
    if (location.pathname === "/jobs" && (search.submit || search.usecaseId)) {
      throw redirect({ to: "/jobs/new", search: { ...search, submit: undefined }, replace: true });
    }
  },
  component: JobsRoutePage,
});
