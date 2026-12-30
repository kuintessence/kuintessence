import {
  type PreferenceSpec,
  type WorkflowPlacementConfig,
  workflowDsl,
} from "@kuintessence/shared/browser";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useBlocker, useNavigate } from "@tanstack/react-router";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  LayoutTemplate,
  Loader2,
  Save,
  Send,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useActiveOrganizationId } from "../../lib/active-organization";
import { ApiError, api } from "../../lib/api-client";
import { getAuthState } from "../../lib/auth";
import {
  listAllNetDriveFiles,
  netDriveFilesKey,
  unavailableFileFields,
} from "../../lib/netdrive-client";
import { useOrganizationChangeGuard } from "../../lib/organization-change-guard";
import {
  consumePendingTemplate,
  getWorkflowTemplate,
  listWorkflowTemplatePage,
} from "../../lib/software-client";
import { carryListReturn } from "../../lib/use-list-history";
import { useWorkspaceGuard } from "../../lib/use-workspace-guard";
import { failedWorkflowRunId, toUserFacingError } from "../../lib/user-facing-error";
import { estimateWorkflow } from "../../lib/workflow-estimate";
import {
  applyWorkflowInputConfiguration,
  extractWorkflowInputModel,
  resolveWorkflowDatasetBinding,
  resolveWorkflowInputModel,
  uniqueWorkflowFiles,
  type WorkflowDatasetCandidate,
  type WorkflowFileCandidate,
  workflowValueIssues,
} from "../../lib/workflow-input-config";
import { parseWorkflowYaml } from "../../lib/workflow-parser";
import { graphToYaml, workflowConnectionCount, yamlToGraph } from "../../lib/yaml-graph-sync";
import type { AgentRow } from "../agents/AgentCard";
import { DatasetLabels } from "../data-market/dataset-reference";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import {
  WorkflowEditorShell,
  type WorkflowEditorShellHandle,
} from "../workflow/WorkflowEditorShell";
import { WorkflowCreationLayout } from "./WorkflowCreationLayout";
import { type WorkflowCreationStep, WorkflowCreationStepper } from "./WorkflowCreationStepper";
import {
  displayCloudPath,
  WorkflowInputsStep,
  type WorkflowInputsStepHandle,
} from "./WorkflowInputsStep";
import {
  type WorkflowSource,
  WorkflowTemplateDecision,
  WorkflowTemplatePickerDialog,
} from "./WorkflowPickerDialogs";
import {
  isComputeEntry,
  isWorkflowBudgetValid,
  isWorkflowQueueSelectable,
  WorkflowCostSummary,
  type WorkflowPlacementDraft,
  type WorkflowQueueOption,
  WorkflowResourcesStep,
  workflowBudgetWarning,
  workflowNodeConstraint,
  workflowQueueIssue,
} from "./WorkflowResourcesStep";
import { WorkflowReviewStep } from "./WorkflowReviewStep";
import { WorkflowStartOverlay } from "./WorkflowStartOverlay";

interface SubmitResp {
  runId: string;
  name?: string;
  status: string;
}

interface WorkflowPrerequisiteBlock {
  code: string;
  message: string;
  remediation?: string;
}

function workflowPrerequisiteBlocks(error: ApiError): WorkflowPrerequisiteBlock[] {
  const details = error.details;
  const candidates = Array.isArray(details)
    ? details
    : details &&
        typeof details === "object" &&
        Array.isArray((details as { blocks?: unknown }).blocks)
      ? (details as { blocks: unknown[] }).blocks
      : [];
  return candidates.flatMap((candidate) => {
    if (!candidate || typeof candidate !== "object") return [];
    const value = candidate as Record<string, unknown>;
    return typeof value.code === "string" && typeof value.message === "string"
      ? [
          {
            code: value.code,
            message: value.message,
            ...(typeof value.remediation === "string" ? { remediation: value.remediation } : {}),
          },
        ]
      : [];
  });
}

interface VisibleQueuesResp {
  queues: WorkflowQueueOption[];
}

interface WorkflowDraftResp {
  updatedAt: string;
  id: string;
  name: string;
  placementConfig: Partial<WorkflowPlacementConfig>;
  yaml: string;
}

async function loadVisibleQueues(): Promise<VisibleQueuesResp> {
  const response = await api.get<VisibleQueuesResp>("/queues/visible");
  const [agentsResult, preferencesResult] = await Promise.allSettled([
    api.get<{ agents: AgentRow[] }>("/agents"),
    api.get<{ spec: PreferenceSpec | null }>("/preferences/global"),
  ]);
  const agents =
    agentsResult.status === "fulfilled" && Array.isArray(agentsResult.value.agents)
      ? agentsResult.value.agents
      : [];
  const costRates =
    preferencesResult.status === "fulfilled" && preferencesResult.value.spec
      ? (preferencesResult.value.spec.costRates ?? {})
      : {};
  const agentsById = new Map(agents.map((agent) => [agent.agentId, agent]));
  return {
    queues: response.queues.map((queue) => {
      const agent = agentsById.get(queue.agentId);
      const clusterName = queue.clusterName ?? agent?.clusterId ?? agent?.siteName ?? null;
      return {
        ...queue,
        clusterName,
        costRate:
          queue.costRate ?? (clusterName === null ? null : (costRates[clusterName] ?? null)),
      };
    }),
  };
}

