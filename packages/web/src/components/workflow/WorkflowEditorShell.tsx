import { useMediaQuery } from "../../lib/use-media-query";
import { useFluentAppearance } from "../ThemeProvider";
import { NativeSelect } from "../ui/native-select";
import { WorkflowPanel } from "../workflows/WorkflowCreationLayout";

/**
 * Three-pane visual editor shell that owns graph<->YAML synchronization.
 *
 * Sync model:
 *   - graph -> YAML: only changes to the workflow definition leave the editor.
 *   - imported YAML -> graph: validated before it replaces the visual graph.
 */

import { SoftwareAssetPayloadSchema, workflowDsl } from "@kuintessence/shared/browser";
import { useQuery } from "@tanstack/react-query";
import { ReactFlowProvider } from "@xyflow/react";
import { Activity, Copy, FileUp, Sparkles, Waypoints } from "lucide-react";
import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type Ref,
  type RefObject,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { stringify } from "yaml";
import { useActiveOrganizationId } from "../../lib/active-organization";
import { getAuthState } from "../../lib/auth";
import {
  getSandboxScript,
  listSandboxRuntimeProfiles,
  listSandboxScripts,
  type SandboxScriptAsset,
} from "../../lib/sandbox-client";
import { listUsecasePackages, type UsecasePackage } from "../../lib/software-client";
import { toUserFacingError } from "../../lib/user-facing-error";
import { parseWorkflowYaml } from "../../lib/workflow-parser";
import {
  type GraphEdge,
  type GraphHeader,
  type GraphNode,
  type GraphNodeData,
  graphToYaml,
  nextNodePosition,
  yamlToGraph,
} from "../../lib/yaml-graph-sync";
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
import { WorkflowUsecasePickerDialog } from "../workflows/WorkflowPickerDialogs";
import { WorkflowScriptPickerDialog } from "../workflows/WorkflowScriptPickerDialog";
import { NodePalette } from "./NodePalette";
import { PropertiesPanel } from "./PropertiesPanel";
import {
  createWorkflowNode,
  type NodeCreationRequest,
  ReactFlowEditor,
  type ScriptNodeBinding,
  type UsecaseNodeBinding,
  type WorkflowFlowAnimationMode,
} from "./ReactFlowEditor";

const PALETTE_WIDTH = { default: 200, min: 160, max: 360 };
const PROPERTIES_WIDTH = { default: 224, min: 196, max: 440 };
const FLOW_ANIMATION_STORAGE_KEY = "kq.workflow.flow-animation-mode";
const FLOW_ANIMATION_MODES: WorkflowFlowAnimationMode[] = ["off", "hover", "click", "always"];

function initialFlowAnimationMode(): WorkflowFlowAnimationMode {
  if (typeof window === "undefined") return "hover";
  const stored = window.localStorage.getItem(FLOW_ANIMATION_STORAGE_KEY);
  return FLOW_ANIMATION_MODES.includes(stored as WorkflowFlowAnimationMode)
    ? (stored as WorkflowFlowAnimationMode)
    : "hover";
}

export interface WorkflowEditorShellHandle {
  focusPalette: () => void;
}

export interface WorkflowEditorShellProps {
  ref?: Ref<WorkflowEditorShellHandle>;
  actions?: ReactNode;
  getExportYaml?: () => string | null;
  onImport?: (yaml: string, name: string) => void;
  /** Source YAML — flows in from the page. */
  value: string;
  /** Emit a fresh YAML string to the parent (page form, etc). */
  onChange: (yaml: string) => void;
}

