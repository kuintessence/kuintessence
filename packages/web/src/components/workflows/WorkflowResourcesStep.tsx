import type { workflowDsl } from "@kuintessence/shared/browser";
import { AlertTriangle, CircleDollarSign, Clock3, Route, Wallet } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { queueDisplayName } from "../../lib/queue-selection";
import type { WorkflowEstimate } from "../../lib/workflow-estimate";
import { graphToYaml, yamlToGraph } from "../../lib/yaml-graph-sync";
import { Badge } from "../ui/badge";
import { CardContent, CardHeader, CardTitle } from "../ui/card";
import { Input } from "../ui/input";
import { NativeSelect } from "../ui/native-select";
import { ResourceSelectField } from "../ui/resource-select-field";
import { WorkflowPanel } from "./WorkflowCreationLayout";
import { WorkflowReviewGraph } from "./WorkflowReviewGraph";

export interface WorkflowQueueOption {
  queueId: string;
  name: string;
  agentId: string;
  schedulerType: string;
  queueName: string;
  qos: string | null;
  clusterName?: string | null;
  federation?: { partnerName: string | null };
  costRate?: number | null;
}

export interface WorkflowPlacementDraft {
  plannerMode: "Global" | "Lookahead" | "Greedy";
  budgetCap: string;
  nodeConstraints: Record<string, workflowDsl.PlacementConstraint>;
}

