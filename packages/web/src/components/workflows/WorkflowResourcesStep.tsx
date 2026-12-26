import {
  type JobSchedulerLimits,
  QueueIdSchema,
  type QueueSubmitEligibility,
  unsupportedSchedulerLimit,
  type WorkflowPlacementConfig,
  workflowDsl,
} from "@kuintessence/shared/browser";
import { AlertTriangle, CircleDollarSign, Clock3, Plus, Route, Wallet, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { stringify } from "yaml";
import { queueDisplayName, queueEligibility } from "../../lib/queue-selection";
import type { WorkflowEstimate } from "../../lib/workflow-estimate";
import { parseWorkflowYaml } from "../../lib/workflow-parser";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { CardContent, CardHeader, CardTitle } from "../ui/card";
import { Input } from "../ui/input";
import { NativeSelect } from "../ui/native-select";
import { ResourceSelect } from "../ui/resource-picker";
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
  submitEligibility?: QueueSubmitEligibility;
}

export type WorkflowPlacementDraft = Partial<Omit<WorkflowPlacementConfig, "budgetCap">> & {
  plannerMode: WorkflowPlacementConfig["plannerMode"];
  budgetCap: string;
  nodeConstraints: WorkflowPlacementConfig["nodeConstraints"];
};

export function isWorkflowBudgetValid(value: string): boolean {
  if (!value.trim()) return true;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0;
}

export function isWorkflowQueueSelectable(
  queue: Pick<WorkflowQueueOption, "queueId" | "submitEligibility">,
): boolean {
  return (
    QueueIdSchema.safeParse(queue.queueId).success && queueEligibility(queue).state !== "blocked"
  );
}

type ComputeEntry = workflowDsl.WorkflowNodeEntry & {
  node: Extract<workflowDsl.WorkflowNode, { type: "SoftwareUsecaseComputing" | "Script" }>;
};

export function isComputeEntry(entry: workflowDsl.WorkflowNodeEntry): entry is ComputeEntry {
  return entry.node.type === "SoftwareUsecaseComputing" || entry.node.type === "Script";
}

export function workflowNodeConstraint(
  { node, key, legacyIdAllowed }: ComputeEntry,
  draft: WorkflowPlacementDraft,
) {
  if (node.type === "Script" && node.placementConstraint) return node.placementConstraint;
  return (
    draft.nodeConstraints[key] ??
    (legacyIdAllowed ? draft.nodeConstraints[node.id] : undefined) ??
    draft.runConstraint
  );
}

export type WorkflowQueueIssue =
  | keyof JobSchedulerLimits
  | "unavailable"
  | "remoteManual"
  | "remoteNode";

export function workflowQueueIssue(
  entry: ComputeEntry,
  draft: WorkflowPlacementDraft,
  queue: WorkflowQueueOption | undefined,
  strategy: "Manual" | "Prefer",
): WorkflowQueueIssue | undefined {
  if (!queue || !isWorkflowQueueSelectable(queue)) return "unavailable";
  const { node } = entry;
  if (queue.federation) {
    if (strategy === "Prefer") return "remoteManual";
    if (
      (node.type === "Script" &&
        (node.executionIdentity.type !== "Inherit" || node.source?.type !== "AssetRevision")) ||
      workflowNodeConstraint(entry, draft)?.dataMovement === "Forbid" ||
      (node.requirements?.nodeCount ?? 1) > 1 ||
      node.requirements?.maxCpuTime != null ||
      node.requirements?.stopTime != null
    )
      return "remoteNode";
  }
  return unsupportedSchedulerLimit(queue.schedulerType, node.requirements);
}

export function workflowQueueIssueText(
  issue: WorkflowQueueIssue,
  t: ReturnType<typeof useTranslation>["t"],
) {
  switch (issue) {
    case "nodeCount":
      return t("workflows.creation.resources.multiNodeQueue", {
        defaultValue: "多节点作业需使用 HPC 队列",
      });
    case "maxCpuTime":
      return t("workflows.creation.resources.cpuTimeQueue", {
        defaultValue: "限制 CPU 总时间需使用 PBS Pro 或 Torque 队列",
      });
    case "stopTime":
      return t("workflows.creation.resources.deadlineQueue", {
        defaultValue: "指定截止时间需使用 Slurm 队列",
      });
    case "remoteManual":
      return t("workflows.creation.resources.remoteManual", {
        defaultValue: "远程队列需设为必须使用",
      });
    case "remoteNode":
      return t("workflows.creation.resources.remoteNode", {
        defaultValue: "当前节点配置与远程队列不兼容",
      });
    case "unavailable":
      return t("workflows.creation.resources.unavailable", { defaultValue: "不可用" });
  }
}

