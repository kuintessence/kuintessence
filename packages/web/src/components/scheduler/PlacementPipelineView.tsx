import type { PlacementStageResult, PlacementTrace } from "@kuintessence/shared/browser";
import { ChevronDown, ChevronRight, CircleCheck, Trophy, XCircle } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { executionGuidance } from "../../lib/user-facing-error";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";

/**
 * Read-only stepper that explains placement decisions.
 *
 * The component renders the canonical pipeline stages as a vertical list.
 * Each row shows the per-stage pass/reject counts and lets the user expand
 * the rejection list inline, with a one-line reason per agent. The final
 * decision (if any) is highlighted at the top so the user can see at a
 * glance who won the placement.
 */

const STAGE_ORDER = [
  "compute-health",
  "permission",
  "queue",
  "software",
  "billing",
  "load",
  "urgency",
  "install-rights",
  "manual",
  "auto",
] as const;

function placementScore(
  candidate: NonNullable<PlacementTrace["finalDecision"]>,
  t: ReturnType<typeof useTranslation>["t"],
) {
  const details = candidate.scoreBreakdown;
  // Plan and queue priorities use internal sort keys, not an out-of-100 score.
  if (details && details.ranking !== "composite") {
    return t(`scheduler.placement.ranking.${details.ranking}`);
  }
  if (details) return `${t("scheduler.placement.score")} ${details.composite.toFixed(0)}/100`;
  if (candidate.score === undefined) return "";
  if (candidate.score < 0 || candidate.score > 100) return t("scheduler.placement.priority");
  return `${t("scheduler.placement.score")} ${candidate.score.toFixed(0)}/100`;
}

const nodesExceededReason = "requested nodes exceed reported cluster size";
const selectedQueueLimit =
  /^requested nodes exceed reported cluster size \(([1-9]\d*) > ([1-9]\d*)\)$/;

function placementReason(reason: string, t: ReturnType<typeof useTranslation>["t"]): string {
  const normalized = reason.trim();
  const guidance = executionGuidance(normalized);
  if (guidance) return guidance;
  if (normalized.startsWith("agent is not bound to queue ")) {
    return t("scheduler.placement.rejected.queueNotBound");
  }
  const limit = selectedQueueLimit.exec(normalized);
  if (limit) {
    return t("scheduler.placement.rejected.queueNodes", {
      requested: limit[1],
      limit: limit[2],
    });
  }
  if (normalized === nodesExceededReason) {
    return t("scheduler.placement.rejected.nodes");
  }
  const operational =
    /^(agent (?:is not bound|denied|not in)|schedulerType .* does not match|missing software:|(?:guest role|user (?:quota|lacks)|org quota)|agent (?:CPU|at concurrency limit)|cpus .* > limit|memoryMb .* > limit|wallTime > limit|compute health (?:reports unavailable|is unknown|report is stale|report is invalid)|.*\b\d+%)/i.test(
      normalized,
    );
  if (operational && !/(?:error|exception|stderr|stack|password|token|secret)/i.test(normalized)) {
    return normalized;
  }
  return t("scheduler.placement.rejected.generic", {
    defaultValue: "该集群未通过此阶段筛选，请调整资源或队列约束后重试。",
  });
}

export interface PlacementPipelineViewProps {
  /** When null the empty/preview-prompt state is rendered instead. */
  trace: PlacementTrace | null;
  /** Optional click handler for picking a specific agent (e.g. drill-into agent detail). */
  onAgentPick?: (agentId: string) => void;
  /** Optional override for the heading shown above the stepper. */
  emptyMessage?: string;
}

