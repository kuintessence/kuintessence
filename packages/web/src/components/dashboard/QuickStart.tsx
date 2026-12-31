import type { PlacementTrace } from "@kuintessence/shared/browser";
import { Link, useNavigate } from "@tanstack/react-router";
import { GitBranch, ListTodo, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import quickStartYaml from "../../../../../examples/workflows/quick-start.yaml?raw";
import { api } from "../../lib/api-client";
import { useJobSubmission } from "../../lib/use-job-submission";
import { useWorkspaceGuard } from "../../lib/use-workspace-guard";
import {
  failedWorkflowRunId,
  jobSubmissionError,
  toUserFacingError,
} from "../../lib/user-facing-error";
import { Button } from "../ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";

interface SubmitResp {
  runId: string;
  name?: string;
  status: string;
}

interface JobResp {
  id: string;
  name: string;
  status: string;
}

const DEMO_JOB_BODY = {
  name: "demo-hello",
  command: 'echo "hello from kq dashboard"',
  resources: { cpus: 1, memoryMb: 1024 },
};

export interface QuickStartProps {
  onSubmitted?: () => void;
  checkResources?: boolean;
  showJob?: boolean;
  showWorkflow?: boolean;
  canViewAccounts?: boolean;
  collapsed?: boolean;
}

export function QuickStart({
  onSubmitted,
  checkResources = false,
  showJob = true,
  showWorkflow = true,
  canViewAccounts = false,
  collapsed = false,
}: QuickStartProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const isCurrentView = useWorkspaceGuard();
  const sendJob = useJobSubmission();
  const submissionPending = useRef(false);
  const [busy, setBusy] = useState<"job" | "workflow" | null>(null);

  const [availability, setAvailability] = useState<
    "unknown" | "checking" | "ready" | "none" | "error"
  >("unknown");
  // Agent heartbeats cannot override a placement decision or a pending check.
  const showAvailability = checkResources || availability !== "unknown";
  const needsCheck = showAvailability && availability !== "ready";
  const checkButton = useRef<HTMLButtonElement>(null);
  const jobButton = useRef<HTMLButtonElement>(null);
  const focusSubmit = useRef(false);
  useEffect(() => {
    if (availability === "ready" && focusSubmit.current) {
      jobButton.current?.focus({ preventScroll: true });
      focusSubmit.current = false;
    }
  }, [availability]);
  async function previewJob() {
    if (availability === "checking") return;
    toast.dismiss("quick-start-preview");
    setAvailability("checking");
    try {
      const preview = await api.post<PlacementTrace>("/scheduler/preview-placement", DEMO_JOB_BODY);
      if (!isCurrentView()) return;
      focusSubmit.current = Boolean(
        preview.finalDecision?.agentId && document.activeElement === checkButton.current,
      );
      setAvailability(preview.finalDecision?.agentId ? "ready" : "none");
    } catch (error) {
      if (!isCurrentView()) return;
      setAvailability("error");
      toast.error(toUserFacingError(error, t("quickStart.checkFailed")), {
        id: "quick-start-preview",
      });
    }
  }

  async function submitJob() {
    if (submissionPending.current) return;
    submissionPending.current = true;
    setBusy("job");
    try {
      const r = await sendJob<JobResp>("/jobs", DEMO_JOB_BODY);
      if (!isCurrentView()) return;
      toast.success(t("quickStart.submittedJob", { id: r.id.slice(0, 8) }));
      onSubmitted?.();
      void navigate({ to: "/jobs/$jobId", params: { jobId: r.id } });
    } catch (err) {
      if (!isCurrentView()) return;
      toast.error(jobSubmissionError(err, t("quickStart.failedJob")), { duration: 10000 });
    } finally {
      submissionPending.current = false;
      if (isCurrentView()) setBusy(null);
    }
  }

  async function submitWorkflow() {
    if (submissionPending.current) return;
    submissionPending.current = true;
    setBusy("workflow");
    try {
      const r = await api.post<SubmitResp>("/workflows", { yaml: quickStartYaml });
      if (!isCurrentView()) return;
      toast.success(
        r.status === "awaiting_approval"
          ? t("workflows.run.awaitingApprovalNotice")
          : t("quickStart.startedWorkflow", { id: r.runId.slice(0, 8), count: 2 }),
      );
      onSubmitted?.();
      void navigate({ to: "/workflows/$runId", params: { runId: r.runId } });
    } catch (err) {
      if (!isCurrentView()) return;
      const runId = failedWorkflowRunId(err);
      if (runId) {
        toast.error(t("workflows.run.errors.placementFailed.title"));
        onSubmitted?.();
        void navigate({ to: "/workflows/$runId", params: { runId } });
        return;
      }
      toast.error(toUserFacingError(err, t("quickStart.failedWorkflow")));
    } finally {
      submissionPending.current = false;
      if (isCurrentView()) setBusy(null);
    }
  }

  const examples = (
    <div className="flex flex-wrap items-start gap-x-12 gap-y-5">
      {showWorkflow && (
        <div className="grid justify-items-start gap-2">
          <Button
            onClick={submitWorkflow}
            variant={needsCheck || !showJob ? "default" : "outline"}
            disabled={busy !== null}
            data-testid="quick-start-submit-workflow"
          >
            {busy === "workflow" ? <Loader2 className="animate-spin" /> : <GitBranch />}
            {t("quickStart.runHelloWorld")}
          </Button>
          <p className="text-sm text-muted-foreground">{t("quickStart.workflowHint")}</p>
        </div>
      )}
      {showJob && (
        <div className="grid justify-items-start gap-2">
          {needsCheck ? (
            <Button
              variant="outline"
              ref={checkButton}
              onClick={previewJob}
              disabled={busy !== null}
              aria-disabled={availability === "checking"}
              aria-busy={availability === "checking"}
            >
              {availability === "checking" ? <Loader2 className="animate-spin" /> : <ListTodo />}
              {t("quickStart.checkResources")}
            </Button>
          ) : (
            <Button
              ref={jobButton}
              onClick={submitJob}
              disabled={busy !== null}
              data-testid="quick-start-submit-job"
            >
              {busy === "job" ? <Loader2 className="animate-spin" /> : <ListTodo />}
              {t("quickStart.submitDemoJob")}
            </Button>
          )}
          <p role="status" className="max-w-prose text-sm text-muted-foreground">
            {showAvailability
              ? t(`quickStart.availability.${availability}`)
              : t("quickStart.description")}
          </p>
          {availability === "none" && (
            <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
              <Link to="/agents" className="text-brand underline underline-offset-4">
                {t("quickStart.checkAgents")}
              </Link>
              {canViewAccounts && (
                <Link
                  to="/settings"
                  hash="personal/execution-accounts"
                  className="text-brand underline underline-offset-4"
                >
                  {t("quickStart.checkAccounts")}
                </Link>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );

  if (collapsed) {
    return (
      <details>
        <summary className="cursor-pointer text-sm font-medium text-brand">
          {t(showJob ? "quickStart.tryJob" : "quickStart.tryWorkflow")}
        </summary>
        <div className="pt-3">{examples}</div>
      </details>
    );
  }

  return (
    <Card data-testid="quick-start">
      <CardHeader className="py-0">
        <CardTitle>{t("quickStart.title")}</CardTitle>
      </CardHeader>
      <CardContent className="pb-0">{examples}</CardContent>
    </Card>
  );
}
