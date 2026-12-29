import { useTranslation } from "react-i18next";
import { type JobDetail, requestedResources } from "./types";

interface JobResourcesTabProps {
  job: JobDetail | undefined;
  loading: boolean;
}

function fmtMem(mb: number | undefined): string {
  if (!mb) return "—";
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GiB`;
  return `${mb} MiB`;
}

export function JobResourcesTab({ job, loading }: JobResourcesTabProps) {
  const { t } = useTranslation();
  if (loading || !job) {
    return <div className="text-sm text-muted-foreground">{t("common.loading")}</div>;
  }
  const resources = requestedResources(job);
  return (
    <div className="space-y-3" data-testid="job-resources-tab">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))] gap-3 text-sm">
        <div className="min-w-0">
          <div className="text-xs uppercase text-muted-foreground">
            {t("jobs.resources.cpu", { defaultValue: "Requested CPU" })}
          </div>
          <div className="mt-1 text-2xl font-semibold tabular-nums">{resources.cpus ?? "—"}</div>
        </div>
        <div className="min-w-0">
          <div className="text-xs uppercase text-muted-foreground">
            {t("jobs.resources.memory", { defaultValue: "Requested memory" })}
          </div>
          <div className="mt-1 text-2xl font-semibold tabular-nums">
            {fmtMem(resources.memoryMb)}
          </div>
        </div>
        <div className="min-w-0">
          <div className="text-xs uppercase text-muted-foreground">{t("jobs.resources.nodes")}</div>
          <div className="mt-1 text-2xl font-semibold tabular-nums">
            {job.schedulerLimits?.nodeCount ?? t("jobs.resources.defaultNodes")}
          </div>
        </div>
        {typeof resources.gpus === "number" && (
          <div className="min-w-0">
            <div className="text-xs uppercase text-muted-foreground">
              {t("jobs.resources.gpus")}
            </div>
            <div className="mt-1 text-2xl font-semibold tabular-nums">{resources.gpus}</div>
          </div>
        )}
      </div>
    </div>
  );
}