export function PlacementPipelineView({
  trace,
  onAgentPick,
  emptyMessage,
}: PlacementPipelineViewProps) {
  const { t } = useTranslation();

  if (!trace) {
    return (
      <div
        className=" border-border p-4 text-sm text-muted-foreground"
        data-testid="placement-empty"
      >
        {emptyMessage ??
          t("scheduler.placement.preview.empty", {
            defaultValue: "Run preview to see how your job will be placed.",
          })}
      </div>
    );
  }

  // Sort stages by canonical order; a malformed trace simply renders the
  // stages it contains without crashing.
  const ordered = [...trace.stages].sort((a, b) => {
    const aIdx = STAGE_ORDER.indexOf(a.name as (typeof STAGE_ORDER)[number]);
    const bIdx = STAGE_ORDER.indexOf(b.name as (typeof STAGE_ORDER)[number]);
    return aIdx - bIdx;
  });

  const noCandidates =
    ordered.length > 0 &&
    ordered.every(
      (stage) => stage.inputCount === 0 && !stage.passed.length && !stage.rejected.length,
    );
  const eliminated = ordered.find(
    (stage) => stage.inputCount > 0 && !stage.passed.length && stage.rejected.length > 0,
  );
  const queueLimit = ordered
    .find((stage) => stage.name === "compute-health")
    ?.rejected.find(({ reason }) => selectedQueueLimit.test(reason.trim()));
  const rejectionReason =
    (eliminated?.name === "restricted-data-isolation"
      ? eliminated.rejected[0]?.reason
      : undefined) ??
    queueLimit?.reason ??
    (eliminated?.rejected.every(({ reason }) => reason.trim() === nodesExceededReason)
      ? nodesExceededReason
      : undefined);
  const stages = (
    <ol className="space-y-2" data-testid="placement-stages">
      {ordered.map((stage, idx) => (
        <StageRow
          key={stage.name}
          index={idx + 1}
          stage={stage}
          onAgentPick={onAgentPick}
          highlightAgentId={trace.finalDecision?.agentId ?? null}
        />
      ))}
    </ol>
  );

  return (
    <div className="@container space-y-3" data-testid="placement-pipeline">
      {!trace.finalDecision && noCandidates ? (
        <div data-testid="placement-no-decision" className="space-y-1 text-sm">
          <p className="font-medium">{t("scheduler.placement.noDecision.noCandidates")}</p>
          <a className="text-brand underline" href="/agents" target="_blank" rel="noreferrer">
            {t("scheduler.placement.noDecision.checkAgents")}
          </a>
        </div>
      ) : (
        <FinalDecisionBanner
          trace={trace}
          eliminatedAt={eliminated?.name}
          rejectionReason={rejectionReason}
          onAgentPick={onAgentPick}
        />
      )}
      {noCandidates || (trace.preview && trace.finalDecision && ordered.length > 0) ? (
        <details>
          <summary className="cursor-pointer py-1 text-sm font-medium text-brand">
            {t("scheduler.placement.checks")}
          </summary>
          {!onAgentPick && typeof trace.finalDecision?.score === "number" && (
            <p className="mb-2 text-sm text-muted-foreground">
              {placementScore(trace.finalDecision, t)}
              {trace.finalDecision.scoreBreakdown?.ranking === "composite" && (
                <span> · {t("scheduler.placement.scoreUsage")}</span>
              )}
            </p>
          )}
          {stages}
        </details>
      ) : (
        stages
      )}
    </div>
  );
}