function workflowDateStamp(now = new Date()): string {
  const year = String(now.getFullYear()).slice(-2);
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}${month}${day}`;
}

function emptyWorkflowYaml(name: string): string {
  return graphToYaml({ name, description: "", parameters: [] }, [], [], { headerComment: false });
}

export function NewWorkflowPage() {
  return (
    <DatasetLabels>
      <WorkflowForm />
    </DatasetLabels>
  );
}

function WorkflowForm() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const activeOrganizationId = useActiveOrganizationId();
  const [resourceNodeId, setResourceNodeId] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const [initialDraft] = useState(() => {
    const pending = consumePendingTemplate();
    const name = t("workflows.creation.defaultName", { date: workflowDateStamp() });
    return {
      yaml: pending?.yaml ?? emptyWorkflowYaml(name),
      name,
      showStart: !pending?.yaml,
    };
  });
  const [yaml, setYaml] = useState(initialDraft.yaml);
  const [workflowName, setWorkflowName] = useState(() => {
    const initial = parseWorkflowYaml(initialDraft.yaml);
    return initial.ok ? initial.workflow.name : initialDraft.name;
  });
  const [startOverlayOpen, setStartOverlayOpen] = useState(initialDraft.showStart);
  const [activeStep, setActiveStep] = useState<WorkflowCreationStep>("edit");
  const [busy, setBusy] = useState(false);
  const [templatePickerOpen, setTemplatePickerOpen] = useState(false);
  const [templatePage, setTemplatePage] = useState(1);
  const [templateQuery, setTemplateQuery] = useState("");
  const [templateTag, setTemplateTag] = useState("");
  const updateTemplateFilters = useCallback((next: { query: string; tag: string }) => {
    setTemplatePage(1);
    setTemplateQuery(next.query);
    setTemplateTag(next.tag);
  }, []);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [pendingTemplate, setPendingTemplate] = useState<WorkflowSource | null>(null);
  const [modified, setModified] = useState(!initialDraft.showStart);
  const changes = useRef(0);
  const markModified = useCallback(() => {
    changes.current += 1;
    setModified(true);
  }, []);
  const [fileDraftId, setFileDraftId] = useState(() => crypto.randomUUID());
  const [showMissingValues, setShowMissingValues] = useState(false);
  const editorRef = useRef<WorkflowEditorShellHandle>(null);
  const [focusTarget, setFocusTarget] = useState<string | null>(null);
  useEffect(() => {
    if (!focusTarget) return;
    if (focusTarget === "workflow-node-palette") editorRef.current?.focusPalette();
    else document.getElementById(focusTarget)?.focus();
    setFocusTarget(null);
  }, [focusTarget]);
  const [draftRequest, setDraftRequest] = useState(() => ({
    id:
      typeof window === "undefined"
        ? null
        : new URLSearchParams(window.location.search).get("draftId"),
  }));
  const [savedDraftId, setSavedDraftId] = useState(draftRequest.id);
  const [draftLoading, setDraftLoading] = useState(Boolean(draftRequest.id));
  const [draftLoadError, setDraftLoadError] = useState<unknown>(null);
  const [savingDraft, setSavingDraft] = useState(false);
  const [draftUpdatedAt, setDraftUpdatedAt] = useState<string>();
  const [draftConflict, setDraftConflict] = useState<"changed" | "deleted" | null>(null);
  const saveInFlight = useRef(false);
  const submitInFlight = useRef(false);
  useOrganizationChangeGuard(
    () => modified,
    () => saveInFlight.current || busy,
  );
  const blocker = useBlocker({
    shouldBlockFn: () => modified || saveInFlight.current || busy,
    enableBeforeUnload: () => modified || saveInFlight.current || busy,
    withResolver: true,
  });
  const isCurrentView = useWorkspaceGuard();
  const [values, setValues] = useState<Record<string, string>>({});
  const [candidates, setCandidates] = useState<WorkflowFileCandidate[]>([]);
  const [bindings, setBindings] = useState<Record<string, WorkflowFileCandidate[]>>({});
  const [datasetBindings, setDatasetBindings] = useState<
    Record<string, WorkflowDatasetCandidate | null>
  >({});
  const [datasetValidity, setDatasetValidity] = useState<Record<string, boolean>>({});
  const [inputsConfirmed, setInputsConfirmed] = useState(false);
  const [associationPromptOpen, setAssociationPromptOpen] = useState(false);
  const [pendingStep, setPendingStep] = useState<WorkflowCreationStep | null>(null);
  const [submitConfirmOpen, setSubmitConfirmOpen] = useState(false);
  const [failedRunId, setFailedRunId] = useState<string | null>(null);
  const [submissionBlocks, setSubmissionBlocks] = useState<WorkflowPrerequisiteBlock[]>([]);
  const inputsStepRef = useRef<WorkflowInputsStepHandle>(null);
  const [placementDraft, setPlacementDraft] = useState<WorkflowPlacementDraft>({
    plannerMode: "Global",
    budgetCap: "",
    nodeConstraints: {},
  });

  const patchDatasetBinding = useCallback(
    (key: string, binding: WorkflowDatasetCandidate | null) => {
      markModified();
      setDatasetBindings((current) => ({ ...current, [key]: binding }));
    },
    [markModified],
  );
  const patchDatasetValidity = useCallback((key: string, valid: boolean) => {
    setDatasetValidity((current) => ({ ...current, [key]: valid }));
  }, []);

  const parsed = useMemo(() => parseWorkflowYaml(yaml), [yaml]);
  const baseInputModel = useMemo(() => extractWorkflowInputModel(yaml), [yaml]);
  const byVersionInputsQ = useQuery({
    queryKey: ["workflow-by-version-inputs", yaml],
    queryFn: () => resolveWorkflowInputModel(yaml, getWorkflowTemplate),
    enabled: parsed.ok && baseInputModel.unresolvedSubworkflowRefs.length > 0,
    retry: false,
  });
  const inputModel = byVersionInputsQ.data ?? baseInputModel;
  const restoredFiles = useQuery({
    queryKey: netDriveFilesKey(activeOrganizationId),
    staleTime: 0,
    queryFn: () => listAllNetDriveFiles(),
    enabled: inputModel.files.some((field) => field.bound.length > 0),
    retry: false,
  });
  // The YAML stores staging names, not the source directory. Resolve current
  // cloud paths by immutable ID without changing the relative execution path.
  const displayedBindings = useMemo(() => {
    if (!restoredFiles.data) return bindings;
    const paths = new Map(
      restoredFiles.data.data.files
        .filter((file) => file.canUse)
        .map((file) => [file.id, displayCloudPath(file.path)]),
    );
    const result = { ...bindings };
    for (const field of inputModel.files) {
      result[field.key] = (bindings[field.key] ?? field.bound).map((file) => {
        const path = file.source === "cloud" ? paths.get(file.id) : undefined;
        return path ? { ...file, path } : file;
      });
    }
    return result;
  }, [restoredFiles.data, bindings, inputModel.files]);

  useEffect(() => {
    setValues((current) =>
      Object.fromEntries(
        inputModel.values.map((requirement) => [
          requirement.key,
          current[requirement.key] ?? requirement.initialValue,
        ]),
      ),
    );
    setBindings((current) =>
      Object.fromEntries(
        inputModel.files.map((requirement) => [
          requirement.key,
          current[requirement.key] ?? requirement.bound,
        ]),
      ),
    );
    setDatasetBindings((current) =>
      Object.fromEntries(
        inputModel.datasets.map((requirement) => [
          requirement.key,
          resolveWorkflowDatasetBinding(current, requirement.key, requirement.bound),
        ]),
      ),
    );
    setDatasetValidity((current) =>
      Object.fromEntries(
        inputModel.datasets.map((requirement) => [
          requirement.key,
          Object.hasOwn(current, requirement.key)
            ? (current[requirement.key] ?? false)
            : requirement.bound === null,
        ]),
      ),
    );
  }, [inputModel]);
  const documentName = parsed.ok ? parsed.workflow.name : null;
  // An incomplete graph temporarily has no parsed title. Recovering the same
  // document must not undo a title entered while its nodes were invalid.
  const lastDocumentName = useRef(documentName);
  useEffect(() => {
    if (documentName === null || documentName === lastDocumentName.current) return;
    lastDocumentName.current = documentName;
    setWorkflowName(documentName);
  }, [documentName]);

  useEffect(() => {
    if (!draftRequest.id) return;
    let cancelled = false;
    setDraftLoading(true);
    setDraftLoadError(null);
    api
      .get<WorkflowDraftResp>(`/workflows/drafts/${encodeURIComponent(draftRequest.id)}`)
      .then((draft) => {
        if (cancelled) return;
        setDraftUpdatedAt(draft.updatedAt);
        setYaml(draft.yaml);
        const savedInputs = extractWorkflowInputModel(draft.yaml);
        setCandidates(uniqueWorkflowFiles(savedInputs.files.flatMap((input) => input.bound)));
        setModified(false);
        setWorkflowName(draft.name);
        setPlacementDraft({
          ...draft.placementConfig,
          plannerMode: draft.placementConfig.plannerMode ?? "Global",
          budgetCap:
            draft.placementConfig.budgetCap == null ? "" : String(draft.placementConfig.budgetCap),
          nodeConstraints: draft.placementConfig.nodeConstraints ?? {},
        });
        setStartOverlayOpen(false);
      })
      .catch((error) => {
        if (!cancelled) setDraftLoadError(error);
      })
      .finally(() => {
        if (!cancelled) setDraftLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [draftRequest]);

  function commitWorkflowName() {
    const name = workflowName.trim();
    const graph = yamlToGraph(yaml);
    if (!name || !graph.ok || graph.graph.header.name === name) return;
    setYaml(graphToYaml({ ...graph.graph.header, name }, graph.graph.nodes, graph.graph.edges));
  }

  const workflowNodes = useMemo(
    () => (parsed.ok ? workflowDsl.workflowNodeEntries(parsed.workflow.spec) : []),
    [parsed],
  );
  const computeNodes = useMemo(() => workflowNodes.filter(isComputeEntry), [workflowNodes]);
  const hasScripts = workflowNodes.some(({ node }) => node.type === "Script");
  const milestonePreferences = useQuery({
    queryKey: ["notifications", getAuthState().revision, "preferences"],
    queryFn: () => api.get<{ webhookUrl: string | null }>("/notifications/preferences"),
    enabled: workflowNodes.some(({ node }) => node.type === "Milestone" && Boolean(node.url)),
    retry: false,
  });
  function nodeBlocker() {
    for (const { node, name } of workflowNodes) {
      if (
        (node.type === "Loop" && !node.body.nodeDrafts.length) ||
        (node.type === "SubWorkflow" &&
          node.ref.kind === "Inline" &&
          !node.ref.body.nodeDrafts.length)
      )
        return t("workflow.editor.properties.emptyBody", { name });
      if (node.type === "SoftwareUsecaseComputing" || node.type === "Script") {
        const deadline = node.requirements?.stopTime;
        if (deadline && deadline * 1000 <= Date.now())
          return t("workflow.editor.properties.expiredDeadline", { name });
      }
      if (
        node.type === "Milestone" &&
        node.url &&
        milestonePreferences.data &&
        node.url !== milestonePreferences.data.webhookUrl
      )
        return t("workflow.editor.properties.wrongWebhook", { name });
    }
    return null;
  }
  const invalidNode = nodeBlocker();
  const hasQueueReferences = computeNodes.some(
    ({ node }) => node.schedulingStrategy && node.schedulingStrategy.type !== "Auto",
  );
  const needsQueuePricing = placementDraft.budgetCap.trim() !== "";
  const queuesQ = useQuery({
    queryKey: ["queues-visible", activeOrganizationId, getAuthState().revision, "workflow"],
    queryFn: loadVisibleQueues,
    enabled:
      parsed.ok &&
      (needsQueuePricing ||
        activeStep === "resources" ||
        activeStep === "review" ||
        hasQueueReferences),
    retry: false,
  });
  const templatesQ = useQuery({
    queryKey: ["software-workflow-templates", templatePage, templateQuery, templateTag],
    queryFn: () =>
      listWorkflowTemplatePage({
        page: templatePage,
        pageSize: 24,
        q: templateQuery,
        tag: templateTag || undefined,
      }),
    enabled: templatePickerOpen,
    retry: false,
  });
  const queuesById = useMemo(
    () => new Map(queuesQ.data?.queues.map((queue) => [queue.queueId, queue])),
    [queuesQ.data],
  );
  const placementSummary = computeNodes.flatMap((entry) => {
    const strategy = entry.node.schedulingStrategy;
    const constraint = workflowNodeConstraint(entry, placementDraft);
    if (!strategy || strategy.type === "Auto") return [];
    const queues = strategy.queues.map((queueId) => {
      const queue = queuesById.get(queueId);
      const issue = workflowQueueIssue(entry, placementDraft, queue, strategy.type);
      const skipped = Boolean(issue && queue && !queue.federation && strategy.type === "Prefer");
      return { queueId, queue, issue, skipped };
    });
    return [
      {
        nodeId: entry.key,
        name: entry.name,
        strategy: strategy.type,
        queues,
        movement: constraint?.dataMovement ?? "Allow",
      },
    ];
  });
  const unavailableQueues = placementSummary.flatMap((node) =>
    node.queues.filter((queue) => queue.issue && !queue.skipped),
  );
  const parsedNodeCount = parsed.ok ? parsed.workflow.spec.nodeDrafts.length : 0;
  const parsedEdgeCount = parsed.ok ? workflowConnectionCount(parsed.workflow.spec) : 0;
  const workflowEstimate = useMemo(
    () => estimateWorkflow(yaml, queuesQ.data?.queues.filter(isWorkflowQueueSelectable) ?? []),
    [queuesQ.data?.queues, yaml],
  );
  const missingRequiredFiles = inputModel.files.filter(
    (requirement) =>
      !requirement.optional &&
      (bindings[requirement.key]?.length ?? requirement.bound.length) === 0,
  );
  const valueIssues = useMemo(() => workflowValueIssues(inputModel, values), [inputModel, values]);
  const invalidValues = Object.keys(valueIssues);
  const malformedValues = invalidValues.filter((key) => valueIssues[key] !== "required");
  const invalidDatasetBindings = inputModel.datasets.filter((requirement) => {
    const selected = resolveWorkflowDatasetBinding(
      datasetBindings,
      requirement.key,
      requirement.bound,
    );
    if (!requirement.usecaseVersionId) return true;
    if (selected === null) return !requirement.optional;
    return datasetValidity[requirement.key] !== true;
  });
  const unresolvedSubworkflowRefs = inputModel.unresolvedSubworkflowRefs;
  const needsInputs = Boolean(
    inputModel.values.length ||
      inputModel.datasets.length ||
      inputModel.files.length ||
      unresolvedSubworkflowRefs.length ||
      byVersionInputsQ.isFetching,
  );
  const branchIncomplete =
    !parsed.ok && parsed.issues?.some((issue) => issue.path.includes("cases"));
  const editIssue = parsed.ok
    ? invalidNode
    : parsed.message.includes("invalid CEL expression")
      ? t("workflows.creation.invalidExpression")
      : t(
          branchIncomplete
            ? "workflows.creation.incompleteBranch"
            : "workflows.creation.readiness.fixYaml",
        );
  const emptyWorkflow = parsed.ok && parsedNodeCount === 0;
  const budgetValid = isWorkflowBudgetValid(placementDraft.budgetCap);
  const warnAboutBudget =
    !queuesQ.isLoading &&
    workflowBudgetWarning(workflowEstimate, placementDraft.budgetCap) !== null;
  const checkingInputs =
    byVersionInputsQ.isLoading || ((needsQueuePricing || hasQueueReferences) && queuesQ.isLoading);
  function inputBlocker() {
    if (malformedValues.length) {
      return t("workflows.creation.readiness.invalidParameters", { count: invalidValues.length });
    }
    if (invalidValues.length) {
      return t("workflows.creation.readiness.fillParameters", { count: invalidValues.length });
    }
    if (missingRequiredFiles.length) {
      return t("workflows.creation.readiness.matchFiles", { count: missingRequiredFiles.length });
    }
    if (inputModel.files.length && !inputsConfirmed)
      return t("workflows.creation.readiness.confirmFiles");
    if (invalidDatasetBindings.length) {
      return t("workflows.creation.readiness.chooseDatasets", {
        count: invalidDatasetBindings.length,
      });
    }
    if (byVersionInputsQ.error) {
      return toUserFacingError(
        byVersionInputsQ.error,
        t("workflows.creation.readiness.loadSubworkflowInputs"),
      );
    }
    if (unresolvedSubworkflowRefs.length) {
      return t("workflows.creation.readiness.resolveSubworkflows", {
        count: unresolvedSubworkflowRefs.length,
        versions: unresolvedSubworkflowRefs.map((block) => block.workflowVersionId).join(", "),
      });
    }
    return null;
  }
  const inputIssue = inputBlocker();
  function submissionBlocker() {
    if (draftLoading || draftLoadError || checkingInputs)
      return t("workflows.creation.readinessChecking");
    if (!workflowName.trim()) return t("workflows.creation.nameRequired");
    if (!budgetValid) return t("workflows.creation.resources.checkBudget");
    if (editIssue) return editIssue;
    if (emptyWorkflow) return t("workflows.creation.readiness.addNode");
    if (inputIssue) return inputIssue;
    if (hasQueueReferences && queuesQ.error) return t("workflows.creation.readiness.loadQueues");
    if (unavailableQueues.length) {
      return t("workflows.creation.readiness.chooseQueue", { count: unavailableQueues.length });
    }
    return null;
  }
  const readinessMessage = submissionBlocker();
  const workflowReady = readinessMessage === null;

  // A draft can be incomplete. Never serialize a malformed value or a pending upload.
  function configuredYaml(
    nextBindings: Record<string, WorkflowFileCandidate[]> = bindings,
    allowIncomplete = false,
  ): string | null {
    const firstIssue = allowIncomplete ? malformedValues[0] : invalidValues[0];
    if (firstIssue) {
      setPendingTemplate(null);
      setShowMissingValues(true);
      setActiveStep("inputs");
      setFocusTarget(`workflow-value-${firstIssue}`);
      return null;
    }
    if (Object.values(nextBindings).some((files) => files.some((file) => !file.sha256))) {
      setPendingTemplate(null);
      setActiveStep("inputs");
      toast.error(t("workflows.creation.inputs.confirmBeforeReview"));
      return null;
    }
    const hasInputs =
      inputModel.values.length || inputModel.files.length || inputModel.datasets.length;
    if (!hasInputs && documentName === workflowName.trim()) return yaml;
    try {
      return applyWorkflowInputConfiguration(
        yaml,
        inputModel,
        values,
        nextBindings,
        datasetBindings,
        workflowName,
      );
    } catch (error) {
      toast.error(toUserFacingError(error, t("workflows.validationFailed")));
      return null;
    }
  }

  function updateDraftLocation(id: string | null) {
    setSavedDraftId(id);
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("draftId", id);
    else url.searchParams.delete("draftId");
    window.history.replaceState(window.history.state, "", url);
  }

  async function saveDraft(asCopy = false) {
    if (saveInFlight.current || draftLoading || draftLoadError) return false;
    if (!parsed.ok) {
      setPendingTemplate(null);
      setActiveStep("edit");
      toast.error(editIssue);
      return false;
    }
    if (!workflowName.trim() || !budgetValid) {
      setPendingTemplate(null);
      if (!workflowName.trim()) {
        setFocusTarget("workflow-name");
      } else {
        setActiveStep("resources");
        setFocusTarget("workflow-placement-budget");
      }
      return false;
    }
    const nextYaml = activeStep === "review" ? yaml : configuredYaml(bindings, true);
    if (nextYaml === null) return false;
    saveInFlight.current = true;
    setSavingDraft(true);
    const savingRevision = changes.current;
    setYaml(nextYaml);
    try {
      const budgetCap = placementDraft.budgetCap.trim();
      const payload = {
        name: workflowName.trim(),
        yaml: nextYaml,
        placementConfig: {
          ...placementDraft,
          budgetCap: budgetCap ? Number(budgetCap) : null,
        },
      };
      const saved =
        savedDraftId && !asCopy
          ? await api.put<WorkflowDraftResp>(`/workflows/drafts/${savedDraftId}`, {
              ...payload,
              updatedAt: draftUpdatedAt,
            })
          : await api.post<WorkflowDraftResp>("/workflows/drafts", payload);
      void queryClient.invalidateQueries({ queryKey: ["workflow-drafts"] });
      if (!isCurrentView()) return false;
      setDraftConflict(null);
      setDraftUpdatedAt(saved.updatedAt);
      updateDraftLocation(saved.id);
      if (changes.current !== savingRevision) {
        toast.success(t("workflows.creation.savedEarlier"));
        return false;
      }
      setModified(false);
      toast.success(t("workflows.creation.draftSaved"));
      return true;
    } catch (error) {
      if (isCurrentView()) {
        setModified(true);
        if (
          !asCopy &&
          savedDraftId &&
          error instanceof ApiError &&
          (error.code === "WORKFLOW_DRAFT_CHANGED" || error.status === 404)
        ) {
          setPendingTemplate(null);
          setDraftConflict(error.status === 404 ? "deleted" : "changed");
        } else {
          toast.error(toUserFacingError(error, t("workflows.creation.draftSaveFailed")));
        }
      }
      return false;
    } finally {
      saveInFlight.current = false;
      if (isCurrentView()) setSavingDraft(false);
    }
  }
  async function onSubmit() {
    if (submitInFlight.current || busy || !workflowReady || activeStep !== "review") return;
    const issue = nodeBlocker();
    if (issue) {
      toast.error(issue);
      return;
    }
    setSubmissionBlocks([]);
    submitInFlight.current = true;
    setFailedRunId(null);
    setBusy(true);
    try {
      const budgetCap = placementDraft.budgetCap.trim();
      const references = inputModel.files.flatMap((field) =>
        (bindings[field.key] ?? field.bound).map((file) => ({
          id: file.id,
          sha256: file.sha256,
          descriptor: field.key,
        })),
      );
      if (references.length) {
        const listing = await listAllNetDriveFiles();
        if (!isCurrentView()) return;
        queryClient.setQueryData(netDriveFilesKey(activeOrganizationId), listing);
        const missing = unavailableFileFields(references, listing.data.files);
        if (missing.size) {
          const fields = inputModel.files.filter((field) => missing.has(field.key));
          setSubmitConfirmOpen(false);
          setInputsConfirmed(false);
          setActiveStep("inputs");
          if (fields[0]) setFocusTarget(`workflow-file-${fields[0].key}`);
          toast.error(
            t("jobs.invalidFiles", { fields: fields.map((field) => field.descriptor).join(", ") }),
          );
          return;
        }
      }
      const r = await api.post<SubmitResp>("/workflows", {
        yaml,
        plannerMode: placementDraft.plannerMode,
        budgetCap: budgetCap ? Number(budgetCap) : null,
        defaultExecutionIdentity: placementDraft.defaultExecutionIdentity,
        placementConstraint: placementDraft.runConstraint,
        subgraphPlacementConstraints: placementDraft.subgraphConstraints,
        nodePlacementConstraints: placementDraft.nodeConstraints,
      });
      void queryClient.invalidateQueries({ queryKey: ["workflows-list"] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard", "workflows"] });
      if (!isCurrentView()) return;
      toast.success(
        r.status === "awaiting_approval"
          ? t("workflows.run.awaitingApprovalNotice")
          : t("workflows.started", {
              name: r.name ?? "workflow",
              count: parsedNodeCount,
            }),
      );
      navigate({
        to: "/workflows/$runId",
        state: carryListReturn,
        params: { runId: r.runId },
        ignoreBlocker: true,
      });
    } catch (err) {
      if (!isCurrentView()) return;
      if (err instanceof ApiError) setSubmissionBlocks(workflowPrerequisiteBlocks(err));
      const failedId = failedWorkflowRunId(err);
      setFailedRunId(failedId);
      toast.error(
        failedId
          ? t("workflows.run.errors.placementFailed.title")
          : toUserFacingError(err, t("workflows.submitFailed")),
      );
    } finally {
      submitInFlight.current = false;
      if (isCurrentView()) setBusy(false);
    }
  }

  function resetInputs(nextYaml: string) {
    const model = extractWorkflowInputModel(nextYaml);
    setFileDraftId(crypto.randomUUID());
    setCandidates([]);
    setValues(Object.fromEntries(model.values.map((field) => [field.key, field.initialValue])));
    setBindings(Object.fromEntries(model.files.map((field) => [field.key, field.bound])));
    setDatasetBindings(Object.fromEntries(model.datasets.map((field) => [field.key, field.bound])));
    setDatasetValidity({});
    setShowMissingValues(false);
    setInputsConfirmed(false);
    setSubmissionBlocks([]);
    setPlacementDraft({ plannerMode: "Global", budgetCap: "", nodeConstraints: {} });
  }

  function applyTemplate(template: WorkflowSource, asCopy: boolean) {
    if (asCopy) updateDraftLocation(null);
    setPendingTemplate(null);
    setSelectedTemplateId(template.id ?? null);
    setWorkflowName(template.name);
    setStartOverlayOpen(false);
    setActiveStep("edit");
    setYaml(template.yamlContent);
    resetInputs(template.yamlContent);
    markModified();
    setFocusTarget("workflow-name");
  }

  function chooseTemplate(template: WorkflowSource) {
    setTemplatePickerOpen(false);
    if (savedDraftId || modified || parsedNodeCount > 0) {
      setPendingTemplate(template);
    } else {
      applyTemplate(template, true);
    }
  }

  function enterConfiguredStep(
    step: WorkflowCreationStep,
    nextBindings: Record<string, WorkflowFileCandidate[]> = bindings,
  ) {
    const nextYaml = configuredYaml(nextBindings);
    if (nextYaml === null) return;
    const result = parseWorkflowYaml(nextYaml);
    if (!result.ok) {
      toast.error(result.message);
      return;
    }
    // The review, clipboard, and run request all read this validated snapshot.
    setYaml(nextYaml);
    setActiveStep(step);
  }

  function addFirstNode() {
    setActiveStep("edit");
    setFocusTarget("workflow-node-palette");
  }

  function goToStep(step: WorkflowCreationStep) {
    if (startOverlayOpen || step === activeStep) return;
    if (step === "edit") {
      setActiveStep(step);
      return;
    }
    if (editIssue) {
      toast.error(editIssue);
      return;
    }
    // An empty draft can hold parameters and a budget, but has nothing to preview.
    if (step === "review" && emptyWorkflow) {
      toast.error(t("workflows.creation.readiness.reviewNeedsNode"));
      addFirstNode();
      return;
    }
    if (step === "inputs") {
      setActiveStep(step);
      return;
    }
    if (
      activeStep === "inputs" &&
      invalidValues.length === 0 &&
      inputModel.files.length > 0 &&
      !inputsConfirmed
    ) {
      const firstMissing = missingRequiredFiles[0];
      if (firstMissing) {
        setFocusTarget(`workflow-file-${firstMissing.key}`);
        toast.error(
          t("workflows.creation.inputs.leaveConfirmMissing", {
            count: missingRequiredFiles.length,
          }),
        );
        return;
      }
      setPendingStep(step);
      setAssociationPromptOpen(true);
      return;
    }
    enterConfiguredStep(step);
  }

  async function confirmAssociationsAndContinue() {
    if (!pendingStep || missingRequiredFiles.length > 0) return;
    setAssociationPromptOpen(false);
    const confirmedBindings = await inputsStepRef.current?.confirmAssociations();
    if (!confirmedBindings) return;
    setBindings(confirmedBindings);
    enterConfiguredStep(pendingStep, confirmedBindings);
    setPendingStep(null);
  }

  if (draftLoading || draftLoadError) {
    return (
      <div
        className="space-y-4 rounded-xl border border-border bg-card p-5"
        data-testid="workflow-draft-load-state"
        aria-busy={draftLoading}
      >
        <h1 className="text-2xl font-semibold tracking-tight">{t("workflows.drafts.openTitle")}</h1>
        {draftLoading ? (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
            {t("workflows.drafts.loading")}
          </p>
        ) : (
          <p role="alert" className="text-sm text-status-failed">
            {toUserFacingError(draftLoadError, t("workflows.drafts.loadFailed"))}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {!draftLoading ? (
            <Button type="button" onClick={() => setDraftRequest((request) => ({ ...request }))}>
              {t("globalError.retry")}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            onClick={() => navigate({ to: "/workflows", state: carryListReturn })}
          >
            {t("workflows.drafts.backToList")}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <WorkflowCreationLayout
      header={
        <div className="kq-flow-heading flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0 flex-[1_1_12rem]">
            <h1 className="text-2xl font-semibold tracking-tight">
              {t("workflows.newWorkflowTitle")}
            </h1>
            <label
              htmlFor="workflow-name"
              className="mb-1 mt-2 block text-xs font-medium text-muted-foreground"
            >
              {t("workflows.creation.workflowName")}
            </label>
            <Input
              id="workflow-name"
              className="w-full sm:max-w-80"
              value={workflowName}
              onChange={(event) => {
                setWorkflowName(event.target.value);
                markModified();
              }}
              onBlur={commitWorkflowName}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
              data-testid="workflow-name-input"
            />
          </div>
          <div
            className="kq-flow-actions flex max-w-full flex-wrap items-center gap-2"
            data-testid="workflow-title-actions"
          >
            {(!startOverlayOpen || !workflowName.trim()) && (
              <SubmissionReadinessStatus
                onAddNode={
                  emptyWorkflow && workflowName.trim() && budgetValid ? addFirstNode : undefined
                }
                blocking={
                  !budgetValid ||
                  !parsed.ok ||
                  malformedValues.length > 0 ||
                  Boolean(queuesQ.error) ||
                  Boolean(byVersionInputsQ.error)
                }
                loading={checkingInputs}
                message={readinessMessage ?? t("workflows.creation.resources.checkBudget")}
                ready={workflowReady && !warnAboutBudget}
                t={t}
              />
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={savingDraft || !workflowName.trim() || !budgetValid}
              onClick={() => void saveDraft()}
              data-testid="workflow-save-draft"
            >
              {savingDraft ? <Loader2 className="animate-spin" /> : <Save />}
              {t("workflows.creation.saveDraft")}
            </Button>
            {!startOverlayOpen && activeStep === "edit" ? (
              <Button
                type="button"
                size="sm"
                onClick={() => void goToStep(needsInputs ? "inputs" : "resources")}
                disabled={Boolean(editIssue)}
                data-testid="workflow-title-next"
              >
                {emptyWorkflow && !needsInputs
                  ? t("workflows.creation.presetResources")
                  : t("common.next")}
                <ArrowRight />
              </Button>
            ) : null}
            {!startOverlayOpen && activeStep === "inputs" ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void goToStep("edit")}
                  data-testid="workflow-title-previous"
                >
                  <ArrowLeft />
                  {t("common.previous")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void goToStep("resources")}
                  data-testid="workflow-title-next"
                >
                  {t("common.next")}
                  <ArrowRight />
                </Button>
              </>
            ) : null}
            {!startOverlayOpen && activeStep === "resources" ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void goToStep(needsInputs ? "inputs" : "edit")}
                  data-testid="workflow-title-previous"
                >
                  <ArrowLeft />
                  {t("common.previous")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void goToStep("review")}
                  data-testid="workflow-title-next"
                >
                  {t("common.next")}
                  <ArrowRight />
                </Button>
              </>
            ) : null}
            {!startOverlayOpen && activeStep === "review" ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void goToStep("resources")}
                  data-testid="workflow-title-previous"
                >
                  <ArrowLeft />
                  {t("common.previous")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={!workflowReady || busy}
                  onClick={() => setSubmitConfirmOpen(true)}
                  data-testid="submit-workflow"
                >
                  {busy ? <Loader2 className="animate-spin" /> : <Send />}
                  {t("workflows.submitWorkflow")}
                </Button>
              </>
            ) : null}
          </div>
        </div>
      }
      steps={
        <WorkflowCreationStepper
          blocked={startOverlayOpen}
          completed={{
            edit: !emptyWorkflow && !editIssue && Boolean(workflowName.trim()),
            inputs: !emptyWorkflow && !inputIssue && !byVersionInputsQ.isFetching,
            resources:
              budgetValid &&
              !checkingInputs &&
              !unavailableQueues.length &&
              !(hasQueueReferences && queuesQ.error),
          }}
          current={activeStep}
          embedded
          onChange={(step) => void goToStep(step)}
        />
      }
    >
      <Dialog
        open={blocker.status === "blocked"}
        onOpenChange={(open) => {
          if (!open) blocker.reset?.();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("workflows.creation.leaveTitle")}</DialogTitle>
            <DialogDescription>
              {busy || savingDraft
                ? t("workflows.creation.waitForWrite")
                : t("workflows.creation.leaveDetail")}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => blocker.reset?.()}>
              {t("workflows.creation.stay")}
            </Button>
            <Button
              variant="outline"
              disabled={busy || savingDraft}
              onClick={() => blocker.proceed?.()}
            >
              {t("workflows.creation.discard")}
            </Button>
            <Button
              disabled={busy || savingDraft}
              onClick={async () => {
                if (await saveDraft()) blocker.proceed?.();
                else blocker.reset?.();
              }}
            >
              {t("workflows.creation.saveAndLeave")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={draftConflict !== null}
        onOpenChange={(open) => {
          if (!open) setDraftConflict(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {draftConflict === "deleted"
                ? t("workflows.creation.draftDeleted")
                : t("workflows.creation.draftChanged")}
            </DialogTitle>
            <DialogDescription>{t("workflows.creation.conflictDetail")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDraftConflict(null)}>
              {t("workflows.creation.stay")}
            </Button>
            {draftConflict === "changed" && (
              <Button
                variant="outline"
                onClick={() => {
                  setDraftConflict(null);
                  setActiveStep("edit");
                  setValues({});
                  setBindings({});
                  setCandidates([]);
                  setDatasetBindings({});
                  setDatasetValidity({});
                  setInputsConfirmed(false);
                  setDraftRequest({ id: savedDraftId });
                }}
              >
                {t("workflows.creation.reloadDraft")}
              </Button>
            )}
            <Button
              disabled={savingDraft}
              onClick={() => {
                setDraftConflict(null);
                void saveDraft(true);
              }}
            >
              {t("workflows.creation.saveCopy")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <WorkflowTemplatePickerDialog
        error={templatesQ.error ?? null}
        onRetry={() => void templatesQ.refetch()}
        hasNext={templatesQ.data?.hasNext ?? false}
        loading={templatesQ.isLoading}
        onApply={chooseTemplate}
        onFiltersChange={updateTemplateFilters}
        onOpenChange={setTemplatePickerOpen}
        onPageChange={setTemplatePage}
        open={templatePickerOpen}
        page={templatesQ.data?.page ?? templatePage}
        selectedId={selectedTemplateId}
        tags={templatesQ.data?.tags ?? []}
        templates={templatesQ.data?.templates ?? []}
        total={templatesQ.data?.total ?? 0}
      />

      {pendingTemplate ? (
        <WorkflowTemplateDecision
          template={pendingTemplate}
          currentName={workflowName || t("workflows.creation.templateDecision.current")}
          currentNodes={parsedNodeCount}
          budgetCap={placementDraft.budgetCap}
          saved={Boolean(savedDraftId)}
          dirty={modified}
          saving={savingDraft}
          onCancel={() => {
            setPendingTemplate(null);
            setFocusTarget("workflow-template-picker-open");
          }}
          onApply={(asCopy) => applyTemplate(pendingTemplate, asCopy)}
          onSaveAndCopy={async () => {
            if (await saveDraft()) applyTemplate(pendingTemplate, true);
          }}
        />
      ) : null}
      <Dialog open={associationPromptOpen} onOpenChange={setAssociationPromptOpen}>
        <DialogContent
          data-testid="workflow-association-confirm-dialog"
          outsideDismissPolicy="never"
        >
          <DialogHeader>
            <DialogTitle>{t("workflows.creation.inputs.leaveConfirmTitle")}</DialogTitle>
            <DialogDescription>
              {t("workflows.creation.inputs.leaveConfirmDescription")}
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <p className="text-sm text-muted-foreground">
              {t("workflows.creation.inputs.leaveConfirmHint")}
            </p>
          </DialogBody>
          <DialogFooter className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="outline" onClick={() => setAssociationPromptOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              disabled={missingRequiredFiles.length > 0}
              onClick={() => void confirmAssociationsAndContinue()}
              data-testid="workflow-association-confirm-continue"
            >
              <CheckCircle2 />
              {t("workflows.creation.inputs.confirmAssociations")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={submitConfirmOpen} onOpenChange={setSubmitConfirmOpen}>
        <DialogContent data-testid="workflow-submit-confirm-dialog" outsideDismissPolicy="never">
          <DialogHeader>
            <DialogTitle>{t("workflows.creation.review.submitConfirmTitle")}</DialogTitle>
            <DialogDescription>
              <span className="block font-medium text-foreground [overflow-wrap:anywhere]">
                {workflowName.trim()}
              </span>
              {t("workflows.creation.review.submitConfirmDescription", {
                edges: parsedEdgeCount,
                nodes: parsedNodeCount,
              })}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-4">
            {hasScripts && (
              <p role="note" className="text-sm">
                {t("workflows.creation.scriptPlacement")}
              </p>
            )}
            <WorkflowCostSummary estimate={workflowEstimate} budgetCap={placementDraft.budgetCap} />
          </DialogBody>
          <DialogFooter className="flex flex-wrap gap-2 sm:justify-end">
            <Button
              type="button"
              variant="ghost"
              className="sm:mr-auto"
              data-testid="workflow-adjust-budget"
              onClick={() => {
                setSubmitConfirmOpen(false);
                setActiveStep("resources");
                setFocusTarget("workflow-placement-budget");
              }}
            >
              {t("workflows.creation.resources.adjustBudget")}
            </Button>
            <Button type="button" variant="outline" onClick={() => setSubmitConfirmOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              disabled={busy || !workflowReady}
              onClick={() => {
                setSubmitConfirmOpen(false);
                void onSubmit();
              }}
              data-testid="workflow-submit-confirm"
            >
              <Send />
              {warnAboutBudget
                ? t("workflows.creation.resources.continueSubmit")
                : t("common.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {activeStep === "edit" ? (
        <div className="space-y-4">
          <div className="relative min-h-80">
            {!startOverlayOpen ? (
              <WorkflowEditorShell
                ref={editorRef}
                value={yaml}
                getExportYaml={() => configuredYaml()}
                onImport={(yamlContent, name) => chooseTemplate({ yamlContent, name })}
                onChange={(nextYaml) => {
                  setYaml(nextYaml);
                  markModified();
                  setInputsConfirmed(false);
                  setSubmissionBlocks([]);
                }}
                actions={
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    id="workflow-template-picker-open"
                    disabled={savingDraft}
                    onClick={() => setTemplatePickerOpen(true)}
                    data-testid="workflow-template-picker-open"
                  >
                    <LayoutTemplate />
                    {t("workflows.templates.choose")}
                  </Button>
                }
              />
            ) : null}
            {startOverlayOpen ? (
              <WorkflowStartOverlay
                onScratch={() => {
                  if (!workflowName.trim()) {
                    setFocusTarget("workflow-name");
                    return;
                  }
                  setYaml(emptyWorkflowYaml(workflowName.trim()));
                  setStartOverlayOpen(false);
                }}
                onTemplate={() => setTemplatePickerOpen(true)}
              />
            ) : null}
          </div>
        </div>
      ) : null}

      {activeStep === "inputs" ? (
        <WorkflowInputsStep
          ref={inputsStepRef}
          valueIssues={valueIssues}
          showMissingValues={showMissingValues}
          bindings={displayedBindings}
          candidates={candidates}
          confirmed={inputsConfirmed}
          datasetBindings={datasetBindings}
          draftId={fileDraftId}
          model={inputModel}
          onBindingsChange={(nextBindings) => {
            setBindings(nextBindings);
            markModified();
            setInputsConfirmed(false);
          }}
          onCandidatesChange={(nextCandidates) => {
            setCandidates(nextCandidates);
            markModified();
            setInputsConfirmed(false);
          }}
          onConfirmedChange={setInputsConfirmed}
          onDatasetBindingChange={patchDatasetBinding}
          onDatasetValidityChange={patchDatasetValidity}
          onValuesChange={(nextValues) => {
            setValues(nextValues);
            markModified();
          }}
          values={values}
        />
      ) : null}

      {activeStep === "review" && failedRunId && (
        <div role="alert" className="space-y-2 rounded-md border border-destructive p-3 text-sm">
          <strong>{t("workflows.run.errors.placementFailed.title")}</strong>
          <p>{t("workflows.run.errors.placementFailed.message")}</p>
          <Link
            to="/workflows/$runId"
            params={{ runId: failedRunId }}
            target="_blank"
            rel="noopener noreferrer"
            className="underline"
          >
            {t("workflows.run.openFailedRun", { id: failedRunId.slice(0, 8) })}
          </Link>
        </div>
      )}
      {activeStep === "review" && hasScripts && (
        <p role="note" className="text-sm">
          {t("workflows.creation.scriptPlacement")}
        </p>
      )}
      {activeStep === "review" ? (
        <WorkflowReviewStep
          bindings={displayedBindings}
          datasetBindings={datasetBindings}
          datasetValidity={datasetValidity}
          edgeCount={parsedEdgeCount}
          estimate={workflowEstimate}
          model={inputModel}
          nodeCount={parsedNodeCount}
          prerequisites={submissionBlocks}
          placementSummary={placementSummary}
          onEditResources={(nodeId) => {
            setResourceNodeId(nodeId);
            goToStep("resources");
          }}
          budgetCap={placementDraft.budgetCap}
          yaml={yaml}
        />
      ) : null}
      {activeStep === "resources" ? (
        <WorkflowResourcesStep
          draft={placementDraft}
          estimate={workflowEstimate}
          onDraftChange={(draft) => {
            setPlacementDraft(draft);
            markModified();
          }}
          onYamlChange={(nextYaml) => {
            setYaml(nextYaml);
            markModified();
          }}
          queues={queuesQ.data?.queues ?? []}
          queuesLoading={queuesQ.isLoading}
          initialNodeId={resourceNodeId}
          onRetryQueues={queuesQ.isError ? () => void queuesQ.refetch() : undefined}
          yaml={yaml}
        />
      ) : null}
    </WorkflowCreationLayout>
  );
}

function SubmissionReadinessStatus({
  onAddNode,
  ready,
  blocking,
  loading,
  message,
  t,
}: {
  onAddNode?: () => void;
  ready: boolean;
  blocking: boolean;
  loading: boolean;
  message: string;
  t: ReturnType<typeof useTranslation>["t"];
}) {
  if (loading) {
    return (
      <Badge
        variant="outline"
        className="min-h-9 max-w-full px-3 [overflow-wrap:anywhere] [&>svg]:shrink-0"
        data-testid="workflow-readiness-loading"
      >
        <Loader2 className="animate-spin" />
        {t("workflows.creation.readinessChecking")}
      </Badge>
    );
  }
  if (onAddNode)
    return (
      <span className="inline-flex">
        <Button
          type="button"
          variant="link"
          size="sm"
          className="px-0"
          onClick={onAddNode}
          data-testid="workflow-readiness"
        >
          {message}
        </Button>
      </span>
    );
  return (
    <Badge
      variant={ready ? "succeeded" : blocking ? "failed" : "pending"}
      className="min-h-9 max-w-full px-3 [overflow-wrap:anywhere] [&>svg]:shrink-0"
      data-testid="workflow-readiness"
    >
      {ready ? <CheckCircle2 /> : blocking ? <AlertTriangle /> : null}
      {ready ? t("workflows.creation.readyToSubmit") : message}
    </Badge>
  );
}