interface GraphState {
  header: GraphHeader;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

type ParseError = { ok: false; message: string };

/**
 * Initial graph state — try to parse the incoming YAML. If it doesn't parse,
 * we hold a sentinel header and an empty graph so the editor still renders.
 */
function initialState(
  yaml: string,
  vertical: boolean,
): { graph: GraphState; error: ParseError | null } {
  const parsed = yamlToGraph(yaml, vertical);
  if (parsed.ok) {
    return {
      graph: {
        header: parsed.graph.header,
        nodes: parsed.graph.nodes,
        edges: parsed.graph.edges,
      },
      error: null,
    };
  }
  return {
    graph: {
      header: { name: "(invalid)", parameters: [] },
      nodes: [],
      edges: [],
    },
    error: { ok: false, message: parsed.message },
  };
}

export function WorkflowEditorShell({
  ref,
  actions,
  value,
  onChange,
  getExportYaml,
  onImport,
}: WorkflowEditorShellProps) {
  const { t } = useTranslation();
  const fluent = useFluentAppearance();
  const compact = useMediaQuery("(max-width: 1199px)") && fluent;
  const narrow = useMediaQuery("(max-width: 639px)") && fluent;
  // Cache the other orientation so a round trip keeps manually placed nodes.
  const alternateLayout = useRef<{ yaml: string; vertical: boolean; graph: GraphState } | null>(
    null,
  );
  const [vertical, setVertical] = useState(narrow);
  const [{ graph, error }, setState] = useState(() => initialState(value, vertical));
  const [toolFeedback, setToolFeedback] = useState<{
    key: string;
    failed?: boolean;
  } | null>(null);
  const [loadedGraphRevision, setLoadedGraphRevision] = useState(0);
  const [editingNested, setEditingNested] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [paletteCollapsed, setPaletteCollapsed] = useState(compact);
  const [paletteFocusRequested, setPaletteFocusRequested] = useState(false);
  const [propsCollapsed, setPropsCollapsed] = useState(false);
  const canvasRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (compact) setPaletteCollapsed(true);
  }, [compact]);
  useImperativeHandle(ref, () => ({ focusPalette: () => setPaletteFocusRequested(true) }), []);
  useLayoutEffect(() => {
    if (!paletteFocusRequested) return;
    if (paletteCollapsed) {
      setPaletteCollapsed(false);
      return;
    }
    const firstItem =
      canvasRef.current?.parentElement?.querySelector<HTMLElement>("[data-node-kind]");
    firstItem?.focus({ preventScroll: true });
    firstItem?.scrollIntoView({ block: "center" });
    setPaletteFocusRequested(false);
  }, [paletteCollapsed, paletteFocusRequested]);
  const [connectionAssist, setConnectionAssist] = useState(false);
  const [flowAnimationMode, setFlowAnimationMode] = useState(initialFlowAnimationMode);
  const [externalConnection, setExternalConnection] = useState<{
    key: number;
    source: string;
    target: string;
  } | null>(null);
  const [connectionDropKind, setConnectionDropKind] = useState<GraphNode["data"]["kind"] | null>(
    null,
  );
  const [paletteWidth, setPaletteWidth] = useState(PALETTE_WIDTH.default);
  const [propertiesWidth, setPropertiesWidth] = useState(PROPERTIES_WIDTH.default);
  const activeResize = useRef<PanelResize>(null);
  const [pendingNode, setPendingNode] = useState<NodeCreationRequest | null>(null);
  const [scriptBindingBusy, setScriptBindingBusy] = useState(false);
  const [scriptBindingError, setScriptBindingError] = useState<{
    value: string;
    message: string;
  } | null>(null);
  const showProperties = !fluent || graph.nodes.length > 0;
  const gridTemplateColumns = `${paletteCollapsed ? "36px 0px" : `${paletteWidth}px 6px`} minmax(0,1fr) ${
    !showProperties ? "0px 0px" : propsCollapsed ? "0px 36px" : `6px ${propertiesWidth}px`
  }`;
  const gridStyle = {
    "--workflow-editor-columns": gridTemplateColumns,
  } as CSSProperties;

  // Latest YAML the parent observed. We compare against this before re-emitting
  // so external `value` prop changes (e.g. picking a template) don't trigger
  // a synthetic onChange echo back to the parent.
  const lastEmittedRef = useRef<string>(value);
  const yamlFileInputRef = useRef<HTMLInputElement>(null);
  const connectionRequestKeyRef = useRef(0);
  const activeOrganizationId = useActiveOrganizationId();
  const usecasesQ = useQuery({
    queryKey: ["software-usecases", activeOrganizationId, getAuthState().email],
    queryFn: () => listUsecasePackages({ orgId: activeOrganizationId ?? undefined }),
    enabled:
      pendingNode?.kind === "SoftwareUsecaseComputing" ||
      graph.nodes.some(
        (node) => node.id === selectedId && node.data.kind === "SoftwareUsecaseComputing",
      ),
    retry: false,
  });
  const runtimesQ = useQuery({
    queryKey: ["sandbox-runtime-profiles"],
    queryFn: listSandboxRuntimeProfiles,
    enabled: graph.nodes.some((node) => node.id === selectedId && node.data.kind === "Script"),
    retry: false,
  });

  const scriptsQ = useQuery({
    queryKey: ["sandbox-scripts"],
    queryFn: () => listSandboxScripts(),
    enabled: pendingNode?.kind === "Script",
    retry: false,
  });

  // Only a new source or a breakpoint change may replace the canvas. Reading
  // the current layout here must not reset local edits while the parent catches up.
  const currentLayout = useEffectEvent(() => ({ graph, vertical }));
  useEffect(() => {
    const layout = currentLayout();
    const changed = value !== lastEmittedRef.current;
    if (!changed && narrow === layout.vertical) return;
    const previous = alternateLayout.current;
    alternateLayout.current = changed ? null : { yaml: value, ...layout };
    if (!changed && previous?.yaml === value && previous.vertical === narrow) {
      setVertical(narrow);
      setState({ graph: previous.graph, error: null });
      setLoadedGraphRevision((revision) => revision + 1);
      return;
    }
    lastEmittedRef.current = value;
    setToolFeedback(null);
    const parsed = yamlToGraph(value, narrow);
    if (parsed.ok) {
      setVertical(narrow);
      setLoadedGraphRevision((revision) => revision + 1);
      setState({
        graph: {
          header: parsed.graph.header,
          nodes: parsed.graph.nodes,
          edges: parsed.graph.edges,
        },
        error: null,
      });
    } else if (changed) {
      setState((prev) => ({
        graph: prev.graph,
        error: { ok: false, message: parsed.message },
      }));
    }
  }, [value, narrow]);

  useEffect(() => {
    window.localStorage.setItem(FLOW_ANIMATION_STORAGE_KEY, flowAnimationMode);
  }, [flowAnimationMode]);

  const graphYaml = useMemo(() => graphToYaml(graph.header, graph.nodes, graph.edges), [graph]);
  const graphValidation = useMemo(() => parseWorkflowYaml(graphYaml), [graphYaml]);

  function firstIncompleteBranch() {
    for (const node of graph.nodes) {
      const raw = node.data.raw;
      if (raw.type !== "Switch") continue;
      const index = raw.cases.findIndex(
        (branch) =>
          !workflowDsl.hasValidCelSyntax(branch.when.expr) ||
          !graph.nodes.some((target) => target.id === branch.to),
      );
      if (index !== -1) return { node, index };
    }
    return null;
  }
  const incomplete = graphValidation.ok ? null : firstIncompleteBranch();

  function handleGraphChange(
    nextNodes: GraphNode[],
    nextEdges: GraphEdge[],
    origin: "canvas" | "format" = "canvas",
  ) {
    const nextGraph: GraphState = {
      header: graph.header,
      nodes: nextNodes,
      edges: nextEdges,
    };
    const yaml = graphToYaml(nextGraph.header, nextNodes, nextEdges);
    // React Flow also reports measurements, selection and layout changes on load.
    // Keep that view state without overwriting source YAML or marking the draft dirty.
    if (origin === "canvas" && yaml === graphYaml) {
      setState({ graph: nextGraph, error });
      return;
    }
    setToolFeedback(null);
    setState({ graph: nextGraph, error: null });
    lastEmittedRef.current = yaml;
    onChange(yaml);
  }

  function handlePatch(nodeId: string, patch: Partial<GraphNodeData>) {
    const nextRaw = patch.raw;
    if (nextRaw?.type === "SoftwareUsecaseComputing") {
      const current = graph.nodes.find((node) => node.id === nodeId)?.data.raw;
      const pkg = usecasesQ.data?.find((candidate) => candidate.id === nextRaw.usecaseVersionId);
      if (
        pkg &&
        current?.type === "SoftwareUsecaseComputing" &&
        current.usecaseVersionId !== nextRaw.usecaseVersionId
      ) {
        const slots = buildUsecaseInputSlots(pkg).map((slot) => {
          const existing = current.inputSlots?.find(
            (old) => old.descriptor === slot.descriptor && old.type === slot.type,
          );
          if (
            !existing ||
            (existing.type === "File" && slot.type === "File" && existing.isBatch !== slot.isBatch)
          )
            return slot;
          // Bindings belong to the workflow. File names, cardinality and
          // required status belong to the newly selected package.
          if (slot.type === "Dataset" && existing.type === "Dataset")
            return { ...slot, contents: existing.contents };
          if (slot.type === "File" && existing.type === "File") {
            return {
              ...slot,
              contents: existing.contents,
              from: existing.from,
              sources: existing.sources,
              select: existing.select,
            };
          }
          if (slot.type === "Text" && existing.type === "Text") {
            return {
              ...slot,
              contents: existing.contents,
              from: existing.from,
              sources: existing.sources,
              select: existing.select,
            };
          }
          return slot;
        });
        patch = {
          ...patch,
          raw: {
            ...nextRaw,
            inputSlots: slots,
            outputSlots: (pkg.spec.filesomeOutputs ?? []).map((output) => ({
              type: "File" as const,
              descriptor: output.descriptor,
              optional: false,
              origin: "UsecaseOut" as const,
              isBatch: output.fileKind.kind === "Batched",
            })),
          },
        };
      }
    }
    setState((prev) => {
      const nextNodes = prev.graph.nodes.map((n) => {
        if (n.id !== nodeId) return n;
        return {
          ...n,
          data: {
            ...n.data,
            ...patch,
            // Preserve identity fields that callers rarely supply but downstream
            // code depends on. Only overwrite when explicitly provided.
            id: patch.id ?? n.data.id,
            kind: patch.kind ?? n.data.kind,
            raw: patch.raw ?? n.data.raw,
          },
        };
      });
      const nextGraph: GraphState = {
        header: prev.graph.header,
        nodes: nextNodes,
        edges: prev.graph.edges,
      };
      const yaml = graphToYaml(nextGraph.header, nextNodes, prev.graph.edges);
      lastEmittedRef.current = yaml;
      onChange(yaml);
      return { graph: nextGraph, error: null };
    });
  }

  function handleEdgePatch(edgeId: string, patch: Partial<GraphEdge>) {
    const nextEdges = graph.edges.map((edge) =>
      edge.id === edgeId ? { ...edge, ...patch, id: edge.id } : edge,
    );
    handleGraphChange(graph.nodes, nextEdges);
  }

  function formatWorkflow() {
    const normalized = yamlToGraph(graphYaml, narrow);
    if (!normalized.ok) {
      setToolFeedback({ key: "workflow.editor.formatFailed", failed: true });
      return;
    }
    setVertical(narrow);
    setLoadedGraphRevision((revision) => revision + 1);
    handleGraphChange(normalized.graph.nodes, normalized.graph.edges, "format");
    setToolFeedback({ key: "workflow.editor.formatted" });
  }

  async function copyYaml() {
    try {
      const exportYaml = getExportYaml ? getExportYaml() : value;
      if (exportYaml === null) return;
      await navigator.clipboard.writeText(exportYaml);
      setToolFeedback({ key: "workflow.editor.yamlCopied" });
    } catch {
      setToolFeedback({ key: "workflow.editor.yamlCopyFailed", failed: true });
    }
  }

  async function importYaml(file: File | undefined) {
    if (!file) return;
    const imported = await file.text();
    const parsed = yamlToGraph(imported, narrow);
    if (!parsed.ok) {
      setToolFeedback({ key: "workflow.editor.yamlImportFailed", failed: true });
      return;
    }
    if (onImport) {
      onImport(imported, parsed.graph.header.name);
      return;
    }
    setVertical(narrow);
    setLoadedGraphRevision((revision) => revision + 1);
    setState({
      graph: {
        header: parsed.graph.header,
        nodes: parsed.graph.nodes,
        edges: parsed.graph.edges,
      },
      error: null,
    });
    lastEmittedRef.current = imported;
    onChange(imported);
    setToolFeedback({ key: "workflow.editor.yamlImported" });
  }

  const selectedNode = useMemo<GraphNode | null>(
    () => graph.nodes.find((n) => n.id === selectedId) ?? null,
    [graph.nodes, selectedId],
  );
  const selectedEdge = useMemo<GraphEdge | null>(
    () => graph.edges.find((edge) => edge.id === selectedEdgeId) ?? null,
    [graph.edges, selectedEdgeId],
  );

  function localizedNodeName(kind: GraphNode["data"]["kind"]): string {
    const count = graph.nodes.filter((node) => node.data.kind === kind).length + 1;
    return `${t(`workflow.editor.nodeTypes.${kind}`, { defaultValue: kind })} ${count}`;
  }

  function addRequestedNode(
    request: NodeCreationRequest,
    name?: string,
    binding?: UsecaseNodeBinding,
    scriptBinding?: ScriptNodeBinding,
  ) {
    const created = createWorkflowNode(
      request.kind,
      graph.nodes,
      request.position,
      name ?? localizedNodeName(request.kind),
      binding,
      scriptBinding,
    );
    handleGraphChange([...graph.nodes, created], graph.edges);
    if (compact) setPaletteCollapsed(true);
    setSelectedId(created.id);
    setSelectedEdgeId(null);
    if (request.connectFrom) {
      connectionRequestKeyRef.current += 1;
      setExternalConnection({
        key: connectionRequestKeyRef.current,
        source: request.connectFrom,
        target: created.id,
      });
    }
  }

  function requestNodeCreation(request: NodeCreationRequest) {
    if (request.kind === "SoftwareUsecaseComputing" || request.kind === "Script") {
      setScriptBindingError(null);
      setPendingNode(request);
      return;
    }
    addRequestedNode(request);
  }

  function addUsecaseNode(pkg: UsecasePackage) {
    if (!pendingNode || !pkg.publishedSoftwareRevisionId) {
      toast.error(t("workflow.editor.usecasePicker.invalidRevision"));
      return;
    }
    addRequestedNode(pendingNode, pkg.name, {
      usecaseVersionId: pkg.id,
      softwareVersionId: pkg.publishedSoftwareRevisionId,
      inputSlots: buildUsecaseInputSlots(pkg),
      outputSlots: (pkg.spec.filesomeOutputs ?? []).map((output) => ({
        type: "File" as const,
        descriptor: output.descriptor,
        optional: false,
        origin: "UsecaseOut" as const,
        isBatch: output.fileKind.kind === "Batched",
      })),
    });
    setPendingNode(null);
  }

  async function addScriptNode(asset: SandboxScriptAsset) {
    if (pendingNode?.kind !== "Script") return;
    setScriptBindingError(null);
    setScriptBindingBusy(true);
    try {
      const detail = await getSandboxScript(asset.id);
      const revision = detail.revisions.toSorted(
        (left, right) => right.revision - left.revision,
      )[0];
      const parsed = SoftwareAssetPayloadSchema.safeParse(revision?.payload);
      if (!revision?.contentSha256 || !parsed.success || parsed.data.kind !== "sandbox-script") {
        setScriptBindingError({
          value: asset.id,
          message: t("workflow.editor.scriptPicker.invalidRevision"),
        });
        return;
      }
      const payload = parsed.data;
      addRequestedNode(pendingNode, asset.name, undefined, {
        source: {
          type: "AssetRevision",
          assetId: asset.id,
          revision: revision.revision,
          sha256: revision.contentSha256,
        },
        ...(payload.runtimeContractRef
          ? { runtimeContractRef: payload.runtimeContractRef }
          : { runtimeProfileId: payload.runtimeProfileId }),
        inputs: payload.inputs,
        outputs: payload.outputs,
      });
      setPendingNode(null);
    } catch (error) {
      setScriptBindingError({
        value: asset.id,
        message: toUserFacingError(error, t("workflow.editor.scriptPicker.revisionLoadFailed")),
      });
    } finally {
      setScriptBindingBusy(false);
    }
  }

  return (
    <WorkflowPanel data-testid="rf-shell" className="kq-editor flex flex-col">
      <div className="flex flex-col gap-3 border-b border-border px-4 py-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0">
          <h3 className="kq-section-title text-base font-semibold">
            {t("workflow.editor.title", { defaultValue: "Workflow editor" })}
          </h3>
          <div role="status" aria-live="polite" aria-atomic="true">
            {toolFeedback && (
              <p
                className={
                  toolFeedback.failed
                    ? "text-sm text-status-failed"
                    : "text-xs text-muted-foreground"
                }
              >
                {t(toolFeedback.key)}
              </p>
            )}
          </div>
        </div>
        <div className="kq-editor-tools flex flex-wrap items-center gap-2">
          {error ? (
            <span
              data-testid="rf-shell-sync-error"
              className=" px-3 py-1 font-mono text-[11px] text-status-failed"
            >
              {t("workflow.editor.canvas.syncError", {
                defaultValue: "YAML parse error, edits paused",
              })}
            </span>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            title={t("workflow.editor.format")}
            data-testid="rf-shell-format"
            onClick={formatWorkflow}
          >
            <Sparkles className="h-3.5 w-3.5" />
            {t("workflow.editor.format")}
          </Button>
          <Button
            type="button"
            variant={connectionAssist ? "secondary" : "outline"}
            size="sm"
            aria-pressed={connectionAssist}
            title={t("workflow.editor.connectionAssist")}
            data-testid="rf-shell-connection-assist"
            onClick={() => setConnectionAssist((current) => !current)}
          >
            <Waypoints className="h-3.5 w-3.5" />
            {t("workflow.editor.connectionAssist")}
          </Button>
          <label className="relative flex h-8 items-center border-b border-input pl-8 pr-2 text-xs">
            <Activity className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-muted-foreground" />
            <span className="sr-only">{t("workflow.editor.flowAnimation.label")}</span>
            <NativeSelect
              className="h-full max-w-28 pr-1"
              aria-label={t("workflow.editor.flowAnimation.label")}
              title={t("workflow.editor.flowAnimation.label")}
              value={flowAnimationMode}
              onChange={(event) =>
                setFlowAnimationMode(event.target.value as WorkflowFlowAnimationMode)
              }
              data-testid="rf-shell-flow-animation"
            >
              {FLOW_ANIMATION_MODES.map((mode) => (
                <option key={mode} value={mode}>
                  {t(`workflow.editor.flowAnimation.${mode}`)}
                </option>
              ))}
            </NativeSelect>
          </label>
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="h-8 w-8"
            data-testid="rf-shell-copy-yaml"
            aria-label={t("workflow.editor.copyYaml")}
            title={t("workflow.editor.copyYaml")}
            onClick={() => void copyYaml()}
          >
            <Copy className="h-3.5 w-3.5" />
            <span className="sr-only">{t("workflow.editor.copyYaml")}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="h-8 w-8"
            data-testid="rf-shell-import-yaml"
            aria-label={t("workflow.editor.importYaml")}
            title={t("workflow.editor.importYaml")}
            onClick={() => yamlFileInputRef.current?.click()}
          >
            <FileUp className="h-3.5 w-3.5" />
            <span className="sr-only">{t("workflow.editor.importYaml")}</span>
          </Button>
          <input
            ref={yamlFileInputRef}
            type="file"
            accept=".yaml,.yml,text/yaml,application/yaml"
            className="sr-only"
            onChange={(event) => {
              void importYaml(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
          {actions}
        </div>
      </div>

      <div
        className="kq-editor-grid grid min-h-[760px] grid-cols-1 overflow-auto lg:h-[64vh] lg:min-h-0 lg:grid-cols-[var(--workflow-editor-columns)] lg:overflow-hidden"
        style={gridStyle}
        data-testid="rf-shell-grid"
      >
        <NodePalette
          connectionDropKind={connectionDropKind}
          collapsed={paletteCollapsed}
          onToggleCollapsed={() => setPaletteCollapsed((v) => !v)}
          onAdd={(kind) =>
            requestNodeCreation({
              kind,
              position: nextNodePosition(graph.nodes, vertical),
            })
          }
        />
        <PanelResizeHandle
          activeResize={activeResize}
          side="left"
          value={paletteWidth}
          limits={PALETTE_WIDTH}
          onChange={setPaletteWidth}
          hidden={paletteCollapsed}
          label={t("workflow.editor.resizePalette")}
        />
        <div
          ref={canvasRef}
          data-multinode={graph.nodes.length >= 3}
          className="kq-flow-canvas relative min-h-[420px] w-full overflow-hidden border-y border-border bg-background lg:h-full lg:min-h-0 lg:border-y-0"
        >
          {fluent && !graph.nodes.length ? (
            paletteCollapsed ? (
              <Button
                type="button"
                variant="outline"
                className="kq-flow-add"
                onClick={() => setPaletteCollapsed(false)}
              >
                <Waypoints />
                {t("workflow.editor.expandPalette")}
              </Button>
            ) : (
              <p className="kq-flow-add pointer-events-none text-sm text-muted-foreground">
                {t("workflow.editor.canvas.empty")}
              </p>
            )
          ) : null}
          {fluent && (selectedNode || selectedEdge) ? (
            <Button
              className="kq-inspect-link"
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setPropsCollapsed(false);
                requestAnimationFrame(() => {
                  const panel =
                    canvasRef.current?.parentElement?.querySelector<HTMLElement>(
                      "aside:last-child",
                    );
                  panel?.scrollIntoView({ block: "center" });
                  panel?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
                });
              }}
            >
              {t(
                selectedEdge
                  ? "workflow.editor.properties.edgeTitle"
                  : "workflow.editor.properties.title",
              )}
            </Button>
          ) : null}
          <ReactFlowProvider key={loadedGraphRevision}>
            <ReactFlowEditor
              vertical={vertical}
              nodes={graph.nodes}
              edges={graph.edges}
              onChange={handleGraphChange}
              inspectedNodeId={selectedNode?.id}
              inspectedEdgeId={selectedEdge?.id}
              onSelectionChange={(nodeId) => {
                if (nodeId && compact) setPaletteCollapsed(true);
                setSelectedId(nodeId);
              }}
              onEdgeSelectionChange={setSelectedEdgeId}
              onRequestCreate={requestNodeCreation}
              connectionAssist={connectionAssist}
              flowAnimationMode={flowAnimationMode}
              externalConnection={externalConnection}
              onExternalConnectionHandled={() => setExternalConnection(null)}
              onConnectionPaletteHover={setConnectionDropKind}
            />
          </ReactFlowProvider>
        </div>
        {showProperties && (
          <>
            <PanelResizeHandle
              activeResize={activeResize}
              side="right"
              value={propertiesWidth}
              limits={PROPERTIES_WIDTH}
              onChange={setPropertiesWidth}
              hidden={propsCollapsed}
              label={t("workflow.editor.resizeProperties")}
            />
            <PropertiesPanel
              catalogState={{
                loading:
                  selectedNode?.data.kind === "Script" ? runtimesQ.isLoading : usecasesQ.isLoading,
                error:
                  selectedNode?.data.kind === "Script"
                    ? runtimesQ.error
                      ? toUserFacingError(runtimesQ.error, t("common.loadFailed"))
                      : undefined
                    : usecasesQ.error
                      ? toUserFacingError(usecasesQ.error, t("common.loadFailed"))
                      : undefined,
                onRetry: () => {
                  if (selectedNode?.data.kind === "Script") void runtimesQ.refetch();
                  else void usecasesQ.refetch();
                },
              }}
              nodes={graph.nodes}
              usecases={usecasesQ.data ?? []}
              runtimes={(runtimesQ.data ?? []).map((profile) => ({
                value: profile.id,
                label: profile.name,
                description: `${profile.language} ${profile.languageVersion}`,
                disabled: profile.lifecycle !== "active",
                disabledReason: profile.lifecycle !== "active" ? profile.lifecycle : undefined,
              }))}
              selected={selectedNode}
              edges={graph.edges}
              onEditNested={() => setEditingNested(true)}
              selectedEdge={selectedEdge}
              onPatch={handlePatch}
              onEdgePatch={handleEdgePatch}
              collapsed={propsCollapsed}
              onToggleCollapsed={() => {
                if (compact && !propsCollapsed)
                  canvasRef.current?.scrollIntoView({ block: "center" });
                setPropsCollapsed(!propsCollapsed);
              }}
            />
          </>
        )}
      </div>
      {!error && !graphValidation.ok ? (
        <div
          role="alert"
          data-testid="rf-shell-reference-error"
          className="border-b border-border p-3 text-sm"
        >
          {incomplete && (
            <Button
              type="button"
              variant="link"
              className="h-auto whitespace-normal p-0 text-left"
              onClick={() => {
                setSelectedId(incomplete.node.id);
                setSelectedEdgeId(null);
                setPropsCollapsed(false);
                requestAnimationFrame(() => {
                  const panel = canvasRef.current?.parentElement?.querySelector("aside:last-child");
                  const condition = panel?.querySelector<HTMLInputElement>(
                    `[data-branch-field="when-${incomplete.index}"]`,
                  );
                  const field =
                    condition && workflowDsl.hasValidCelSyntax(condition.value)
                      ? panel?.querySelector<HTMLElement>(`[id$="-target-${incomplete.index}"]`)
                      : condition;
                  field?.focus();
                  field?.scrollIntoView({ block: "center" });
                });
              }}
            >
              {t("workflow.editor.properties.locateBranch", {
                name: incomplete.node.data.name,
                index: incomplete.index + 1,
              })}
            </Button>
          )}
          <details>
            <summary className="cursor-pointer font-medium text-status-failed">
              {t("workflow.editor.validationDetails")}
            </summary>
            <p className="mt-2 break-words text-xs text-muted-foreground">
              {graphValidation.message}
            </p>
            {graphValidation.issues?.length ? (
              <ul className="mt-1 list-inside list-disc break-words text-xs text-muted-foreground">
                {graphValidation.issues.map((issue) => (
                  <li key={`${issue.path.join(".")}:${issue.message}`}>
                    {issue.path.join(".")}, {issue.message}
                  </li>
                ))}
              </ul>
            ) : null}
          </details>
        </div>
      ) : null}
      {editingNested && selectedNode ? (
        <NestedWorkflowEditor
          key={selectedNode.id}
          node={selectedNode.data.raw}
          parameters={nestedWorkflowParameters(selectedNode.data.raw, graph.header.parameters)}
          onCancel={() => setEditingNested(false)}
          onApply={(raw) => {
            handlePatch(selectedNode.id, { raw });
            setEditingNested(false);
          }}
        />
      ) : null}
      <WorkflowUsecasePickerDialog
        error={usecasesQ.error ?? null}
        onRetry={() => void usecasesQ.refetch()}
        loading={usecasesQ.isLoading}
        onApply={addUsecaseNode}
        onOpenChange={(open) => {
          if (!open) setPendingNode(null);
        }}
        open={pendingNode?.kind === "SoftwareUsecaseComputing"}
        packages={usecasesQ.data ?? []}
      />
      <WorkflowScriptPickerDialog
        busy={scriptBindingBusy}
        error={
          scriptsQ.error
            ? toUserFacingError(scriptsQ.error, t("workflow.editor.scriptPicker.loadFailed"))
            : undefined
        }
        selectionError={scriptBindingError}
        onRetry={() => void scriptsQ.refetch()}
        loading={scriptsQ.isLoading}
        onApply={addScriptNode}
        onOpenChange={(open) => {
          if (!open) setPendingNode(null);
        }}
        open={pendingNode?.kind === "Script"}
        scripts={scriptsQ.isSuccess ? scriptsQ.data : []}
      />
    </WorkflowPanel>
  );
}

function nestedWorkflowParameters(
  node: workflowDsl.WorkflowNode,
  parentParameters: GraphHeader["parameters"],
): GraphHeader["parameters"] {
  if (node.type !== "SubWorkflow") return parentParameters;

  // The temporary editor header mirrors the child scope. Only the body is saved.
  const parentTypes = new Map(parentParameters.map(({ name, type }) => [name, type]));
  const parameters = new Map<string, workflowDsl.Parameter>();
  for (const { from, to } of node.inputs ?? []) {
    const sourceType = "param" in from ? parentTypes.get(from.param) : undefined;
    parameters.set(to.param, { name: to.param, type: sourceType ?? "json", required: true });
  }
  return [...parameters.values()];
}

function NestedWorkflowEditor({
  node,
  parameters,
  onApply,
  onCancel,
}: {
  node: workflowDsl.WorkflowNode;
  parameters: GraphHeader["parameters"];
  onApply: (updated: workflowDsl.WorkflowNode) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(() => {
    const spec =
      node.type === "Loop"
        ? node.body
        : node.type === "SubWorkflow" && node.ref.kind === "Inline"
          ? node.ref.body
          : undefined;
    return stringify({ name: node.name || node.id, parameters, spec });
  });
  const parsed = useMemo(() => parseWorkflowYaml(draft), [draft]);
  const body = parsed.ok ? parsed.workflow.spec : undefined;
  const empty = body?.nodeDrafts.length === 0;

  function applyBody() {
    if (!body || empty) return;
    if (node.type === "Loop") onApply({ ...node, body });
    if (node.type === "SubWorkflow" && node.ref.kind === "Inline") {
      onApply({ ...node, ref: { kind: "Inline", body } });
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <DialogContent
        className="w-[min(calc(100vw-1rem),96rem)]"
        data-testid="rf-nested-dialog"
        outsideDismissPolicy="never"
        dismissible={false}
      >
        <DialogHeader>
          <DialogTitle>
            {t("workflow.editor.properties.editBody", { name: node.name || node.id })}
          </DialogTitle>
          <DialogDescription>{t("workflow.editor.properties.nestedScope")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <WorkflowEditorShell
            value={draft}
            onChange={setDraft}
            onImport={(yaml) => {
              const imported = yamlToGraph(yaml);
              if (imported.ok) {
                const { header, nodes, edges } = imported.graph;
                setDraft(graphToYaml({ ...header, parameters }, nodes, edges));
              }
            }}
          />
        </DialogBody>
        <DialogFooter className="flex items-center justify-end gap-2">
          {empty ? (
            <span className="mr-auto text-sm text-muted-foreground">
              {t("workflow.editor.properties.emptyNested")}
            </span>
          ) : null}
          <Button type="button" variant="outline" onClick={onCancel}>
            {t("workflow.editor.properties.cancelBody")}
          </Button>
          <Button
            type="button"
            disabled={!body || empty}
            onClick={applyBody}
            data-testid="rf-apply-nested"
          >
            {t("workflow.editor.properties.applyBody")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function buildUsecaseInputSlots(
  pkg: UsecasePackage,
): NonNullable<UsecaseNodeBinding["inputSlots"]> {
  const datasets =
    pkg.spec.softwareRef !== undefined
      ? pkg.spec.inputs
          .filter((input) => input.type === "Dataset")
          .map((input) => ({
            type: "Dataset" as const,
            descriptor: input.descriptor,
            optional: !input.required,
            contents: null,
          }))
      : [];
  const datasetDescriptors = new Set(datasets.map((slot) => slot.descriptor));
  const materialSlots = pkg.spec.usecase.inputSlots
    .filter((slot) => !datasetDescriptors.has(slot.descriptor))
    .map((slot) => {
      if (slot.kind === "Text") {
        return { type: "Text" as const, descriptor: slot.descriptor, optional: false };
      }
      const fileReference = slot.refMaterials.find(
        (reference) => reference.kind === "FileInputRef",
      );
      const material = pkg.spec.filesomeInputs.find(
        (candidate) => candidate.descriptor === (fileReference?.descriptor ?? slot.descriptor),
      );
      return {
        type: "File" as const,
        descriptor: slot.descriptor,
        optional: false,
        isBatch: material?.fileKind.kind === "Batched",
        expectedFileName: material?.fileKind.kind === "Normal" ? material.fileKind.name : undefined,
      };
    });
  const seen = new Set<string>();
  return [...materialSlots, ...datasets].filter((slot) => {
    if (seen.has(slot.descriptor)) return false;
    seen.add(slot.descriptor);
    return true;
  });
}

type PanelResize = { side: "left" | "right"; stop: () => void };

function PanelResizeHandle({
  activeResize,
  hidden,
  label,
  limits,
  onChange,
  side,
  value,
}: {
  activeResize: RefObject<PanelResize | null>;
  hidden: boolean;
  label: string;
  limits: { min: number; max: number };
  onChange: (value: number) => void;
  side: PanelResize["side"];
  value: number;
}) {
  useLayoutEffect(() => {
    if (hidden) return;
    return () => {
      if (activeResize.current?.side === side) activeResize.current.stop();
    };
  }, [activeResize, hidden, side]);

  function clamp(next: number) {
    return Math.min(limits.max, Math.max(limits.min, next));
  }

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (hidden) return;
    event.preventDefault();
    activeResize.current?.stop();

    const { clientX: startX, pointerId } = event;
    const { style } = document.body;
    const previousCursor = style.cursor;
    const previousUserSelect = style.userSelect;
    const startValue = value;
    const move = (moveEvent: globalThis.PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      const delta = moveEvent.clientX - startX;
      onChange(clamp(startValue + (side === "left" ? delta : -delta)));
    };
    const finish = (endEvent: globalThis.PointerEvent) => {
      if (endEvent.pointerId === pointerId) stop();
    };
    const stop = () => {
      if (activeResize.current?.stop !== stop) return;
      activeResize.current = null;
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", finish);
      document.removeEventListener("pointercancel", finish);
      window.removeEventListener("blur", stop);
      window.removeEventListener("resize", stop);
      style.cursor = previousCursor;
      style.userSelect = previousUserSelect;
    };
    activeResize.current = { side, stop };
    style.cursor = "col-resize";
    style.userSelect = "none";
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", finish);
    document.addEventListener("pointercancel", finish);
    window.addEventListener("blur", stop);
    window.addEventListener("resize", stop);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const direction = event.key === "ArrowRight" ? 1 : -1;
    onChange(clamp(value + (side === "left" ? direction : -direction) * 12));
  }

  return (
    <hr
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={limits.min}
      aria-valuemax={limits.max}
      aria-valuenow={value}
      tabIndex={hidden ? -1 : 0}
      onPointerDown={handlePointerDown}
      onKeyDown={handleKeyDown}
      className={`relative hidden h-full cursor-col-resize touch-none border-0 bg-border/50 outline-none transition-colors hover:bg-brand focus:bg-brand lg:block ${
        hidden ? "pointer-events-none opacity-0" : ""
      }`}
      data-testid={`rf-${side}-resize-handle`}
    />
  );
}