function FinalDecisionBanner({
  trace,
  eliminatedAt,
  rejectionReason,
  onAgentPick,
}: {
  trace: PlacementTrace;
  eliminatedAt?: string;
  rejectionReason?: string;
  onAgentPick?: (agentId: string) => void;
}) {
  const { t } = useTranslation();
  if (!trace.finalDecision) {
    return (
      <div className="flex items-start gap-3 p-3 text-sm" data-testid="placement-no-decision">
        <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-status-failed" />
        <div>
          <div className="font-medium">
            {rejectionReason
              ? placementReason(rejectionReason, t)
              : t("scheduler.placement.noDecision.title", {
                  defaultValue: "No agent passed the placement pipeline",
                })}
          </div>
          <div className="text-muted-foreground">
            {eliminatedAt
              ? t("scheduler.placement.noDecision.removedAt", {
                  stage: t(`scheduler.placement.stages.${eliminatedAt}`, {
                    defaultValue: eliminatedAt,
                  }),
                })
              : t("scheduler.placement.noDecision.body", {
                  defaultValue:
                    "Expand the stages below to see which filter rejected each candidate.",
                })}
          </div>
        </div>
      </div>
    );
  }
  const id = trace.finalDecision.agentId;
  if (trace.preview && !onAgentPick) {
    const site = trace.finalDecision.siteName;
    return (
      <div
        className="kq-placement-result flex items-start gap-2 p-3 text-sm"
        data-testid="placement-final-decision"
      >
        <CircleCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
        <div className="min-w-0">
          <div>{t("scheduler.placement.finalDecision.preview")}</div>
          <div className="mt-1 font-semibold [overflow-wrap:anywhere]">{site || id}</div>
          {site && site !== id && (
            <div className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">
              {id}
            </div>
          )}
        </div>
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={onAgentPick ? () => onAgentPick(id) : undefined}
      disabled={!onAgentPick}
      className={cn(
        "kq-placement-result flex w-full flex-wrap items-center gap-3 p-3 text-left text-sm",
        onAgentPick ? "" : "cursor-default",
      )}
      data-testid="placement-final-decision"
    >
      <Trophy className="h-4 w-4 shrink-0 text-status-succeeded" />
      <div className="min-w-0 flex-1">
        <div className="font-medium">
          {trace.preview
            ? t("scheduler.placement.finalDecision.preview")
            : t("scheduler.placement.finalDecision.label")}{" "}
          <span className="block font-mono [overflow-wrap:anywhere] sm:inline">{id}</span>
        </div>
        {trace.finalDecision.siteName ? (
          <div className="text-xs text-muted-foreground">{trace.finalDecision.siteName}</div>
        ) : null}
      </div>
      {typeof trace.finalDecision.score === "number" ? (
        <span className="flex flex-wrap items-baseline gap-2">
          <Badge variant="succeeded">{placementScore(trace.finalDecision, t)}</Badge>
          {trace.finalDecision.scoreBreakdown?.ranking === "composite" && (
            <span className="text-xs text-muted-foreground">
              {t("scheduler.placement.scoreUsage")}
            </span>
          )}
        </span>
      ) : null}
    </button>
  );
}

function StageRow({
  index,
  stage,
  onAgentPick,
  highlightAgentId,
}: {
  index: number;
  stage: PlacementStageResult;
  onAgentPick?: (agentId: string) => void;
  highlightAgentId: string | null;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(stage.rejected.length > 0);

  const passedCount = stage.passed.length;
  const rejectedCount = stage.rejected.length;
  const everyoneDropped = rejectedCount > 0 && passedCount === 0;

  return (
    <li
      className={cn(" ", everyoneDropped ? "" : "border-border")}
      data-testid={`placement-stage-${stage.name}`}
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full flex-wrap items-center gap-3 p-3 text-left text-sm"
        aria-expanded={expanded}
        data-testid={`placement-stage-toggle-${stage.name}`}
      >
        {expanded ? (
          <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
        )}
        <span className="font-mono text-xs text-muted-foreground tabular-nums">
          {String(index).padStart(2, "0")}
        </span>
        <span className="min-w-0 flex-1 basis-32 font-medium [overflow-wrap:anywhere]">
          {t(`scheduler.placement.stages.${stage.name}`, { defaultValue: stage.name })}
        </span>
        <span className="flex basis-full flex-wrap gap-x-3 gap-y-1 pl-7 @lg:basis-auto @lg:justify-end @lg:pl-0">
          <Badge variant="default">
            {t("scheduler.placement.input.label", { defaultValue: "in" })}: {stage.inputCount}
          </Badge>
          <Badge variant="succeeded">
            {t("scheduler.placement.passed.label", { defaultValue: "passed" })}: {passedCount}
          </Badge>
          <Badge variant={rejectedCount > 0 ? "failed" : "outline"}>
            {t("scheduler.placement.rejected.label", { defaultValue: "rejected" })}: {rejectedCount}
          </Badge>
        </span>
      </button>
      {expanded ? (
        <div className="border-border p-3 space-y-2 fluent:pl-10 fluent:pt-0">
          {rejectedCount === 0 && passedCount === 0 ? (
            <div className="text-xs text-muted-foreground">
              {t("scheduler.placement.stage.skipped", {
                defaultValue: "No candidates entered this stage.",
              })}
            </div>
          ) : null}
          {rejectedCount > 0 ? (
            <div className="space-y-1" data-testid={`placement-rejected-${stage.name}`}>
              <div className="text-xs uppercase tracking-wide text-muted-foreground">
                {t("scheduler.placement.rejected.heading", { defaultValue: "Rejected" })}
              </div>
              <ul className="space-y-1">
                {stage.rejected.map((r) => (
                  <li
                    key={`${stage.name}-${r.agent.agentId}`}
                    className="flex items-start gap-2 p-2 text-xs"
                    data-testid={`placement-rejected-row-${r.agent.agentId}`}
                  >
                    <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-status-failed" />
                    <div className="flex-1 space-y-0.5">
                      <button
                        type="button"
                        onClick={onAgentPick ? () => onAgentPick(r.agent.agentId) : undefined}
                        disabled={!onAgentPick}
                        className={cn(
                          "font-mono text-xs",
                          onAgentPick ? "underline-offset-2 hover:underline" : "cursor-default",
                        )}
                      >
                        {r.agent.agentId}
                      </button>
                      <div className="text-muted-foreground">{placementReason(r.reason, t)}</div>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {passedCount > 0 ? (
            <div className="space-y-1" data-testid={`placement-passed-${stage.name}`}>
              <div className="text-xs uppercase tracking-wide text-muted-foreground">
                {t("scheduler.placement.passed.heading", { defaultValue: "Passed" })}
              </div>
              <ul className="flex flex-wrap gap-1.5">
                {stage.passed.map((a) => (
                  <li key={`${stage.name}-pass-${a.agentId}`}>
                    <button
                      type="button"
                      onClick={onAgentPick ? () => onAgentPick(a.agentId) : undefined}
                      disabled={!onAgentPick}
                      className={cn(
                        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[11px]",
                        a.agentId === highlightAgentId
                          ? "border-status-succeeded/50 bg-[color-mix(in_oklab,var(--status-succeeded)_15%,transparent)]"
                          : "border-border",
                        onAgentPick ? "hover:bg-muted" : "cursor-default",
                      )}
                      data-testid={`placement-passed-row-${a.agentId}`}
                    >
                      {a.agentId === highlightAgentId ? (
                        <Trophy className="h-3 w-3 text-status-succeeded" />
                      ) : null}
                      <span>{a.agentId}</span>
                      {typeof a.score === "number" ? (
                        <span className="text-muted-foreground">{placementScore(a, t)}</span>
                      ) : null}
                    </button>
                    {a.scoreBreakdown && (
                      <details className="mt-1 text-xs">
                        <summary>{t("scheduler.placement.scoreDetails")}</summary>
                        <p>
                          {t(`scheduler.placement.ranking.${a.scoreBreakdown.ranking}`)},{" "}
                          {a.scoreBreakdown.composite.toFixed(1)}/100
                        </p>
                        <ul>
                          {a.scoreBreakdown.contributions.map((item) => (
                            <li key={item.name}>
                              {t(`scheduler.placement.factors.${item.name}`, {
                                defaultValue: item.name,
                              })}
                              , {t("scheduler.placement.rawScore")} {item.raw.toFixed(1)},{" "}
                              {t("scheduler.placement.weightedScore")} {item.weighted.toFixed(1)}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
