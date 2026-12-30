import type { JobSubmit } from "@kuintessence/shared/browser";
import { Loader2, SearchCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { usePlacementPreview } from "../../lib/use-placement-preview";
import { toUserFacingError } from "../../lib/user-facing-error";
import { Button } from "../ui/button";
import { PlacementPipelineView } from "./PlacementPipelineView";

/**
 * pre-submit placement preview panel.
 *
 * Wraps the `usePlacementPreview` mutation and the `PlacementPipelineView`
 * stepper. Callers (the SubmitJobPage) pass the latest user-edited job
 * spec via `getJobSpec`, plus a flag controlling whether the panel is
 * allowed to fire (e.g. don't preview an obviously-empty form).
 *
 * The panel intentionally does NOT auto-refresh on every keystroke —
 * placement runs server-side filters that may be expensive, so the user
 * explicitly clicks "Check available resources" when they want a new trace.
 */
export interface PlacementPreviewPanelProps {
  /** Returns the current draft job spec, or null when the form is invalid. */
  getJobSpec: () => JobSubmit | null | Promise<JobSubmit | null>;
  canPreview?: boolean;
  onStatusChange?: (status: "checking" | "blocked" | null) => void;
  /** Optional click handler to drill into a specific agent. */
  onAgentPick?: (agentId: string) => void;
}

export function PlacementPreviewPanel({
  canPreview = true,
  onStatusChange,
  getJobSpec,
  onAgentPick,
}: PlacementPreviewPanelProps) {
  const { t } = useTranslation();
  const { trace, isLoading, error, refresh } = usePlacementPreview();

  const [checkedDraft, setCheckedDraft] = useState<{
    getJobSpec: PlacementPreviewPanelProps["getJobSpec"];
  } | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [preparationError, setPreparationError] = useState<unknown>(null);
  async function handleRefresh() {
    if (preparing || isLoading || !canPreview) return;
    setPreparationError(null);
    setCheckedDraft({ getJobSpec });
    setPreparing(true);
    try {
      const job = await getJobSpec();
      if (job) await refresh(job);
    } catch (failure) {
      setPreparationError(failure);
    } finally {
      setPreparing(false);
    }
  }

  const panelRef = useRef<HTMLDivElement>(null);
  const currentDraftChecked = canPreview && checkedDraft?.getJobSpec === getJobSpec;
  const failure = currentDraftChecked ? (preparationError ?? error) : null;
  const visibleTrace = currentDraftChecked && !failure ? trace : null;
  // A remote preview has a federation target instead of a local selection.
  const rejected = visibleTrace && !visibleTrace.federation && !visibleTrace.finalDecision;
  useEffect(() => {
    if (!currentDraftChecked) {
      onStatusChange?.(null);
    } else if (preparing || isLoading) {
      onStatusChange?.("checking");
    } else {
      onStatusChange?.(failure || rejected ? "blocked" : null);
    }
  }, [currentDraftChecked, preparing, isLoading, failure, rejected, onStatusChange]);

  const hasResult = !preparing && !isLoading && Boolean(failure || visibleTrace);
  useEffect(() => {
    if (hasResult && panelRef.current?.contains(document.activeElement)) {
      panelRef.current.scrollIntoView?.({ block: "nearest" });
    }
  }, [hasResult]);
  const errorMessage = failure
    ? toUserFacingError(
        failure,
        t("scheduler.placement.preview.loadFailed", {
          defaultValue: "暂时无法生成调度预览，请稍后重试。",
        }),
      )
    : null;

  return (
    <div
      ref={panelRef}
      aria-live="polite"
      aria-busy={preparing || isLoading}
      className="space-y-2 scroll-my-4"
      data-testid="placement-preview-panel"
    >
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="w-full sm:w-auto"
        onClick={handleRefresh}
        disabled={!canPreview}
        aria-disabled={preparing || isLoading || !canPreview}
        data-testid="placement-preview-refresh"
      >
        {preparing || isLoading ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <SearchCheck className="h-3.5 w-3.5" />
        )}
        <span className="ml-1.5">
          {t("scheduler.placement.preview.button", { defaultValue: "Check available resources" })}
        </span>
      </Button>

      {checkedDraft && canPreview && !currentDraftChecked && (
        <p className="text-xs text-muted-foreground">{t("jobs.compose.previewChanged")}</p>
      )}

      {errorMessage ? (
        <div
          className=" p-2 text-xs text-status-failed"
          role="alert"
          data-testid="placement-preview-error"
        >
          {errorMessage}
        </div>
      ) : null}

      {!preparing && visibleTrace?.federation ? (
        <dl className="grid gap-3 py-2 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-muted-foreground">{t("federation.clusters.clusterName")}</dt>
            <dd className="mt-1 break-words font-medium">{visibleTrace.federation.clusterName}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t("federation.clusters.profileName")}</dt>
            <dd className="mt-1 break-words">{visibleTrace.federation.profileName}</dd>
          </div>
        </dl>
      ) : !preparing && visibleTrace ? (
        <PlacementPipelineView trace={visibleTrace} onAgentPick={onAgentPick} />
      ) : null}
    </div>
  );
}