export function isWorkflowBudgetValid(value: string): boolean {
  if (!value.trim()) return true;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isWorkflowQueueUuid(queueId: string): boolean {
  return UUID_PATTERN.test(queueId);
}

export function WorkflowResourcesStep({
  draft,
  estimate,
  onDraftChange,
  onYamlChange,
  queues,
  queuesLoading,
  yaml,
}: {
  draft: WorkflowPlacementDraft;
  estimate: WorkflowEstimate;
  onDraftChange: (draft: WorkflowPlacementDraft) => void;
  onYamlChange: (yaml: string) => void;
  queues: WorkflowQueueOption[];
  queuesLoading: boolean;
  yaml: string;
}) {
  const { t } = useTranslation();
  const parsed = useMemo(() => yamlToGraph(yaml), [yaml]);
  const selectableQueues = useMemo(
    () => queues.filter((queue) => isWorkflowQueueUuid(queue.queueId)),
    [queues],
  );
  const schedulableNodes = useMemo(
    () =>
      parsed.ok
        ? parsed.graph.nodes.filter(
            (node) =>
              node.data.raw.type === "SoftwareUsecaseComputing" || node.data.raw.type === "Script",
          )
        : [],
    [parsed],
  );
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(
    schedulableNodes[0]?.id ?? null,
  );
  const selectedNode = schedulableNodes.find((node) => node.id === selectedNodeId) ?? null;

  useEffect(() => {
    if (selectedNodeId && schedulableNodes.some((node) => node.id === selectedNodeId)) return;
    setSelectedNodeId(schedulableNodes[0]?.id ?? null);
  }, [schedulableNodes, selectedNodeId]);

  const strategy =
    selectedNode?.data.raw.type === "SoftwareUsecaseComputing" ||
    selectedNode?.data.raw.type === "Script"
      ? (selectedNode.data.raw.schedulingStrategy ?? { type: "Auto" as const })
      : { type: "Auto" as const };
  const selectedQueueId = strategy.type === "Auto" ? "" : (strategy.queues[0] ?? "");
  const constraint = selectedNode ? draft.nodeConstraints[selectedNode.id] : undefined;

  function patchSchedulingStrategy(type: workflowDsl.SchedulingStrategy["type"], queueId?: string) {
    if (!parsed.ok || !selectedNode) return;
    const fallbackQueueId = queueId || selectedQueueId || selectableQueues[0]?.queueId;
    if (type !== "Auto" && !fallbackQueueId) return;
    if (
      type !== "Auto" &&
      selectableQueues.find((queue) => queue.queueId === fallbackQueueId)?.federation
    )
      type = "Manual";
    const nextStrategy: workflowDsl.SchedulingStrategy =
      type === "Auto" ? { type: "Auto" } : { type, queues: [fallbackQueueId as string] };
    const nextNodes = parsed.graph.nodes.map((node) => {
      if (node.id !== selectedNode.id) return node;
      const raw = node.data.raw;
      if (raw.type !== "SoftwareUsecaseComputing" && raw.type !== "Script") return node;
      return {
        ...node,
        data: {
          ...node.data,
          raw: {
            ...raw,
            schedulingStrategy: nextStrategy,
            ...(raw.type === "SoftwareUsecaseComputing" &&
            raw.nativeProfileJobId &&
            (type !== "Manual" ||
              raw.schedulingStrategy?.type !== "Manual" ||
              fallbackQueueId !== selectedQueueId)
              ? { nativeProfileJobId: undefined }
              : {}),
          },
        },
      };
    });
    onYamlChange(graphToYaml(parsed.graph.header, nextNodes, parsed.graph.edges));

    if (type !== "Auto") {
      onDraftChange({
        ...draft,
        nodeConstraints: {
          ...draft.nodeConstraints,
          [selectedNode.id]: {
            mode: type === "Manual" ? "Require" : "Prefer",
            siteIds: constraint?.siteIds ?? [],
            clusterIds: constraint?.clusterIds ?? [],
            dataMovement: constraint?.dataMovement ?? "Allow",
          },
        },
      });
    }
  }

  function patchDataMovement(dataMovement: "Allow" | "Forbid") {
    if (!selectedNode) return;
    onDraftChange({
      ...draft,
      nodeConstraints: {
        ...draft.nodeConstraints,
        [selectedNode.id]: {
          mode: strategy.type === "Manual" ? "Require" : "Prefer",
          siteIds: constraint?.siteIds ?? [],
          clusterIds: constraint?.clusterIds ?? [],
          dataMovement,
        },
      },
    });
  }

  return (
    <div className="space-y-4" data-testid="workflow-resources-step">
      <WorkflowPanel className="rounded-xl px-4 shadow-none">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
          <CardTitle>{t("workflows.creation.resources.title")}</CardTitle>
          <Badge variant="outline">
            {queuesLoading
              ? t("common.loading")
              : t("workflows.creation.resources.queueCount", { count: queues.length })}
          </Badge>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            <label className="space-y-1.5">
              <span className="flex items-center gap-2 text-sm font-medium">
                <Route className="h-4 w-4 text-brand" />
                {t("workflows.creation.resources.plannerMode")}
              </span>
              <NativeSelect
                data-testid="workflow-resource-planner-mode"
                className="w-full"
                value={draft.plannerMode}
                onChange={(event) =>
                  onDraftChange({
                    ...draft,
                    plannerMode: event.target.value as WorkflowPlacementDraft["plannerMode"],
                  })
                }
              >
                <option value="Global">
                  {t("workflows.creation.resources.algorithms.Global.name")}
                </option>
                <option value="Lookahead">
                  {t("workflows.creation.resources.algorithms.Lookahead.name")}
                </option>
                <option value="Greedy">
                  {t("workflows.creation.resources.algorithms.Greedy.name")}
                </option>
              </NativeSelect>
              <span className="block text-xs leading-5 text-muted-foreground">
                {t(`workflows.creation.resources.algorithms.${draft.plannerMode}.description`)}
              </span>
            </label>
            <div className="space-y-1.5">
              <label
                htmlFor="workflow-placement-budget"
                className="flex items-center gap-2 text-sm font-medium"
              >
                <Wallet className="h-4 w-4 text-brand" />
                {t("workflows.creation.resources.budgetCap")}
              </label>
              <Input
                data-testid="workflow-resource-budget-cap"
                id="workflow-placement-budget"
                min="0"
                step="any"
                type="number"
                aria-invalid={!isWorkflowBudgetValid(draft.budgetCap)}
                aria-describedby={
                  !isWorkflowBudgetValid(draft.budgetCap) ? "workflow-budget-error" : undefined
                }
                value={draft.budgetCap}
                placeholder={t("workflows.creation.resources.noBudgetCap")}
                onChange={(event) => onDraftChange({ ...draft, budgetCap: event.target.value })}
              />
              {!isWorkflowBudgetValid(draft.budgetCap) ? (
                <p id="workflow-budget-error" role="alert" className="text-xs text-status-failed">
                  {t("workflows.creation.resources.invalidBudget")}
                </p>
              ) : null}
            </div>
          </div>
          <div className="grid gap-3 md:grid-cols-2" data-testid="workflow-resource-estimate">
            <EstimateCard
              icon={Clock3}
              label={t("workflows.creation.resources.estimatedDuration")}
              value={formatDuration(estimate.durationSec, t)}
              hint={
                estimate.fallbackNodeCount > 0
                  ? t("workflows.creation.resources.durationBasis", {
                      count: estimate.fallbackNodeCount,
                    })
                  : undefined
              }
            />
            <EstimateCard
              icon={CircleDollarSign}
              label={t("workflows.creation.resources.estimatedCost")}
              value={formatCost(estimate.minCost, estimate.maxCost, t)}
              hint={
                estimate.unpricedNodeCount > 0
                  ? t("workflows.creation.resources.costBasis", {
                      count: estimate.unpricedNodeCount,
                    })
                  : undefined
              }
            />
          </div>
          <WorkflowBudgetNotice estimate={estimate} budgetCap={draft.budgetCap} />
        </CardContent>
      </WorkflowPanel>

      <WorkflowPanel className="rounded-xl px-4 shadow-none">
        <CardHeader>
          <div>
            <CardTitle>{t("workflows.creation.resources.nodeTitle")}</CardTitle>
          </div>
        </CardHeader>
        <CardContent className="grid items-stretch gap-4 lg:min-h-[max(24rem,calc(100dvh-20rem))] lg:grid-cols-[minmax(0,1.35fr)_minmax(280px,0.65fr)]">
          <WorkflowReviewGraph
            mode="fill"
            yaml={yaml}
            selectedNodeId={selectedNodeId}
            onNodeSelect={setSelectedNodeId}
          />
          <section className="min-w-0 rounded-lg border border-border bg-muted/20 p-4 lg:min-h-0 lg:overflow-y-auto">
            {selectedNode ? (
              <div className="space-y-4">
                <div>
                  <p className="font-semibold">{selectedNode.data.name}</p>
                  <p className="mt-1 font-mono text-xs text-muted-foreground">{selectedNode.id}</p>
                </div>
                <label className="block space-y-1.5">
                  <span className="text-sm font-medium">
                    {t("workflows.creation.resources.schedulingStrategy")}
                  </span>
                  <NativeSelect
                    data-testid="workflow-resource-node-strategy"
                    className="w-full"
                    value={strategy.type}
                    onChange={(event) =>
                      patchSchedulingStrategy(
                        event.target.value as workflowDsl.SchedulingStrategy["type"],
                      )
                    }
                  >
                    <option value="Auto">{t("workflows.creation.resources.auto")}</option>
                    <option value="Prefer" disabled={selectableQueues.length === 0}>
                      {t("workflows.creation.resources.prefer")}
                    </option>
                    <option value="Manual" disabled={selectableQueues.length === 0}>
                      {t("workflows.creation.resources.manual")}
                    </option>
                  </NativeSelect>
                </label>
                {strategy.type !== "Auto" ? (
                  <label className="block space-y-1.5">
                    <span className="text-sm font-medium">
                      {t("workflows.creation.resources.targetQueue")}
                    </span>
                    <ResourceSelectField
                      resourceType="queues"
                      recent
                      expandable
                      data-testid="workflow-resource-target-queue"
                      className="w-full"
                      value={selectedQueueId}
                      onChange={(event) =>
                        patchSchedulingStrategy(strategy.type, event.target.value)
                      }
                    >
                      {selectableQueues.map((queue) => (
                        <option key={queue.queueId} value={queue.queueId}>
                          {queueDisplayName(queue)}, {queue.queueName}
                        </option>
                      ))}
                    </ResourceSelectField>
                  </label>
                ) : null}
                <label className="block space-y-1.5">
                  <span className="text-sm font-medium">
                    {t("workflows.creation.resources.dataMovement")}
                  </span>
                  <NativeSelect
                    data-testid="workflow-resource-data-movement"
                    className="w-full"
                    value={constraint?.dataMovement ?? "Allow"}
                    onChange={(event) =>
                      patchDataMovement(event.target.value as "Allow" | "Forbid")
                    }
                  >
                    <option value="Allow">{t("workflows.creation.resources.allow")}</option>
                    <option value="Forbid">{t("workflows.creation.resources.forbid")}</option>
                  </NativeSelect>
                </label>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">
                {t("workflows.creation.resources.noSchedulableNode")}
              </p>
            )}
          </section>
        </CardContent>
      </WorkflowPanel>
    </div>
  );
}

export function workflowBudgetWarning(estimate: WorkflowEstimate, budgetCap: string) {
  if (!budgetCap.trim() || !isWorkflowBudgetValid(budgetCap)) return null;
  const limit = Number(budgetCap);
  if (estimate.minCost !== null && estimate.minCost > limit) return "over";
  if (estimate.maxCost !== null && estimate.maxCost > limit) return "crossing";
  if (estimate.unpricedNodeCount > 0) return "unknown";
  return null;
}

interface WorkflowBudgetProps {
  budgetCap: string;
  estimate: WorkflowEstimate;
}

function WorkflowBudgetNotice({ estimate, budgetCap }: WorkflowBudgetProps) {
  const { t } = useTranslation();
  const warning = workflowBudgetWarning(estimate, budgetCap);
  if (!warning) return null;
  return (
    <div
      role="status"
      className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm leading-5"
    >
      <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span>{t(`workflows.creation.resources.budgetWarnings.${warning}`)}</span>
    </div>
  );
}

export function WorkflowCostSummary({ estimate, budgetCap }: WorkflowBudgetProps) {
  const { t } = useTranslation();
  const limit = isWorkflowBudgetValid(budgetCap)
    ? budgetCap.trim()
      ? t("workflows.creation.resources.costValue", { value: budgetCap.trim() })
      : t("workflows.creation.resources.noBudgetCap")
    : t("workflows.creation.resources.invalidBudget");
  const metrics = [
    {
      icon: Clock3,
      label: t("workflows.creation.resources.estimatedDuration"),
      value: formatDuration(estimate.durationSec, t),
    },
    {
      icon: CircleDollarSign,
      label: t("workflows.creation.resources.estimatedCost"),
      value: formatCost(estimate.minCost, estimate.maxCost, t),
    },
    { icon: Wallet, label: t("workflows.creation.resources.budgetCap"), value: limit },
  ];
  return (
    <div className="space-y-3" data-testid="workflow-cost-summary">
      <dl className="grid gap-3 sm:grid-cols-3">
        {metrics.map(({ icon: Icon, label, value }) => (
          <div key={label} className="relative min-w-0 pl-12">
            <dt className="text-xs text-muted-foreground">
              <span className="absolute left-0 top-0 flex size-9 items-center justify-center rounded-md bg-brand-soft text-brand">
                <Icon className="h-4 w-4" aria-hidden />
              </span>
              {label}
            </dt>
            <dd className="text-base font-semibold tabular-nums [overflow-wrap:anywhere]">
              {value}
            </dd>
          </div>
        ))}
      </dl>
      {estimate.unpricedNodeCount > 0 ? (
        <p className="text-sm text-muted-foreground">
          {t("workflows.creation.resources.unpriced", { count: estimate.unpricedNodeCount })}
        </p>
      ) : null}
      <WorkflowBudgetNotice estimate={estimate} budgetCap={budgetCap} />
    </div>
  );
}

function EstimateCard({
  icon: Icon,
  label,
  value,
  hint,
}: {
  icon: typeof Clock3;
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="rounded-lg border border-border bg-muted/20 p-3">
      <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
        <Icon className="h-4 w-4 text-brand" />
        {label}
      </div>
      <p className="mt-2 text-xl font-semibold tabular-nums">{value}</p>
      {hint && <p className="mt-1 text-xs leading-5 text-muted-foreground">{hint}</p>}
    </div>
  );
}

export function formatDuration(seconds: number, t: ReturnType<typeof useTranslation>["t"]): string {
  if (seconds <= 0) return "—";
  const hours = Math.floor(seconds / 3_600);
  const minutes = Math.ceil((seconds % 3_600) / 60);
  if (hours === 0) return t("workflows.creation.resources.durationMinutes", { count: minutes });
  if (minutes === 0) return t("workflows.creation.resources.durationHours", { count: hours });
  return t("workflows.creation.resources.durationHoursMinutes", { hours, minutes });
}

export function formatCost(
  minCost: number | null,
  maxCost: number | null,
  t: ReturnType<typeof useTranslation>["t"],
): string {
  if (minCost === null || maxCost === null)
    return t("workflows.creation.resources.costUnavailable");
  const value =
    Math.abs(maxCost - minCost) < 0.005
      ? minCost.toFixed(2)
      : `${minCost.toFixed(2)} – ${maxCost.toFixed(2)}`;
  return t("workflows.creation.resources.costValue", { value });
}
