import { Link } from "@tanstack/react-router";
import { CircleAlert, CopyPlus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { relativeFromNow } from "../../lib/format";
import { toUserFacingExecutionFailure } from "../../lib/user-facing-error";
import { Button } from "../ui/button";
import { canReuseJob, type JobDetail } from "./types";

interface JobOverviewTabProps {
  job: JobDetail | undefined;
  loading: boolean;
  onReuse?: (job: JobDetail) => void;
}

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="grid min-w-0 gap-1 py-3 sm:grid-cols-[8rem_minmax(0,1fr)] sm:items-start sm:gap-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-sm">{value ?? "—"}</dd>
    </div>
  );
}

function MonoValue({ value }: { value: string }) {
  return (
    <span className="block min-w-0 font-mono text-xs [overflow-wrap:anywhere]" title={value}>
      {value}
    </span>
  );
}

function CommandValue({ value }: { value: string }) {
  return (
    <code className="block max-h-32 min-w-0 overflow-auto whitespace-pre-wrap break-words px-2 py-1">
      {value}
    </code>
  );
}

export function JobOverviewTab({ job, loading, onReuse }: JobOverviewTabProps) {
  const { t, i18n } = useTranslation();
  const language = i18n?.resolvedLanguage ?? i18n?.language;
  if (loading || !job) {
    return <div className="text-sm text-muted-foreground">{t("common.loading")}</div>;
  }
  const cancelled = job.status.toLowerCase() === "cancelled";
  const neverDispatched =
    cancelled && job.dispatchEpoch === 0 && !job.agentId && !job.schedulerJobId;
  const failed = job.status.toLowerCase() === "failed";
  const recordedFailure = job.errorMessage ?? job.reason;
  const failureReason = recordedFailure
    ? toUserFacingExecutionFailure(recordedFailure, t("jobs.overview.failureUnavailable"))
    : t("jobs.overview.failureUnavailable");
  const schedulerReason = job.reason
    ? toUserFacingExecutionFailure(job.reason, t("jobs.overview.schedulerReasonUnavailable"))
    : null;
  const outOfMemory = /\bout[ _-]*of[ _-]*memory\b|\boom(?:[ _-]*kill(?:ed)?)?\b|内存不足/i.test(
    `${failureReason} ${schedulerReason ?? ""}`,
  );
  return (
    <div className="space-y-3" data-testid="job-overview-tab">
      {job.federationRunId ? (
        <Link
          to="/workflows/$runId"
          params={{ runId: job.federationRunId }}
          className="inline-flex rounded-md border px-3 py-2 text-sm font-medium hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {t("jobs.executionDetails")}
        </Link>
      ) : null}
      {failed ? (
        <section
          className="space-y-2 rounded-md border border-border p-3"
          data-testid="job-error-summary"
          aria-label={t("jobs.overview.failureDetails")}
        >
          <div className="flex items-center gap-2 text-sm font-medium text-status-failed">
            <CircleAlert className="h-4 w-4 shrink-0" />
            {t("jobs.overview.failureDetails")}
          </div>
          <p className="text-sm">
            {t(outOfMemory ? "jobs.reuse.outOfMemory" : "jobs.overview.failureGuidance")}
          </p>
          <details open={!outOfMemory} className="text-xs text-muted-foreground">
            <summary className="cursor-pointer">{t("jobs.reuse.diagnostics")}</summary>
            <p className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-foreground">
              {failureReason}
            </p>
            {job.exitCode !== null && job.exitCode !== undefined ? (
              <p>{t("jobs.overview.exitCode", { value: job.exitCode })}</p>
            ) : null}
          </details>
          {onReuse && canReuseJob(job) ? (
            <Button type="button" size="sm" onClick={() => onReuse(job)} data-testid="job-reuse">
              <CopyPlus />
              {t("jobs.reuse.action")}
            </Button>
          ) : null}
        </section>
      ) : null}
      {!failed && job.exitCode !== null && job.exitCode !== undefined ? (
        <p className="text-sm">{t("jobs.overview.exitCode", { value: job.exitCode })}</p>
      ) : null}
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">{t("jobs.overview.identifier")}</summary>
        <code className="mt-2 block select-all break-all">{job.id}</code>
      </details>
      <dl className="divide-y divide-border border-border empty:hidden">
        {job.usecasePackageName ? (
          <Field
            label={t("jobs.overview.usecase", { defaultValue: "Usecase" })}
            value={
              <MonoValue
                value={`${job.usecasePackageName}@${job.usecasePackageVersion ?? "unknown"}`}
              />
            }
          />
        ) : null}
        {job.appTemplateKey ? (
          <Field
            label={t("jobs.overview.app", { defaultValue: "Application" })}
            value={<MonoValue value={job.appTemplateKey} />}
          />
        ) : null}
        {job.softwareRequirements && job.softwareRequirements.length > 0 ? (
          <Field
            label={t("jobs.overview.software", { defaultValue: "Software" })}
            value={job.softwareRequirements
              .map((item) => `${item.name}${item.version ? `@${item.version}` : ""}`)
              .join(", ")}
          />
        ) : null}
        {job.command ? (
          <Field label={t("jobs.overview.command")} value={<CommandValue value={job.command} />} />
        ) : null}
      </dl>
      <dl className="divide-y divide-border border-border">
        {job.submittedBy && (
          <Field
            label={t("jobs.overview.submitterId")}
            value={<MonoValue value={job.submittedBy} />}
          />
        )}
        {job.schedulerQueueName && (
          <Field
            label={t("jobs.overview.schedulerQueue")}
            value={<MonoValue value={job.schedulerQueueName} />}
          />
        )}
        {job.queueId && (
          <Field label={t("jobs.overview.queueId")} value={<MonoValue value={job.queueId} />} />
        )}
        <Field
          label={t("jobs.overview.schedulerId")}
          value={job.schedulerJobId ? <MonoValue value={job.schedulerJobId} /> : "—"}
        />
        <Field
          label={t("jobs.overview.agent")}
          value={job.agentId ? <MonoValue value={job.agentId} /> : "—"}
        />
        {job.node ? (
          <Field label={t("jobs.overview.node")} value={<MonoValue value={job.node} />} />
        ) : null}
        {schedulerReason ? (
          <Field
            label={t("jobs.overview.schedulerReason")}
            value={<MonoValue value={schedulerReason} />}
          />
        ) : null}
      </dl>
      <dl className="divide-y divide-border border-border">
        <Field
          label={t("jobs.overview.submitted")}
          value={
            <>
              {relativeFromNow(job.submittedAt, undefined, language)}{" "}
              <time
                className="text-muted-foreground"
                dateTime={job.submittedAt}
                title={job.submittedAt}
              >
                ({new Date(job.submittedAt).toLocaleString(language)})
              </time>
            </>
          }
        />
        <Field
          label={t("jobs.overview.started")}
          value={
            neverDispatched
              ? t("jobs.overview.notStarted")
              : job.startedAt
                ? relativeFromNow(job.startedAt, undefined, language)
                : "—"
          }
        />
        <Field
          label={t(cancelled ? "jobs.overview.cancelledAt" : "jobs.overview.completed")}
          value={job.completedAt ? relativeFromNow(job.completedAt, undefined, language) : "—"}
        />
      </dl>
    </div>
  );
}
