/**
 * Custom React Flow node renderers for the workflow node types.
 *
 * The node types share a single `NodeShell` driven by a per-type descriptor
 * table (icon, border accent, badge, one-line detail extractor). This keeps the canvas
 * scannable — a user can tell a Loop from a Switch from a usecase-compute node
 * at a glance — without near-identical components.
 */

import { Handle, Position, useUpdateNodeInternals } from "@xyflow/react";
import {
  Box,
  Flag,
  GitBranch,
  Layers,
  type LucideIcon,
  Network,
  Repeat,
  Sigma,
  Terminal,
  Wand2,
} from "lucide-react";
import { createContext, memo, type ReactNode, useContext, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { compactUuid } from "../../lib/format";
import { cn } from "../../lib/utils";
import {
  type GraphNodeData,
  type GraphNodeKind,
  VERTICAL_NODE_WIDTH,
} from "../../lib/yaml-graph-sync";
import { useFluentAppearance } from "../ThemeProvider";
import { workflowInputSlots, workflowOutputSlots } from "./WorkflowSlotMappingDialog";

export interface NodeRenderProps {
  data: GraphNodeData;
  selected?: boolean;
}

const baseClasses = "group relative min-w-[200px] max-w-[260px] rounded-md border bg-card p-3";

interface ConnectionAssistState {
  vertical?: boolean;
  inspectedNodeId?: string | null;
  activeVisualNodeIds?: ReadonlySet<string>;
  activeHandleType: "source" | "target" | null;
  activeNodeId: string | null;
  activeSlotType: "Dataset" | "File" | "Text" | null;
  enabled: boolean;
  revealedInputs: Record<string, string[]>;
  revealedOutputs: Record<string, string[]>;
}

const ConnectionAssistContext = createContext<ConnectionAssistState>({
  activeHandleType: null,
  activeNodeId: null,
  activeSlotType: null,
  enabled: false,
  revealedInputs: {},
  revealedOutputs: {},
});

export function ConnectionAssistProvider({
  children,
  value,
}: {
  children: ReactNode;
  value: ConnectionAssistState;
}) {
  return (
    <ConnectionAssistContext.Provider value={value}>{children}</ConnectionAssistContext.Provider>
  );
}

interface NodeDescriptor {
  icon: LucideIcon;
  iconClass: string;
  borderClass: string;
  badgeKey: string;
}

function whenDetail(data: GraphNodeData): string | undefined {
  return data.when ? `when: ${data.when.expr}` : undefined;
}

const DESCRIPTORS: Record<GraphNodeKind, NodeDescriptor> = {
  Federation: {
    icon: Network,
    iconClass: "text-muted-foreground",
    borderClass: "border-border",
    badgeKey: "Federation",
  },
  SoftwareUsecaseComputing: {
    icon: Terminal,
    iconClass: "text-muted-foreground",
    borderClass: "border-border",
    badgeKey: "SoftwareUsecaseComputing",
  },
  Script: {
    icon: Terminal,
    iconClass: "text-muted-foreground",
    borderClass: "border-border",
    badgeKey: "Script",
  },
  NoAction: {
    icon: Box,
    iconClass: "text-muted-foreground",
    borderClass: "border-dashed border-border",
    badgeKey: "NoAction",
  },
  Milestone: {
    icon: Flag,
    iconClass: "text-emerald-500",
    borderClass: "border-emerald-500/60",
    badgeKey: "Milestone",
  },
  Generate: {
    icon: Wand2,
    iconClass: "text-amber-500",
    borderClass: "border-dashed border-amber-500/60",
    badgeKey: "Generate",
  },
  Loop: {
    icon: Repeat,
    iconClass: "text-sky-500",
    borderClass: "border-2 border-sky-500/60",
    badgeKey: "Loop",
  },
  Reduce: {
    icon: Sigma,
    iconClass: "text-sky-500",
    borderClass: "border-sky-500/60",
    badgeKey: "Reduce",
  },
  Switch: {
    icon: GitBranch,
    iconClass: "text-sky-500",
    borderClass: "border-2 border-sky-500/60",
    badgeKey: "Switch",
  },
  SubWorkflow: {
    icon: Network,
    iconClass: "text-violet-500",
    borderClass: "border-violet-500/60",
    badgeKey: "SubWorkflow",
  },
};

function NodeShell({ data, selected }: NodeRenderProps) {
  const { t } = useTranslation();
  const fluent = useFluentAppearance();
  const connectionAssist = useContext(ConnectionAssistContext);
  const highlighted = selected || connectionAssist.activeVisualNodeIds?.has(data.id);
  const updateNodeInternals = useUpdateNodeInternals();
  const measuredLayout = useRef("");
  const desc = DESCRIPTORS[data.kind] ?? {
    icon: Layers,
    iconClass: "text-muted-foreground",
    borderClass: "border-border",
    badgeKey: data.kind,
  };
  const Icon = desc.icon;
  const detail = nodeDetail(data, t);
  const graphNode = { id: data.id, data, position: { x: 0, y: 0 }, type: data.kind };
  const allInputs = workflowInputSlots(graphNode);
  const allOutputs = workflowOutputSlots(graphNode);
  const inputs = allInputs.filter(
    (slot) => !connectionAssist.activeSlotType || slot.type === connectionAssist.activeSlotType,
  );
  const outputs = allOutputs.filter(
    (slot) => !connectionAssist.activeSlotType || slot.type === connectionAssist.activeSlotType,
  );
  const showInputSlots =
    connectionAssist.enabled &&
    (connectionAssist.activeHandleType !== "target" || connectionAssist.activeNodeId === data.id) &&
    inputs.length > 0;
  const showOutputSlots =
    connectionAssist.enabled &&
    (connectionAssist.activeHandleType !== "source" || connectionAssist.activeNodeId === data.id) &&
    outputs.length > 0;
  const keepInputSlotsVisible =
    connectionAssist.activeHandleType === "source" ||
    (connectionAssist.activeHandleType === "target" && connectionAssist.activeNodeId === data.id) ||
    (connectionAssist.revealedInputs[data.id]?.length ?? 0) > 0;
  const keepOutputSlotsVisible =
    connectionAssist.activeHandleType === "target" ||
    (connectionAssist.activeHandleType === "source" && connectionAssist.activeNodeId === data.id) ||
    (connectionAssist.revealedOutputs[data.id]?.length ?? 0) > 0;
  const connectionHandleLayout = [
    data.id,
    fluent,
    connectionAssist.vertical,
    showInputSlots ? inputs.map((slot) => slot.descriptor).join(",") : "",
    showOutputSlots ? outputs.map((slot) => slot.descriptor).join(",") : "",
  ].join("|");

  useEffect(() => {
    if (measuredLayout.current === connectionHandleLayout) return;
    measuredLayout.current = connectionHandleLayout;
    updateNodeInternals(data.id);
  }, [connectionHandleLayout, data.id, updateNodeInternals]);

  function slotStyle(index: number, count: number, input: boolean) {
    if (fluent) {
      // Keep port labels inside the node width so neighbouring nodes never cover them.
      return {
        left: `${((index + 0.5) * 100) / count}%`,
        top: input ? "-8px" : "calc(100% + 8px)",
        transform: input ? "translate(-50%, -100%)" : "translateX(-50%)",
        right: "auto",
        width: "max-content",
        marginInline: 0,
        maxWidth: `${100 / count}%`,
        minWidth: 0,
      };
    }
    const offset = (index - (count - 1) / 2) * 42;
    return { top: "50%", transform: `translateY(calc(-50% + ${offset}px))` };
  }

  return (
    <div
      data-testid={`rf-node-${data.kind}-${data.id}`}
      data-selected={selected ? "true" : "false"}
      data-kq-workflow-node="true"
      data-node-kind={data.kind}
      data-vertical={connectionAssist.vertical}
      style={connectionAssist.vertical ? { width: VERTICAL_NODE_WIDTH, minWidth: 0 } : undefined}
      data-inspected={connectionAssist.inspectedNodeId === data.id}
      className={cn(baseClasses, desc.borderClass, highlighted ? "ring-2 ring-ring" : "")}
    >
      <Handle
        id="input"
        type="target"
        position={connectionAssist.vertical ? Position.Top : Position.Left}
        className="!h-2.5 !w-2.5 !bg-muted-foreground"
      />
      {showInputSlots
        ? inputs.map((slot) => {
            const revealed = connectionAssist.revealedInputs[data.id]?.includes(slot.descriptor);
            return (
              <div
                key={slot.descriptor}
                className={cn(
                  "pointer-events-auto absolute right-full z-20 mr-3 flex min-w-max items-center whitespace-nowrap rounded-md border border-brand/30 bg-card px-2.5 py-1.5 text-[10px] fluent:text-xs/4 text-card-foreground opacity-0 transition-opacity group-hover:opacity-100",
                  (keepInputSlotsVisible || revealed) && "opacity-100",
                  revealed && "text-brand font-semibold",
                )}
                style={slotStyle(
                  allInputs.findIndex((candidate) => candidate.descriptor === slot.descriptor),
                  allInputs.length,
                  true,
                )}
              >
                <Handle
                  id={`input:${slot.descriptor}`}
                  type="target"
                  position={connectionAssist.vertical ? Position.Top : Position.Left}
                  isConnectable
                  className={cn(
                    "!pointer-events-auto !z-30 !h-3.5 !w-3.5 !border-2 !border-background !bg-brand",
                    !connectionAssist.vertical && "!-left-1.5",
                  )}
                />
                <span className="pointer-events-none truncate" title={slot.descriptor}>
                  {slot.descriptor}, {slot.type}
                </span>
              </div>
            );
          })
        : null}
      <div className="kq-node-title flex items-center justify-between gap-2 text-xs font-medium">
        <span className="flex items-center gap-1 truncate" title={data.name}>
          <Icon className={cn("h-3 w-3", desc.iconClass)} aria-hidden="true" />
          <span className="truncate">{data.name}</span>
        </span>
        <span className="text-[10px] text-muted-foreground">
          {t(`workflow.editor.nodeTypes.${desc.badgeKey}`, { defaultValue: desc.badgeKey })}
        </span>
      </div>
      <div className="mt-1 font-mono text-[10px] fluent:text-xs/4 text-muted-foreground truncate">
        {data.id}
      </div>
      {detail ? (
        <div
          title={detail}
          className="mt-1 text-[11px] fluent:text-xs/4 text-muted-foreground line-clamp-2"
          data-testid={`rf-node-${data.kind}-${data.id}-detail`}
        >
          {detail}
        </div>
      ) : null}
      <Handle
        id="output"
        type="source"
        position={connectionAssist.vertical ? Position.Bottom : Position.Right}
        className="!h-2.5 !w-2.5 !bg-muted-foreground"
      />
      {showOutputSlots
        ? outputs.map((slot) => {
            const revealed = connectionAssist.revealedOutputs[data.id]?.includes(slot.descriptor);
            return (
              <div
                key={slot.descriptor}
                className={cn(
                  "pointer-events-auto absolute left-full z-20 ml-3 flex min-w-max items-center whitespace-nowrap rounded-md border border-brand/30 bg-card px-2.5 py-1.5 text-[10px] fluent:text-xs/4 text-card-foreground opacity-0 transition-opacity group-hover:opacity-100",
                  (keepOutputSlotsVisible || revealed) && "opacity-100",
                  revealed && "text-brand font-semibold",
                )}
                style={slotStyle(
                  allOutputs.findIndex((candidate) => candidate.descriptor === slot.descriptor),
                  allOutputs.length,
                  false,
                )}
              >
                <span className="pointer-events-none truncate" title={slot.descriptor}>
                  {slot.descriptor}, {slot.type}
                </span>
                <Handle
                  id={`output:${slot.descriptor}`}
                  type="source"
                  position={connectionAssist.vertical ? Position.Bottom : Position.Right}
                  isConnectable
                  className={cn(
                    "!pointer-events-auto !z-30 !h-3.5 !w-3.5 !border-2 !border-background !bg-brand",
                    !connectionAssist.vertical && "!-right-1.5",
                  )}
                />
              </div>
            );
          })
        : null}
    </div>
  );
}

function nodeDetail(
  data: GraphNodeData,
  t: ReturnType<typeof useTranslation>["t"],
): string | undefined {
  const raw = data.raw;
  if (raw.type === "SoftwareUsecaseComputing") {
    const usecaseReference = raw.usecaseVersionId ?? raw.usecaseRef?.name;
    if (!usecaseReference) return undefined;
    return t("workflow.editor.nodeDetails.usecaseVersion", {
      id: compactUuid(usecaseReference),
    });
  }
  if (raw.type === "Script") {
    const source = raw.source;
    if (!source) return raw.scriptRef?.name;
    return source.type === "Inline"
      ? t("workflow.editor.nodeDetails.inlineScript", { language: source.language })
      : t("workflow.editor.nodeDetails.assetScript", { revision: source.revision });
  }
  if (raw.type === "Loop") {
    return t("workflow.editor.nodeDetails.loopMode", { mode: raw.mode });
  }
  if (raw.type === "Switch") {
    return t("workflow.editor.nodeDetails.switchCases", { count: raw.cases.length });
  }
  if (raw.type === "SubWorkflow") {
    return t("workflow.editor.nodeDetails.subWorkflowRef", { kind: raw.ref.kind });
  }
  if (raw.type === "Milestone") return raw.customMessage;
  return whenDetail(data);
}

const NodeComponent = memo(NodeShell);

/**
 * Type map consumed by `<ReactFlow nodeTypes={…}>`. The keys MUST match the
 * `node.type` strings emitted by yamlToGraph. Every type maps to the same
 * shell renderer (differentiated by the descriptor table above).
 */
export const NODE_TYPE_MAP: Record<GraphNodeKind, typeof NodeComponent> = {
  Federation: NodeComponent,
  SoftwareUsecaseComputing: NodeComponent,
  Script: NodeComponent,
  NoAction: NodeComponent,
  Milestone: NodeComponent,
  Generate: NodeComponent,
  Loop: NodeComponent,
  Reduce: NodeComponent,
  Switch: NodeComponent,
  SubWorkflow: NodeComponent,
};