export function WorkflowResourcesStep({
  draft,
  estimate,
  onDraftChange,
  onYamlChange,
  queues,
  queuesLoading,
  onRetryQueues,
  initialNodeId,
  yaml,
}: {
  draft: WorkflowPlacementDraft;
  estimate: WorkflowEstimate;
  onDraftChange: (draft: WorkflowPlacementDraft) => void;
  onYamlChange: (yaml: string) => void;
  queues: WorkflowQueueOption[];
  queuesLoading: boolean;
  onRetryQueues?: () => void;
  initialNodeId?: string | null;
  yaml: string;
}) {
  const { t } = useTranslation();
  const parsed = useMemo(() => parseWorkflowYaml(yaml), [yaml]);
  const selectableQueues = useMemo(() => queues.filter(isWorkflowQueueSelectable), [queues]);
  const schedulableNodes = useMemo(
    () =>
      parsed.ok ? workflowDsl.workflowNodeEntries(parsed.workflow.spec).filter(isComputeEntry) : [],
    [parsed],
  );
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(
    initialNodeId ?? schedulableNodes[0]?.key ?? null,
  );
  const selectedNode = schedulableNodes.find((entry) => entry.key === selectedNodeId) ?? null;

  useEffect(() => {
    if (selectedNodeId && schedulableNodes.some((entry) => entry.key === selectedNodeId)) return;
    setSelectedNodeId(schedulableNodes[0]?.key ?? null);
  }, [schedulableNodes, selectedNodeId]);

  const strategy = selectedNode?.node.schedulingStrategy ?? { type: "Auto" as const };
  const selectedQueueIds = strategy.type === "Auto" ? [] : strategy.queues;
  const constraint = selectedNode ? workflowNodeConstraint(selectedNode, draft) : undefined;
  const manualQueues = selectedNode
    ? queues.filter((queue) => !workflowQueueIssue(selectedNode, draft, queue, "Manual"))
    : [];
  const localQueues = manualQueues.filter((queue) => !queue.federation);

  function changeStrategy(type: workflowDsl.SchedulingStrategy["type"]) {
    if (type === "Auto") {
      patchSchedulingStrategy({ type });
      return;
    }
    const candidates = type === "Manual" ? manualQueues : localQueues;
    const current = selectedQueueIds.find((id) => candidates.some((queue) => queue.queueId === id));
    const queueId = current ?? candidates[0]?.queueId;
    if (queueId) patchSchedulingStrategy({ type, queues: [queueId] });
  }

  function updateNode(raw: ComputeEntry["node"]) {
    if (!parsed.ok || !selectedNode) return;
    const workflow = structuredClone(parsed.workflow);
    const target = workflowDsl
      .workflowNodeEntries(workflow.spec)
      .find((entry) => entry.key === selectedNode.key);
    if (!target) return;
    target.spec.nodeDrafts = target.spec.nodeDrafts.map((node) =>
      node === target.node ? raw : node,
    );
    onYamlChange(stringify(workflow));
  }

  function patchSchedulingStrategy(nextStrategy: workflowDsl.SchedulingStrategy) {
    const raw = selectedNode?.node;
    if (!raw) return;
    const sameManualQueue =
      nextStrategy.type === "Manual" &&
      strategy.type === "Manual" &&
      nextStrategy.queues[0] === strategy.queues[0];
    updateNode({
      ...raw,
      schedulingStrategy: nextStrategy,
      ...(raw.type === "SoftwareUsecaseComputing" && raw.nativeProfileJobId && !sameManualQueue
        ? { nativeProfileJobId: undefined }
        : {}),
    });
  }

  function patchDataMovement(dataMovement: "Allow" | "Forbid") {
    if (!parsed.ok || !selectedNode) return;
    const nextConstraint: workflowDsl.PlacementConstraint = {
      mode: constraint?.mode ?? (strategy.type === "Manual" ? "Require" : "Prefer"),
      siteIds: constraint?.siteIds ?? [],
      clusterIds: constraint?.clusterIds ?? [],
      dataMovement,
    };
    // A script's inline constraint takes precedence over external placement settings.
    if (selectedNode.node.type === "Script" && selectedNode.node.placementConstraint) {
      updateNode({ ...selectedNode.node, placementConstraint: nextConstraint });
      return;
    }
    onDraftChange({
      ...draft,
      nodeConstraints: {
        ...draft.nodeConstraints,
        [selectedNode.key]: nextConstraint,
      },
    });
  }

  return (
    <div className="space-y-4" data-testid="workflow-resources-step">
      <WorkflowPanel className="rounded-xl px-4 shadow-none">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
          <CardTitle>{t("workflows.creation.resources.title")}</CardTitle>
          {onRetryQueues ? (
            <div className="flex flex-wrap items-center gap-2 text-sm text-status-failed">
              {t("workflows.creation.readiness.loadQueues")}
              <Button type="button" size="sm" variant="outline" onClick={onRetryQueues}>
                {t("common.retry")}
              </Button>
            </div>
          ) : (
            <Badge variant="outline">
              {queuesLoading
                ? t("common.loading")
                : t("workflows.creation.resources.queueCount", { count: selectableQueues.length })}
            </Badge>
          )}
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
                <label className="block space-y-1.5">
                  <span className="text-sm font-medium">
                    {t("workflows.creation.resources.computeNode", { defaultValue: "计算节点" })}
                  </span>
                  <NativeSelect
                    data-testid="workflow-resource-node"
                    className="w-full"
                    value={selectedNode.key}
                    onChange={(event) => setSelectedNodeId(event.target.value)}
                  >
                    {schedulableNodes.map((entry) => (
                      <option key={entry.key} value={entry.key}>
                        {entry.name} · {entry.key}
                      </option>
                    ))}
                  </NativeSelect>
                </label>
                <label className="block space-y-1.5">
                  <span className="text-sm font-medium">
                    {t("workflows.creation.resources.schedulingStrategy")}
                  </span>
                  <NativeSelect
                    data-testid="workflow-resource-node-strategy"
                    className="w-full"
                    value={strategy.type}
                    onChange={(event) =>
                      changeStrategy(event.target.value as workflowDsl.SchedulingStrategy["type"])
                    }
                  >
                    <option value="Auto">{t("workflows.creation.resources.auto")}</option>
                    <option value="Prefer" disabled={localQueues.length === 0}>
                      {t("workflows.creation.resources.prefer")}
                    </option>
                    <option value="Manual" disabled={manualQueues.length === 0}>
                      {t("workflows.creation.resources.manual")}
                    </option>
                  </NativeSelect>
                </label>
                {strategy.type !== "Auto" ? (
                  <WorkflowQueueFields
                    strategy={strategy}
                    queues={queues}
                    entry={selectedNode}
                    draft={draft}
                    onChange={patchSchedulingStrategy}
                  />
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

function WorkflowQueueFields({
  strategy,
  queues,
  entry,
  draft,
  onChange,
}: {
  strategy: Exclude<workflowDsl.SchedulingStrategy, { type: "Auto" }>;
  queues: WorkflowQueueOption[];
  entry: ComputeEntry;
  draft: WorkflowPlacementDraft;
  onChange: (strategy: workflowDsl.SchedulingStrategy) => void;
}) {
  const { t } = useTranslation();
  const options = queues.map((queue) => {
    const issue = workflowQueueIssue(entry, draft, queue, strategy.type);
    const suffix = queue.queueName && queue.queueName !== queue.name ? ` · ${queue.queueName}` : "";
    return {
      value: queue.queueId,
      label: queueDisplayName(queue) + suffix,
      description: queue.schedulerType,
      disabled: Boolean(issue),
      disabledReason: issue ? workflowQueueIssueText(issue, t) : undefined,
    };
  });
  const extraQueue = options.find(
    (option) => !option.disabled && !strategy.queues.includes(option.value),
  );
  function replaceQueue(index: number, newId: string) {
    const current = strategy.queues[index];
    if (!current || current === newId) return;
    // Picking an existing preference swaps the two priorities.
    const updated = [...strategy.queues];
    const previousIndex = updated.indexOf(newId);
    if (previousIndex !== -1) updated[previousIndex] = current;
    updated[index] = newId;
    onChange({ type: strategy.type, queues: updated });
  }
  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="text-sm font-medium">
        {t("workflows.creation.resources.targetQueue")}
      </legend>
      {strategy.queues.map((queueId, index) => {
        const chosen = queues.find((queue) => queue.queueId === queueId);
        const label =
          strategy.type === "Manual"
            ? t("workflows.creation.resources.targetQueue")
            : t("workflows.creation.resources.priority", {
                defaultValue: "优先级 {{rank}}",
                rank: index + 1,
              });
        return (
          <div className="flex items-start gap-1" key={queueId}>
            {strategy.type === "Prefer" ? (
              <span
                className="flex h-9 items-center pr-1 text-sm tabular-nums text-muted-foreground"
                aria-hidden
              >
                {index + 1}
              </span>
            ) : null}
            <div className="min-w-0 flex-1">
              <ResourceSelect
                options={options}
                resourceType="queues"
                label={label}
                aria-required
                recent
                expandable
                data-testid={
                  index === 0
                    ? "workflow-resource-target-queue"
                    : `workflow-resource-target-queue-${index + 1}`
                }
                value={queueId}
                onValueChange={(value) => replaceQueue(index, value)}
              />
              {chosen && queueEligibility(chosen).state === "warning" ? (
                <p className="mt-1 text-xs text-warning">{t("jobs.importJson.queueWarning")}</p>
              ) : null}
            </div>
            {strategy.type === "Prefer" && strategy.queues.length > 1 ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("workflows.creation.resources.removeQueue", {
                  defaultValue: "移除 {{name}}",
                  name: chosen?.name ?? queueId,
                })}
                onClick={() =>
                  onChange({
                    type: "Prefer",
                    queues: strategy.queues.filter((_, position) => position !== index),
                  })
                }
              >
                <X />
              </Button>
            ) : null}
          </div>
        );
      })}
      {strategy.type === "Prefer" && extraQueue ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-full"
          onClick={() =>
            onChange({
              type: "Prefer",
              queues: [...strategy.queues, extraQueue.value],
            })
          }
        >
          <Plus />
          {t("workflows.creation.resources.addQueue", {
            defaultValue: "添加备选队列",
          })}
        </Button>
      ) : null}
    </fieldset>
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
