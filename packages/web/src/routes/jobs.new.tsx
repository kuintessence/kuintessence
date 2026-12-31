import { useQuery } from "@tanstack/react-query";
import { createFileRoute, useBlocker, useRouterState } from "@tanstack/react-router";
import { useContext, useRef } from "react";
import { useTranslation } from "react-i18next";
import { JobSubmissionReceipt } from "../components/jobs/JobsPage";
import { SubmitJobPage } from "../components/jobs/SubmitJobPage";
import { canReuseJob, type JobDetail } from "../components/jobs/types";
import { SchedulingForm } from "../components/SchedulingOrganization";
import { Button } from "../components/ui/button";
import { useActiveOrganizationId } from "../lib/active-organization";
import { api } from "../lib/api-client";
import { getAuthState } from "../lib/auth";
import { useOrganizationChangeGuard } from "../lib/organization-change-guard";

export const Route = createFileRoute("/jobs/new")({
  validateSearch: (search) => ({
    ...(search.picker === true ? { picker: true as const } : {}),
    ...(typeof search.retryId === "string" && /^[\w-]{1,255}$/.test(search.retryId)
      ? { retryId: search.retryId, fromDetail: search.fromDetail === true }
      : {}),
  }),
  component: () => (
    <SchedulingForm>
      <NewJobRoute />
    </SchedulingForm>
  ),
});

function NewJobRoute() {
  const { t } = useTranslation();
  const { picker, usecaseId, retryId, fromDetail, submit, ...filters } = Route.useSearch();
  const navigate = Route.useNavigate();
  const mapSection = useRouterState({
    select: (state) => state.location.state.jobListOrigin?.mapSection,
  });
  const remember = useContext(JobSubmissionReceipt);
  const organization = useActiveOrganizationId();
  const submitting = useRef(false);
  useOrganizationChangeGuard(
    () => false,
    () => submitting.current,
  );
  useBlocker({
    shouldBlockFn: () => submitting.current,
    enableBeforeUnload: () => submitting.current,
  });
  const original = useQuery({
    queryKey: ["job-reuse", retryId, organization, getAuthState().email],
    queryFn: () => api.get<JobDetail>(`/jobs/${retryId}`),
    enabled: Boolean(retryId),
    retry: false,
  });

  function returnToJobs() {
    if (fromDetail && retryId) {
      return navigate({ to: "/jobs/$jobId", params: { jobId: retryId }, replace: true });
    }
    return navigate({ to: "/jobs", search: filters, replace: true });
  }

  if (retryId && original.isPending) return <p role="status">{t("common.loading")}</p>;
  if (retryId && (original.isError || !original.data || !canReuseJob(original.data))) {
    return (
      <div className="space-y-3 py-5">
        <p role="alert">{t("jobs.reuse.unavailable")}</p>
        <Button variant="outline" onClick={returnToJobs}>
          {t("common.back")}
        </Button>
      </div>
    );
  }

  return (
    <SubmitJobPage
      initialSection={mapSection}
      requestedUsecaseId={retryId ? undefined : usecaseId}
      sourceJob={original.data}
      openUsecasePickerOnOpen={picker}
      onClose={returnToJobs}
      onBusyChange={(pending) => {
        submitting.current = pending;
      }}
      onSubmitted={(created) => {
        if (fromDetail && retryId) {
          return navigate({ to: "/jobs/$jobId", params: { jobId: created.id }, replace: true });
        }
        remember?.(created);
        return returnToJobs();
      }}
    />
  );
}
