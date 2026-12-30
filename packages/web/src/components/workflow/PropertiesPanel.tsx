import type { UsecasePackage } from "../../lib/software-client";
import { NativeSelect } from "../ui/native-select";
import {
  type ResourceOption,
  ResourceSelect,
  type ResourceSelectProps,
} from "../ui/resource-picker";
import { FederationNodeFields } from "./FederationNodeFields";
import { NodeResourceFields } from "./NodeResourceFields";
import { QueueEnvironmentFields } from "./QueueEnvironmentFields";
/**
 * Right-side panel for the selected workflow node.
 *
 * The nine node types have structured bodies. The
 * common editable fields — display `name` and the optional
 * CEL `when` guard — are always exposed. `SoftwareUsecaseComputing` (the leaf
 * execution node) additionally gets a structured form for its version ids and
 * resource requirements; `Script` for its source, runtime and inline body; `Milestone`
 * for its notify url and custom message. The five control-flow node types —
 * `Switch`, `Loop`, `Reduce`, `SubWorkflow`, `Generate` — expose their flat
 * scalar/enum/ref config (and Switch's case list) here; their deeply-nested
 * sub-graph bodies (`Loop.body`, `SubWorkflow` Inline `body`) and complex
 * discriminated rules/reducers (`Generate.rule`, `Reduce.reducer`) stay
 * YAML-authored and render read-only. Any other node type still authors its
 * whole body in the YAML pane and shows it here read-only as a formatted block.
 */

import { workflowDsl } from "@kuintessence/shared/browser";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  MousePointerClick,
  PanelRightClose,
  PanelRightOpen,
} from "lucide-react";
import { type ChangeEvent, type ReactNode, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import type { GraphEdge, GraphNode, GraphNodeData } from "../../lib/yaml-graph-sync";
import { Button } from "../ui/button";
import { Input, Textarea } from "../ui/input";

type UsecaseNode = Extract<workflowDsl.WorkflowNode, { type: "SoftwareUsecaseComputing" }>;

type ScriptNode = Extract<workflowDsl.WorkflowNode, { type: "Script" }>;
type MilestoneNode = Extract<workflowDsl.WorkflowNode, { type: "Milestone" }>;
type SwitchNode = Extract<workflowDsl.WorkflowNode, { type: "Switch" }>;
type SwitchCase = SwitchNode["cases"][number];
type LoopNode = Extract<workflowDsl.WorkflowNode, { type: "Loop" }>;
type LoopMode = LoopNode["mode"];
type OnExhausted = NonNullable<LoopNode["onExhausted"]>;
type ReduceNode = Extract<workflowDsl.WorkflowNode, { type: "Reduce" }>;
type ReduceOrdering = NonNullable<ReduceNode["ordering"]>;
type SubWorkflowNode = Extract<workflowDsl.WorkflowNode, { type: "SubWorkflow" }>;
type SubWorkflowRef = SubWorkflowNode["ref"];
type GenerateNode = Extract<workflowDsl.WorkflowNode, { type: "Generate" }>;
type GenOutputAs = GenerateNode["output"]["as"];

export type NodePatch = Partial<GraphNodeData>;

export interface PropertiesPanelProps {
  selected: GraphNode | null;
  edges?: GraphEdge[];
  onEditNested?: () => void;
  nodes?: GraphNode[];
  usecases?: UsecasePackage[];
  runtimes?: ResourceOption[];
  catalogState?: Pick<ResourceSelectProps<ResourceOption>, "loading" | "error" | "onRetry">;
  selectedEdge?: GraphEdge | null;
  onPatch: (nodeId: string, patch: NodePatch) => void;
  onEdgePatch?: (edgeId: string, patch: Partial<GraphEdge>) => void;
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
}

interface FieldRowProps {
  label: string;
  htmlFor?: string;
  testId?: string;
  hint?: string;
  children: ReactNode;
}

function FieldRow({ label, htmlFor, testId, hint, children }: FieldRowProps) {
  return (
    <div className="kq-form-field text-xs fluent:text-sm" data-testid={testId}>
      {htmlFor ? (
        <label htmlFor={htmlFor} className="text-muted-foreground">
          {label}
        </label>
      ) : (
        <span className="kq-field-label text-muted-foreground">{label}</span>
      )}
      {children}
      {hint ? (
        <span
          id={htmlFor ? `${htmlFor}-hint` : undefined}
          className="text-xs leading-5 text-muted-foreground"
        >
          {hint}
        </span>
      ) : null}
    </div>
  );
}

function JsonDetails({ value }: { value: unknown }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const json = JSON.stringify(value, null, 2);

  async function copyJson() {
    try {
      await navigator.clipboard.writeText(json);
      setCopied(true);
      toast.success(t("workflow.editor.properties.jsonCopied"));
      window.setTimeout(() => setCopied(false), 1_500);
    } catch {
      toast.error(t("workflow.editor.properties.jsonCopyFailed"));
    }
  }

  return (
    <div className=" border-border " data-testid="rf-prop-json">
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <span className="font-medium">{t("workflow.editor.properties.rawJson")}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          aria-label={t("workflow.editor.properties.copyJson")}
          title={t("workflow.editor.properties.copyJson")}
          onClick={copyJson}
        >
          {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          <span className="sr-only">
            {copied
              ? t("workflow.editor.properties.copied")
              : t("workflow.editor.properties.copyJson")}
          </span>
        </Button>
      </div>
      <pre className="max-h-48 overflow-auto px-3 py-2 font-mono text-[11px]">{json}</pre>
    </div>
  );
}

function ManifestSummary({ raw }: { raw: ScriptNode }) {
  const { t } = useTranslation();
  const inputs = Object.entries(raw.inputs);
  const outputs = Object.entries(raw.outputs);
  return (
    <div className="space-y-3 border-border p-3">
      <div>
        <p className="font-medium">{t("workflow.editor.properties.inputs")}</p>
        <div className="mt-1 space-y-1">
          {inputs.length === 0 ? (
            <p className="text-muted-foreground">{t("workflow.editor.properties.none")}</p>
          ) : (
            inputs.map(([descriptor, spec]) => (
              <div key={descriptor} className="flex items-center justify-between gap-3">
                <code>{descriptor}</code>
                <span className="text-muted-foreground">
                  {spec.type},{" "}
                  {spec.required
                    ? t("workflow.editor.properties.required")
                    : t("workflow.editor.properties.optional")}
                </span>
              </div>
            ))
          )}
        </div>
      </div>
      <div>
        <p className="font-medium">{t("workflow.editor.properties.outputs")}</p>
        <div className="mt-1 space-y-1">
          {outputs.length === 0 ? (
            <p className="text-muted-foreground">{t("workflow.editor.properties.none")}</p>
          ) : (
            outputs.map(([descriptor, spec]) => (
              <div key={descriptor} className="flex items-center justify-between gap-3">
                <code>{descriptor}</code>
                <span className="text-right text-muted-foreground">
                  {spec.type}, {t(`workflow.editor.properties.locality.${spec.locality.type}`)},{" "}
                  {t(`workflow.editor.properties.durability.${spec.durability}`)}
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

export function PropertiesPanel({
  selected,
  onEditNested,
  selectedEdge = null,
  edges,
  nodes,
  usecases,
  runtimes,
  catalogState,
  onPatch,
  onEdgePatch,
  collapsed = false,
  onToggleCollapsed,
}: PropertiesPanelProps) {
  const { t } = useTranslation();
  const title = selectedEdge
    ? t("workflow.editor.properties.edgeTitle", { defaultValue: "Edge properties" })
    : t("workflow.editor.properties.title", { defaultValue: "Properties" });

  if (collapsed) {
    return (
      <aside
        data-testid="rf-properties-collapsed"
        className="flex h-9 w-full shrink-0 items-center gap-2 border-border px-2 lg:h-full lg:w-9 lg:flex-col lg:py-2"
      >
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("workflow.editor.expandProperties")}
          data-testid="rf-properties-expand"
          onClick={onToggleCollapsed}
        >
          <PanelRightOpen />
        </Button>
        <span className="text-[11px] text-muted-foreground lg:mt-1 lg:[writing-mode:vertical-rl]">
          {title}
        </span>
      </aside>
    );
  }

  const headerRow = (
    <div className="flex w-full items-center justify-between">
      <h3 className="text-xs font-semibold text-muted-foreground">{title}</h3>
      {onToggleCollapsed ? (
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("workflow.editor.collapseProperties")}
          data-testid="rf-properties-collapse"
          onClick={onToggleCollapsed}
        >
          <PanelRightClose />
        </Button>
      ) : null}
    </div>
  );

  if (!selected && !selectedEdge) {
    return (
      <aside
        data-testid="rf-properties-empty"
        className="flex max-h-72 w-full shrink-0 flex-col items-start gap-2 overflow-y-auto border-border p-4 text-xs text-muted-foreground lg:h-full lg:max-h-none "
      >
        {headerRow}
        <p className="fluent:mx-auto fluent:max-w-44 fluent:text-center fluent:leading-6">
          <MousePointerClick
            aria-hidden="true"
            className="hidden fluent:block mx-auto my-4 size-7 text-brand"
          />
          {t("workflow.editor.properties.empty", {
            defaultValue: "Select a node or edge to inspect its properties.",
          })}
        </p>
      </aside>
    );
  }

  return (
    <aside
      key={selectedEdge?.id ?? selected?.id}
      data-testid="rf-properties"
      className="flex max-h-96 w-full shrink-0 flex-col gap-3 overflow-y-auto border-border p-4 lg:h-full lg:max-h-none "
    >
      {headerRow}
      {selectedEdge ? (
        <EdgePropertiesForm key={selectedEdge.id} selected={selectedEdge} onPatch={onEdgePatch} />
      ) : selected ? (
        <PropertiesForm
          key={selected.id}
          selected={selected}
          edges={edges}
          onEditNested={onEditNested}
          onPatch={onPatch}
          nodes={nodes}
          usecases={usecases}
          runtimes={runtimes}
          catalogState={catalogState}
        />
      ) : null}
    </aside>
  );
}

function EdgePropertiesForm({
  selected,
  onPatch,
}: {
  selected: GraphEdge;
  onPatch?: (edgeId: string, patch: Partial<GraphEdge>) => void;
}) {
  const prefix = useId();
  const { t } = useTranslation();
  const [when, setWhen] = useState(selected.when?.expr ?? "");

  function commitWhen() {
    const next = when.trim();
    if (next === (selected.when?.expr ?? "")) return;
    onPatch?.(selected.id, {
      when: next ? { expr: next, lang: "cel" } : undefined,
    });
  }

  return (
    <div className="flex flex-col gap-3 text-xs" data-testid="rf-edge-properties">
      <FieldRow label={t("workflow.editor.properties.edgeSource")}>
        <ReadOnlyValue value={selected.source} mono />
      </FieldRow>
      <FieldRow label={t("workflow.editor.properties.edgeTarget")}>
        <ReadOnlyValue value={selected.target} mono />
      </FieldRow>
      <FieldRow
        htmlFor={`${prefix}-when`}
        label={t("workflow.editor.properties.when", { defaultValue: "When guard (CEL)" })}
        hint={t("workflow.editor.properties.whenHint")}
      >
        <Input
          id={`${prefix}-when`}
          aria-describedby={`${prefix}-when-hint`}
          value={when}
          onChange={(event) => setWhen(event.target.value)}
          onBlur={commitWhen}
        />
      </FieldRow>
      <div className=" border-border p-3">
        <p className="font-medium">{t("workflow.editor.properties.slotMappings")}</p>
        {(selected.slotRelations?.length ?? 0) === 0 ? (
          <p className="mt-2 text-muted-foreground">
            {t("workflow.editor.properties.noSlotMappings")}
          </p>
        ) : (
          <div className="mt-2 space-y-2">
            {selected.slotRelations?.map((relation) => (
              <div
                key={`${relation.fromSlot}:${relation.toSlot}`}
                className="flex items-center gap-2 border-border px-2.5 py-2"
              >
                <code className="min-w-0 flex-1 truncate">{relation.fromSlot}</code>
                <span className="text-muted-foreground">→</span>
                <code className="min-w-0 flex-1 truncate">{relation.toSlot}</code>
              </div>
            ))}
          </div>
        )}
      </div>
      <JsonDetails value={selected} />
    </div>
  );
}

function ReadOnlyValue({ value, mono = false }: { value: string; mono?: boolean }) {
  return (
    <div
      className={`min-h-9 border-border px-3 py-2 text-muted-foreground ${mono ? "font-mono text-[11px]" : "text-xs"}`}
    >
      {value}
    </div>
  );
}

interface PropertiesFormProps {
  onEditNested?: () => void;
  edges?: GraphEdge[];
  nodes?: GraphNode[];
  usecases?: UsecasePackage[];
  runtimes?: ResourceOption[];
  catalogState?: Pick<ResourceSelectProps<ResourceOption>, "loading" | "error" | "onRetry">;
  selected: GraphNode;
  onPatch: (id: string, patch: NodePatch) => void;
}

function PropertiesForm({
  selected,
  edges = [],
  onEditNested,
  onPatch,
  nodes,
  usecases,
  runtimes,
  catalogState,
}: PropertiesFormProps) {
  const { t } = useTranslation();
  const prefix = useId();
  const { id, data } = selected;
  const raw = data.raw;
  const nestedBody =
    raw.type === "Loop"
      ? raw.body
      : raw.type === "SubWorkflow" && raw.ref.kind === "Inline"
        ? raw.ref.body
        : undefined;

  const [name, setName] = useState(data.name);
  const [whenPred, setWhenPred] = useState(data.when?.expr ?? "");

  useEffect(() => {
    setName(data.name);
    setWhenPred(data.when?.expr ?? "");
  }, [data.name, data.when]);

  function commitName() {
    if (name === data.name) return;
    onPatch(id, { name, raw: { ...raw, name } });
  }

  function commitWhen() {
    const next = whenPred.trim();
    const current = data.when?.expr ?? "";
    if (next === current) return;
    if (next === "") {
      const { when: _omit, ...rest } = raw;
      onPatch(id, { when: undefined, raw: rest as GraphNodeData["raw"] });
      return;
    }
    const expr = { expr: next, lang: "cel" as const };
    onPatch(id, {
      when: expr,
      raw: { ...raw, when: expr },
    });
  }

  return (
    <div className="@container flex flex-col gap-3 text-xs">
      <div className="grid min-w-0 gap-x-2 gap-y-3 @min-[16.5rem]:grid-cols-2">
        <FieldRow
          htmlFor={`${prefix}-id`}
          label={t("workflow.editor.properties.id", { defaultValue: "Node id" })}
        >
          <Input
            id={`${prefix}-id`}
            title={id}
            data-testid="rf-prop-id"
            value={id}
            readOnly
            className="bg-muted/50 font-mono text-xs"
          />
        </FieldRow>
        <FieldRow
          htmlFor={`${prefix}-type`}
          label={t("workflow.editor.properties.type", { defaultValue: "Node type" })}
        >
          <Input
            id={`${prefix}-type`}
            title={t(`workflow.editor.nodeTypes.${data.kind}`)}
            data-testid="rf-prop-type"
            value={t(`workflow.editor.nodeTypes.${data.kind}`, { defaultValue: data.kind })}
            readOnly
            tabIndex={-1}
            aria-readonly="true"
            className="cursor-default border-border bg-muted/50 text-[11px] text-muted-foreground shadow-none focus-visible:ring-0"
          />
        </FieldRow>
      </div>
      <FieldRow
        htmlFor={`${prefix}-name`}
        label={t("workflow.editor.properties.name", { defaultValue: "Display name" })}
      >
        <Input
          id={`${prefix}-name`}
          data-testid="rf-prop-name"
          value={name}
          onChange={(e: ChangeEvent<HTMLInputElement>) => setName(e.target.value)}
          onBlur={commitName}
        />
      </FieldRow>
      <FieldRow htmlFor={`${prefix}-when`} label={t("workflow.editor.properties.when")}>
        <Input
          id={`${prefix}-when`}
          data-testid="rf-prop-when"
          value={whenPred}
          onChange={(e) => setWhenPred(e.target.value)}
          onBlur={commitWhen}
        />
      </FieldRow>
      {onEditNested && nestedBody ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onEditNested}
          data-testid="rf-edit-nested"
        >
          {t(
            raw.type === "Loop"
              ? "workflow.editor.properties.editLoop"
              : "workflow.editor.properties.editNested",
            {
              count: nestedBody.nodeDrafts.length,
            },
          )}
        </Button>
      ) : null}
      {raw.type === "Federation" ? (
        <FederationNodeFields id={id} raw={raw} onPatch={onPatch} />
      ) : raw.type === "SoftwareUsecaseComputing" ? (
        <UsecaseFields
          id={id}
          raw={raw}
          onPatch={onPatch}
          usecases={usecases}
          catalogState={catalogState}
        />
      ) : raw.type === "Script" ? (
        <ScriptFields
          id={id}
          raw={raw}
          onPatch={onPatch}
          runtimes={runtimes}
          catalogState={catalogState}
        />
      ) : raw.type === "Milestone" ? (
        <MilestoneFields id={id} raw={raw} onPatch={onPatch} />
      ) : raw.type === "Switch" ? (
        <SwitchFields id={id} raw={raw} onPatch={onPatch} nodes={nodes} edges={edges} />
      ) : raw.type === "Loop" ? (
        <LoopFields id={id} raw={raw} onPatch={onPatch} />
      ) : raw.type === "Reduce" ? (
        <ReduceFields id={id} raw={raw} onPatch={onPatch} nodes={nodes} />
      ) : raw.type === "SubWorkflow" ? (
        <SubWorkflowFields id={id} raw={raw} onPatch={onPatch} />
      ) : raw.type === "Generate" ? (
        <GenerateFields id={id} raw={raw} onPatch={onPatch} />
      ) : (
        <FieldRow
          label={t("workflow.editor.properties.body", { defaultValue: "Node body" })}
          hint={t("workflow.editor.properties.bodyHint", {
            defaultValue: "Edit the node definition in a workflow YAML file, then import the file.",
          })}
        >
          <pre
            data-testid="rf-prop-body"
            className="max-h-48 overflow-auto px-3 py-1 font-mono text-[11px]"
          >
            {JSON.stringify(raw, null, 2)}
          </pre>
        </FieldRow>
      )}
      {raw.type === "Script" || raw.type === "SoftwareUsecaseComputing" ? (
        <>
          {raw.type === "SoftwareUsecaseComputing" ? (
            <NodeResourceFields
              node={raw}
              onChange={(requirements) => onPatch(id, { raw: { ...raw, requirements } })}
            />
          ) : null}
          <NodeConnections node={raw} nodes={nodes} edges={edges} />
          <details data-testid="rf-prop-body">
            <summary className="cursor-pointer py-1 font-medium text-muted-foreground">
              {t("workflow.editor.properties.fullDefinition")}
            </summary>
            <JsonDetails value={raw} />
          </details>
        </>
      ) : null}
    </div>
  );
}

function AssetReference({ reference }: { reference: NonNullable<UsecaseNode["usecaseRef"]> }) {
  return (
    <div className="break-words">
      <div className="font-medium fluent:text-sm">
        {reference.name} {reference.version}
      </div>
      <div className="text-xs text-muted-foreground">
        {reference.source} {reference.providerOrgId}
      </div>
    </div>
  );
}

function NodeConnections({
  node,
  nodes,
  edges,
}: {
  node: UsecaseNode | ScriptNode;
  nodes?: GraphNode[];
  edges: GraphEdge[];
}) {
  const { t } = useTranslation();
  const inputs = node.inputSlots ?? [];
  const outputs = node.outputSlots ?? [];
  if (!inputs.length && !outputs.length) return null;

  function sourceLabel(nodeId: string, output: string) {
    const name = nodes?.find((item) => item.id === nodeId)?.data.name ?? nodeId;
    return `${name} · ${output}`;
  }

  function inputSource(slot: workflowDsl.NodeInputSlot) {
    if (slot.from) {
      if ("node" in slot.from) return sourceLabel(slot.from.node, slot.from.output);
      if ("param" in slot.from)
        return t("workflow.editor.properties.boundParameter", { name: slot.from.param });
      return slot.from.expr;
    }
    if (slot.sources)
      return slot.sources.map((source) => sourceLabel(source.node, source.output)).join(", ");
    if (slot.contents != null) return t("workflow.editor.properties.boundValue");
    const connections = edges
      .filter((edge) => edge.target === node.id)
      .flatMap((edge) =>
        (edge.slotRelations ?? [])
          .filter((mapping) => mapping.toSlot === slot.descriptor)
          .map((mapping) => sourceLabel(edge.source, mapping.fromSlot)),
      );
    return connections.join(", ") || t("workflow.editor.properties.submissionInput");
  }

  return (
    <div className="min-w-0 space-y-3" data-testid="rf-prop-input-slots">
      {(
        [
          ["inputs", inputs],
          ["outputs", outputs],
        ] as const
      ).map(([direction, slots]) =>
        slots.length ? (
          <div key={direction}>
            <p className="font-semibold fluent:text-sm">
              {t(`workflow.editor.properties.${direction}`)}
            </p>
            <ul className="divide-y divide-border">
              {slots.map((slot) => (
                <li key={slot.descriptor} className="space-y-0.5 break-words py-1.5">
                  <div className="font-medium fluent:text-sm">{slot.descriptor}</div>
                  <div className="text-muted-foreground">
                    {t(
                      `workflow.editor.properties.slotKind.${slot.type === "File" && slot.isBatch ? "FileBatch" : slot.type}`,
                    )}
                    {direction === "inputs"
                      ? ` · ${t(slot.optional ? "workflow.editor.properties.optional" : "workflow.editor.properties.required")}`
                      : null}
                  </div>
                  {direction === "inputs" ? (
                    <div className="text-brand">{inputSource(slot)}</div>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null,
      )}
    </div>
  );
}

interface UsecaseFieldsProps {
  catalogState?: Pick<ResourceSelectProps<ResourceOption>, "loading" | "error" | "onRetry">;
  usecases?: UsecasePackage[];
  id: string;
  raw: UsecaseNode;
  onPatch: (id: string, patch: NodePatch) => void;
}

/** Reduce a draft's `requirements` to displayable string values (empty when unset). */
/** Structured form for the `SoftwareUsecaseComputing` leaf execution node. */
function UsecaseFields({ id, raw, onPatch, usecases, catalogState }: UsecaseFieldsProps) {
  const { t } = useTranslation();
  const namedReference = raw.usecaseRef !== undefined || raw.softwareRef !== undefined;
  const [usecaseVersionId, setUsecaseVersionId] = useState(raw.usecaseVersionId ?? "");
  const [softwareVersionId, setSoftwareVersionId] = useState(raw.softwareVersionId ?? "");

  useEffect(() => {
    setUsecaseVersionId(raw.usecaseVersionId ?? "");
    setSoftwareVersionId(raw.softwareVersionId ?? "");
  }, [raw.usecaseVersionId, raw.softwareVersionId]);

  function commitUsecaseVersionId() {
    const next = usecaseVersionId.trim();
    if (namedReference || next === raw.usecaseVersionId) return;
    onPatch(id, { raw: { ...raw, usecaseVersionId: next } });
  }

  function commitSoftwareVersionId() {
    const next = softwareVersionId.trim();
    if (namedReference || next === raw.softwareVersionId) return;
    onPatch(id, { raw: { ...raw, softwareVersionId: next } });
  }

  return (
    <>
      <FieldRow
        label={t("workflow.editor.properties.usecaseVersionId", {
          defaultValue: "Usecase version id",
        })}
        testId="rf-prop-usecase-version"
      >
        {raw.usecaseRef ? (
          <AssetReference reference={raw.usecaseRef} />
        ) : usecases ? (
          <ResourceSelect
            label={t("workflow.editor.properties.usecaseVersionId")}
            data-testid="rf-prop-usecase-version-select"
            {...catalogState}
            value={raw.usecaseVersionId ?? ""}
            disabled={namedReference}
            options={usecases.map((pkg) => ({
              value: pkg.id,
              label: `${pkg.name} ${pkg.version}`,
              description: pkg.description ?? undefined,
              disabled: !pkg.publishedSoftwareRevisionId,
            }))}
            recent
            resourceType="workflow-usecase-version"
            expandable
            onValueChange={(value) => {
              const pkg = usecases.find((candidate) => candidate.id === value);
              if (!pkg?.publishedSoftwareRevisionId) return;
              setUsecaseVersionId(pkg.id);
              setSoftwareVersionId(pkg.publishedSoftwareRevisionId);
              onPatch(id, {
                raw: {
                  ...raw,
                  nativeProfileJobId: undefined,
                  usecaseVersionId: pkg.id,
                  softwareVersionId: pkg.publishedSoftwareRevisionId,
                },
              });
            }}
          />
        ) : (
          <Input
            aria-label={t("workflow.editor.properties.usecaseVersionId")}
            data-testid="rf-prop-usecase-version-id"
            value={usecaseVersionId}
            disabled={namedReference}
            className="font-mono text-[11px]"
            onChange={(event) => setUsecaseVersionId(event.target.value)}
            onBlur={commitUsecaseVersionId}
          />
        )}
      </FieldRow>
      <FieldRow
        label={t("workflow.editor.properties.softwareVersionId", {
          defaultValue: "Software version id",
        })}
        testId="rf-prop-software-version"
      >
        {raw.softwareRef ? (
          <AssetReference reference={raw.softwareRef} />
        ) : (
          <Input
            aria-label={t("workflow.editor.properties.softwareVersionId")}
            data-testid="rf-prop-software-version-id"
            value={softwareVersionId}
            readOnly={usecases !== undefined}
            title={softwareVersionId}
            className="font-mono text-[11px]"
            onChange={(e: ChangeEvent<HTMLInputElement>) => setSoftwareVersionId(e.target.value)}
            onBlur={commitSoftwareVersionId}
          />
        )}
      </FieldRow>
      {usecases &&
        (raw.nativeProfileJobId ||
          usecases.some(
            (p) => p.id === raw.usecaseVersionId && p.spec?.software?.kind === "Bare",
          )) && (
          <QueueEnvironmentFields
            raw={raw}
            onChange={(patch) => onPatch(id, { raw: { ...raw, ...patch } })}
          />
        )}
    </>
  );
}

interface ScriptFieldsProps {
  runtimes?: ResourceOption[];
  catalogState?: Pick<ResourceSelectProps<ResourceOption>, "loading" | "error" | "onRetry">;
  id: string;
  raw: ScriptNode;
  onPatch: (id: string, patch: NodePatch) => void;
}

/** Structured form for the `Script` inline-script authoring node. */
function ScriptFields({ id, raw, onPatch, runtimes, catalogState }: ScriptFieldsProps) {
  const prefix = useId();
  const { t } = useTranslation();
  const source = raw.source;
  const inline = source?.type === "Inline" ? source : undefined;
  const [content, setContent] = useState(inline?.content ?? "");
  const [runtimeProfileId, setRuntimeProfileId] = useState(raw.runtimeProfileId ?? "");

  useEffect(() => {
    setContent(inline?.content ?? "");
    setRuntimeProfileId(raw.runtimeProfileId ?? "");
  }, [inline?.content, raw.runtimeProfileId]);

  function commitContent() {
    if (!inline || content === inline.content) return;
    onPatch(id, { raw: { ...raw, source: { ...inline, content } } });
  }

  function commitRuntimeProfileId() {
    const next = runtimeProfileId.trim();
    if (raw.runtimeContractRef || next === raw.runtimeProfileId) return;
    onPatch(id, { raw: { ...raw, runtimeProfileId: next } });
  }

  return (
    <>
      <FieldRow
        label={t("workflow.editor.properties.scriptSource", { defaultValue: "Script source" })}
        testId="rf-prop-script-kind-row"
      >
        <div data-testid="rf-prop-script-source" className="text-sm [overflow-wrap:anywhere]">
          {source?.type === "AssetRevision" ? (
            <details data-testid="rf-prop-pinned-source">
              <summary className="cursor-pointer">
                {t("workflow.editor.nodeDetails.assetScript", { revision: source.revision })}
              </summary>
              <dl className="mt-2 grid gap-2 text-xs">
                <div>
                  <dt className="text-muted-foreground">
                    {t("workflow.editor.properties.scriptAssetId")}
                  </dt>
                  <dd className="select-all font-mono">{source.assetId}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">SHA-256</dt>
                  <dd className="select-all font-mono">{source.sha256}</dd>
                </div>
              </dl>
            </details>
          ) : raw.scriptRef ? (
            <p className="font-mono text-xs">
              {raw.scriptRef.source} / {raw.scriptRef.name}@{raw.scriptRef.version}
              {raw.scriptRef.providerOrgId ? `, ${raw.scriptRef.providerOrgId}` : ""}
            </p>
          ) : inline ? (
            t("workflow.editor.properties.sourceInline")
          ) : (
            "—"
          )}
        </div>
      </FieldRow>
      <FieldRow
        htmlFor={raw.runtimeContractRef ? undefined : `${prefix}-script-runtime`}
        label={t("workflow.editor.properties.scriptRuntime", { defaultValue: "Runtime profile" })}
        hint={
          raw.runtimeContractRef
            ? undefined
            : t("workflow.editor.properties.scriptOriginHint", {
                defaultValue: "Platform-managed, digest-pinned runtime profile",
              })
        }
      >
        {raw.runtimeContractRef ? (
          <p
            data-testid="rf-prop-script-contract"
            className="select-all font-mono text-xs [overflow-wrap:anywhere]"
          >
            {raw.runtimeContractRef.name}@{raw.runtimeContractRef.version}
          </p>
        ) : runtimes ? (
          <ResourceSelect
            id={`${prefix}-script-runtime`}
            aria-describedby={`${prefix}-script-runtime-hint`}
            label={t("workflow.editor.properties.scriptRuntime")}
            data-testid="rf-prop-script-runtime-select"
            {...catalogState}
            options={runtimes}
            value={runtimeProfileId}
            recent
            resourceType="workflow-runtime"
            expandable
            onValueChange={(value) => {
              setRuntimeProfileId(value);
              onPatch(id, { raw: { ...raw, runtimeProfileId: value } });
            }}
          />
        ) : (
          <Input
            id={`${prefix}-script-runtime`}
            aria-describedby={`${prefix}-script-runtime-hint`}
            data-testid="rf-prop-script-runtime"
            value={runtimeProfileId}
            className="font-mono text-[11px]"
            onChange={(event) => setRuntimeProfileId(event.target.value)}
            onBlur={commitRuntimeProfileId}
          />
        )}
      </FieldRow>
      <FieldRow
        htmlFor={`${prefix}-script-identity`}
        label={t("workflow.editor.properties.scriptIdentity", {
          defaultValue: "Execution identity",
        })}
        hint={
          inline &&
          t("workflow.editor.properties.scriptIdentityHint", {
            defaultValue: "Inline scripts always use a mapped cluster account",
          })
        }
      >
        <Input
          id={`${prefix}-script-identity`}
          aria-describedby={inline ? `${prefix}-script-identity-hint` : undefined}
          data-testid="rf-prop-script-identity"
          aria-label={t("workflow.editor.properties.scriptIdentity")}
          value={t(`workflow.editor.properties.identities.${raw.executionIdentity.type}`)}
          readOnly
          className="text-sm"
        />
      </FieldRow>
      <NodeResourceFields
        node={raw}
        onChange={(requirements) => onPatch(id, { raw: { ...raw, requirements } })}
      />
      {inline ? (
        <>
          <FieldRow
            htmlFor={`${prefix}-script-language`}
            label={t("workflow.editor.properties.scriptLanguage", { defaultValue: "Language" })}
          >
            <Input
              id={`${prefix}-script-language`}
              data-testid="rf-prop-script-language"
              value={inline.language}
              readOnly
              className="font-mono text-[11px]"
            />
          </FieldRow>
          <FieldRow
            htmlFor={`${prefix}-script-content`}
            label={t("workflow.editor.properties.scriptContent", { defaultValue: "Script body" })}
          >
            <Textarea
              id={`${prefix}-script-content`}
              data-testid="rf-prop-script-content"
              className="min-h-40 resize-y font-mono text-[11px]"
              value={content}
              onChange={(e: ChangeEvent<HTMLTextAreaElement>) => setContent(e.target.value)}
              onBlur={commitContent}
            />
          </FieldRow>
        </>
      ) : null}
      <FieldRow
        label={t("workflow.editor.properties.manifest")}
        hint={t("workflow.editor.properties.scriptBodyExtraHint", {
          defaultValue: "Declared input paths, output paths and persistence requirements",
        })}
      >
        <ManifestSummary raw={raw} />
      </FieldRow>
    </>
  );
}

interface MilestoneFieldsProps {
  id: string;
  raw: MilestoneNode;
  onPatch: (id: string, patch: NodePatch) => void;
}

/** Structured form for the `Milestone` notification node — two flat string fields. */
function MilestoneFields({ id, raw, onPatch }: MilestoneFieldsProps) {
  const { t } = useTranslation();
  const prefix = useId();
  const [url, setUrl] = useState(raw.url);
  const [customMessage, setCustomMessage] = useState(raw.customMessage);

  useEffect(() => {
    setUrl(raw.url);
    setCustomMessage(raw.customMessage);
  }, [raw.url, raw.customMessage]);

  function commitUrl() {
    const next = url.trim();
    if (next === raw.url) return;
    onPatch(id, { raw: { ...raw, url: next } });
  }

  function commitMessage() {
    if (customMessage === raw.customMessage) return;
    onPatch(id, { raw: { ...raw, customMessage } });
  }

  return (
    <>
      <FieldRow
        htmlFor={`${prefix}-url`}
        label={t("workflow.editor.properties.milestoneUrl", { defaultValue: "Notify URL" })}
        hint={t("workflow.editor.properties.milestoneUrlHint", {
          defaultValue: "Endpoint notified when the milestone is reached",
        })}
      >
        <Input
          id={`${prefix}-url`}
          aria-describedby={`${prefix}-url-hint`}
          type="url"
          data-testid="rf-prop-milestone-url"
          value={url}
          className="font-mono text-[11px]"
          onChange={(e: ChangeEvent<HTMLInputElement>) => setUrl(e.target.value)}
          onBlur={commitUrl}
        />
      </FieldRow>
      {url.trim() ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            setUrl("");
            onPatch(id, { raw: { ...raw, url: "" } });
          }}
        >
          {t("workflow.editor.properties.resetWebhook")}
        </Button>
      ) : null}
      <FieldRow
        htmlFor={`${prefix}-message`}
        label={t("workflow.editor.properties.milestoneMessage", {
          defaultValue: "Custom message",
        })}
      >
        <Textarea
          id={`${prefix}-message`}
          data-testid="rf-prop-milestone-message"
          className="min-h-24 resize-y text-[11px]"
          value={customMessage}
          onChange={(e: ChangeEvent<HTMLTextAreaElement>) => setCustomMessage(e.target.value)}
          onBlur={commitMessage}
        />
      </FieldRow>
    </>
  );
}

const PRE_CLASS = "max-h-48 overflow-auto px-3 py-1 font-mono text-[11px]";

/** Read-only block for nested sub-graph bodies / complex rules authored in YAML. */
function ReadOnlyBody({ value }: { value: Record<string, unknown> }) {
  const { t } = useTranslation();
  if (Object.values(value).every((item) => item === undefined)) return null;
  return (
    <FieldRow label={t("workflow.editor.properties.bodyExtra", { defaultValue: "Other fields" })}>
      <pre data-testid="rf-prop-body" className={PRE_CLASS}>
        {JSON.stringify(value, null, 2)}
      </pre>
    </FieldRow>
  );
}

interface SwitchFieldsProps {
  edges: GraphEdge[];
  nodes?: GraphNode[];
  id: string;
  raw: SwitchNode;
  onPatch: (id: string, patch: NodePatch) => void;
}

// A branch cannot point upstream or take ownership of another switch's target.
function switchTargetOptions(id: string, nodes: GraphNode[], edges: GraphEdge[]) {
  const parents = new Map(
    nodes.map((node) => [node.id, workflowDsl.inputSourceIds(node.data.raw)]),
  );
  const owned = new Set<string>();
  for (const edge of edges) parents.get(edge.target)?.push(edge.source);
  for (const node of nodes) {
    if (node.id === id) continue;
    for (const target of workflowDsl.switchTargets(node.data.raw)) {
      parents.get(target)?.push(node.id);
      owned.add(target);
    }
  }
  const ancestors = new Set([id]);
  for (const target of ancestors) {
    for (const parent of parents.get(target) ?? []) ancestors.add(parent);
  }
  return nodes
    .filter((node) => !ancestors.has(node.id) && !owned.has(node.id))
    .map((node) => ({ value: node.id, label: node.data.name, description: node.id }));
}

/** Structured form for the `Switch` node — an editable case list plus a default slug. */
function SwitchFields({ id, raw, onPatch, nodes, edges }: SwitchFieldsProps) {
  const { t } = useTranslation();
  const prefix = useId();
  const [cases, setCases] = useState<SwitchCase[]>(raw.cases);
  const invalidConditions = cases.map((branch) => !workflowDsl.hasValidCelSyntax(branch.when.expr));
  const [defaultTo, setDefaultTo] = useState(raw.default ?? "");

  useEffect(() => {
    setCases(raw.cases);
    setDefaultTo(raw.default ?? "");
  }, [raw.cases, raw.default]);

  const targetOptions = nodes ? switchTargetOptions(id, nodes, edges) : [];

  function moveCase(index: number, offset: number) {
    const next = [...cases];
    const [moved] = next.splice(index, 1);
    if (moved) {
      next.splice(index + offset, 0, moved);
      commitCases(next);
    }
  }

  function commitCases(next: SwitchCase[]) {
    setCases(next);
    onPatch(id, { raw: { ...raw, cases: next } });
  }

  function addCase() {
    commitCases([...cases, { when: { expr: "", lang: "cel" }, to: "" }]);
  }

  function removeCase(index: number) {
    if (cases.length <= 1) return;
    commitCases(cases.filter((_, i) => i !== index));
  }

  function setCaseWhen(index: number, expr: string) {
    setCases((prev) => prev.map((c, i) => (i === index ? { ...c, when: { ...c.when, expr } } : c)));
  }

  function setCaseTo(index: number, to: string) {
    setCases((prev) => prev.map((c, i) => (i === index ? { ...c, to } : c)));
  }

  function commitCaseField(index: number) {
    const next = cases[index];
    const current = raw.cases[index];
    if (next === undefined) return;
    if (current !== undefined && next.when.expr === current.when.expr && next.to === current.to) {
      return;
    }
    onPatch(id, { raw: { ...raw, cases } });
  }

  function commitDefault() {
    const next = defaultTo.trim();
    const current = raw.default ?? "";
    if (next === current) return;
    if (next === "") {
      const { default: _omit, ...rest } = raw;
      onPatch(id, { raw: rest as SwitchNode });
      return;
    }
    onPatch(id, { raw: { ...raw, default: next } });
  }

  return (
    <>
      <FieldRow
        label={t("workflow.editor.properties.switchCases", { defaultValue: "Cases" })}
        hint={t("workflow.editor.properties.switchCasesHint", {
          defaultValue: "Each case routes to a node when its CEL guard holds",
        })}
      >
        <div className="flex flex-col gap-2">
          {cases.map((c, index) => (
            <div
              // biome-ignore lint/suspicious/noArrayIndexKey: cases are positional, no stable id
              key={index}
              className="grid min-w-0 gap-1.5 not-first:border-t not-first:border-border not-first:pt-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-1">
                <label
                  htmlFor={`${prefix}-rf-case-${index}`}
                  className="text-xs font-semibold fluent:text-sm"
                >
                  {t("workflow.editor.properties.branchIndex", { index: index + 1 })}
                </label>
                {cases.length > 1 ? (
                  <div className="flex">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7"
                      disabled={index === 0}
                      onClick={() => moveCase(index, -1)}
                      aria-label={t("workflow.editor.properties.moveCaseUp", { index: index + 1 })}
                    >
                      <ArrowUp size={14} />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7"
                      disabled={index === cases.length - 1}
                      onClick={() => moveCase(index, 1)}
                      aria-label={t("workflow.editor.properties.moveCaseDown", {
                        index: index + 1,
                      })}
                    >
                      <ArrowDown size={14} />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 px-1.5"
                      data-testid={`rf-prop-switch-remove-case-${index}`}
                      onClick={() => removeCase(index)}
                    >
                      {t("workflow.editor.properties.remove", { defaultValue: "Remove" })}
                    </Button>
                  </div>
                ) : null}
              </div>
              <Input
                id={`${prefix}-rf-case-${index}`}
                required
                aria-invalid={invalidConditions[index]}
                aria-describedby={
                  invalidConditions[index] ? `${prefix}-case-error-${index}` : undefined
                }
                data-branch-field={`when-${index}`}
                data-testid={`rf-prop-switch-case-when-${index}`}
                value={c.when.expr}
                placeholder={t("workflow.editor.properties.expression")}
                className="font-mono text-[11px]"
                onChange={(e: ChangeEvent<HTMLInputElement>) => setCaseWhen(index, e.target.value)}
                onBlur={() => commitCaseField(index)}
              />
              {invalidConditions[index] && (
                <p className="text-xs text-status-failed" id={`${prefix}-case-error-${index}`}>
                  {t(
                    c.when.expr.trim()
                      ? "workflows.creation.invalidExpression"
                      : "workflow.editor.properties.enterCondition",
                  )}
                </p>
              )}
              <div className="grid min-w-0 gap-1">
                {nodes ? (
                  <ResourceSelect
                    label={t("workflow.editor.properties.routeTo", { index: index + 1 })}
                    placeholder={t("workflow.editor.properties.chooseTarget")}
                    wrapLabel
                    id={`${prefix}-target-${index}`}
                    aria-invalid={!targetOptions.some((option) => option.value === c.to)}
                    aria-describedby={
                      targetOptions.length === 0 ? `${prefix}-target-error-${index}` : undefined
                    }
                    data-testid={`rf-prop-switch-case-to-select-${index}`}
                    options={targetOptions}
                    value={c.to}
                    onValueChange={(value) => {
                      const next = cases.map((item, i) =>
                        i === index ? { ...item, to: value } : item,
                      );
                      commitCases(next);
                    }}
                  />
                ) : (
                  <Input
                    data-testid={`rf-prop-switch-case-to-${index}`}
                    aria-label={t("workflow.editor.properties.routeTo", { index: index + 1 })}
                    value={c.to}
                    placeholder="to (node id)"
                    className="font-mono text-[11px]"
                    onChange={(event) => setCaseTo(index, event.target.value)}
                    onBlur={() => commitCaseField(index)}
                  />
                )}
                {nodes && targetOptions.length === 0 && (
                  <p id={`${prefix}-target-error-${index}`} className="text-xs text-status-failed">
                    {t("workflow.editor.properties.addTargetFirst")}
                  </p>
                )}
              </div>
            </div>
          ))}
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="rf-prop-switch-add-case"
            onClick={addCase}
          >
            {t("workflow.editor.properties.switchAddCase", { defaultValue: "Add case" })}
          </Button>
        </div>
      </FieldRow>
      <FieldRow
        htmlFor={`${prefix}-switch-default`}
        label={t("workflow.editor.properties.switchDefault", { defaultValue: "Default target" })}
        hint={t("workflow.editor.properties.switchDefaultHint", {
          defaultValue: "Node id taken when no case matches: leave blank to omit",
        })}
      >
        {nodes ? (
          <ResourceSelect
            id={`${prefix}-switch-default`}
            aria-describedby={`${prefix}-switch-default-hint`}
            label={t("workflow.editor.properties.switchDefault")}
            wrapLabel
            clearable
            options={targetOptions}
            value={defaultTo}
            onValueChange={(value) => {
              setDefaultTo(value);
              const { default: _previous, ...rest } = raw;
              onPatch(id, { raw: value ? { ...raw, default: value } : rest });
            }}
          />
        ) : (
          <Input
            id={`${prefix}-switch-default`}
            aria-describedby={`${prefix}-switch-default-hint`}
            data-testid="rf-prop-switch-default"
            value={defaultTo}
            className="font-mono text-[11px]"
            onChange={(event) => setDefaultTo(event.target.value)}
            onBlur={commitDefault}
          />
        )}
      </FieldRow>
    </>
  );
}

interface LoopFieldsProps {
  id: string;
  raw: LoopNode;
  onPatch: (id: string, patch: NodePatch) => void;
}

function intOrExprToString(value: LoopNode["maxIterations"]): string {
  return typeof value === "number" ? String(value) : value.expr;
}

/** Loop bounds and termination conditions. */
function LoopFields({ id, raw, onPatch }: LoopFieldsProps) {
  const prefix = useId();
  const { t } = useTranslation();
  const [maxIterations, setMaxIterations] = useState(intOrExprToString(raw.maxIterations));
  const [over, setOver] = useState(raw.over?.expr ?? "");
  const [until, setUntil] = useState(raw.until?.expr ?? "");
  const [maxParallel, setMaxParallel] = useState(
    raw.maxParallel === undefined ? "" : String(raw.maxParallel),
  );

  useEffect(() => {
    setMaxIterations(intOrExprToString(raw.maxIterations));
    setOver(raw.over?.expr ?? "");
    setUntil(raw.until?.expr ?? "");
    setMaxParallel(raw.maxParallel === undefined ? "" : String(raw.maxParallel));
  }, [raw.maxIterations, raw.over, raw.until, raw.maxParallel]);

  function changeMode(mode: LoopMode) {
    if (mode === raw.mode) return;
    const {
      over: _over,
      until: _until,
      maxParallel: _parallel,
      onExhausted: _exhausted,
      ...rest
    } = raw;
    const guard = (mode === "ForEach" ? over : until).trim();
    const next: LoopNode =
      mode === "ForEach"
        ? { ...rest, mode, ...(guard ? { over: { expr: guard, lang: "cel" } } : {}) }
        : { ...rest, mode, ...(guard ? { until: { expr: guard, lang: "cel" } } : {}) };
    onPatch(id, { raw: next });
  }

  function commitMaxIterations() {
    const text = maxIterations.trim();
    const asNumber = Number(text);
    const next: LoopNode["maxIterations"] =
      text && Number.isFinite(asNumber) ? asNumber : { expr: text, lang: "cel" };
    if (intOrExprToString(raw.maxIterations) === text) return;
    onPatch(id, { raw: { ...raw, maxIterations: next } });
  }

  function commitOver() {
    if (raw.mode !== "ForEach") return;
    const next = over.trim();
    if (next === (raw.over?.expr ?? "")) return;
    onPatch(id, { raw: { ...raw, over: { expr: next, lang: "cel" } } });
  }

  function commitUntil() {
    if (raw.mode !== "While") return;
    const next = until.trim();
    if (next === (raw.until?.expr ?? "")) return;
    onPatch(id, { raw: { ...raw, until: { expr: next, lang: "cel" } } });
  }

  function changeOnExhausted(value: string) {
    if (value === "") {
      const { onExhausted: _omit, ...rest } = raw;
      onPatch(id, { raw: rest as LoopNode });
      return;
    }
    onPatch(id, { raw: { ...raw, onExhausted: value as OnExhausted } });
  }

  function commitMaxParallel() {
    const text = maxParallel.trim();
    if (text === "") {
      if (raw.maxParallel === undefined) return;
      const { maxParallel: _omit, ...rest } = raw;
      onPatch(id, { raw: rest as LoopNode });
      return;
    }
    const parsed = Number(text);
    if (parsed === raw.maxParallel) return;
    onPatch(id, { raw: { ...raw, maxParallel: parsed } });
  }

  return (
    <>
      <FieldRow
        htmlFor={`${prefix}-loop-mode`}
        label={t("workflow.editor.properties.loopMode", { defaultValue: "Mode" })}
      >
        <NativeSelect
          id={`${prefix}-loop-mode`}
          data-testid="rf-prop-loop-mode"
          className="text-xs"
          value={raw.mode}
          onChange={(e: ChangeEvent<HTMLSelectElement>) => changeMode(e.target.value as LoopMode)}
        >
          <option value="While">{t("workflow.editor.properties.while")}</option>
          <option value="ForEach">{t("workflow.editor.properties.forEach")}</option>
        </NativeSelect>
      </FieldRow>
      <FieldRow
        htmlFor={`${prefix}-loop-max-iterations`}
        label={t("workflow.editor.properties.loopMaxIterations", {
          defaultValue: "Max iterations",
        })}
        hint={t("workflow.editor.properties.loopMaxIterationsHint", {
          defaultValue: "A positive integer or a CEL expression",
        })}
      >
        <Input
          id={`${prefix}-loop-max-iterations`}
          aria-describedby={`${prefix}-loop-max-iterations-hint`}
          data-testid="rf-prop-loop-max-iterations"
          value={maxIterations}
          className="font-mono text-[11px]"
          onChange={(e: ChangeEvent<HTMLInputElement>) => setMaxIterations(e.target.value)}
          onBlur={commitMaxIterations}
        />
      </FieldRow>
      {raw.mode === "ForEach" ? (
        <FieldRow
          htmlFor={`${prefix}-loop-over`}
          label={t("workflow.editor.properties.loopOver", { defaultValue: "Over (CEL)" })}
        >
          <Input
            id={`${prefix}-loop-over`}
            data-testid="rf-prop-loop-over"
            value={over}
            className="font-mono text-[11px]"
            onChange={(e: ChangeEvent<HTMLInputElement>) => setOver(e.target.value)}
            onBlur={commitOver}
          />
        </FieldRow>
      ) : (
        <FieldRow
          htmlFor={`${prefix}-loop-until`}
          label={t("workflow.editor.properties.loopUntil", { defaultValue: "Until (CEL)" })}
        >
          <Input
            id={`${prefix}-loop-until`}
            data-testid="rf-prop-loop-until"
            value={until}
            className="font-mono text-[11px]"
            onChange={(e: ChangeEvent<HTMLInputElement>) => setUntil(e.target.value)}
            onBlur={commitUntil}
          />
        </FieldRow>
      )}
      {raw.mode === "While" ? (
        <FieldRow
          htmlFor={`${prefix}-loop-on-exhausted`}
          label={t("workflow.editor.properties.loopOnExhausted", { defaultValue: "On exhausted" })}
        >
          <NativeSelect
            id={`${prefix}-loop-on-exhausted`}
            data-testid="rf-prop-loop-on-exhausted"
            className="text-xs"
            value={raw.onExhausted ?? ""}
            onChange={(e: ChangeEvent<HTMLSelectElement>) => changeOnExhausted(e.target.value)}
          >
            <option value="">{t("workflow.editor.properties.defaultOption")}</option>
            <option value="Fail">{t("workflow.editor.properties.fail")}</option>
            <option value="SucceedWithLast">{t("workflow.editor.properties.lastResult")}</option>
          </NativeSelect>
        </FieldRow>
      ) : (
        <FieldRow
          htmlFor={`${prefix}-loop-max-parallel`}
          label={t("workflow.editor.properties.loopMaxParallel", { defaultValue: "Max parallel" })}
        >
          <Input
            id={`${prefix}-loop-max-parallel`}
            data-testid="rf-prop-loop-max-parallel"
            type="number"
            value={maxParallel}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setMaxParallel(e.target.value)}
            min={1}
            onBlur={commitMaxParallel}
          />
        </FieldRow>
      )}
      <details>
        <summary className="cursor-pointer py-1 text-muted-foreground">
          {t("workflow.editor.properties.fullDefinition")}
        </summary>
        <ReadOnlyBody value={{ body: raw.body, outputs: raw.outputs, carry: raw.carry }} />
      </details>
    </>
  );
}

interface ReduceFieldsProps {
  nodes?: GraphNode[];
  id: string;
  raw: ReduceNode;
  onPatch: (id: string, patch: NodePatch) => void;
}

/** Structured form for the `Reduce` node — source ref + ordering + output descriptor. */
function ReduceFields({ id, raw, onPatch, nodes }: ReduceFieldsProps) {
  const prefix = useId();
  const { t } = useTranslation();
  const [fromLoop, setFromLoop] = useState(raw.from.loop);
  const [fromOutput, setFromOutput] = useState(raw.from.output);
  const [descriptor, setDescriptor] = useState(raw.output.descriptor);

  useEffect(() => {
    setFromLoop(raw.from.loop);
    setFromOutput(raw.from.output);
    setDescriptor(raw.output.descriptor);
  }, [raw.from.loop, raw.from.output, raw.output.descriptor]);

  function commitFromLoop() {
    const next = fromLoop.trim();
    if (next === raw.from.loop) return;
    onPatch(id, { raw: { ...raw, from: { ...raw.from, loop: next } } });
  }

  function commitFromOutput() {
    const next = fromOutput.trim();
    if (next === raw.from.output) return;
    onPatch(id, { raw: { ...raw, from: { ...raw.from, output: next } } });
  }

  function changeOrdering(value: string) {
    if (value === "") {
      const { ordering: _omit, ...rest } = raw;
      onPatch(id, { raw: rest as ReduceNode });
      return;
    }
    onPatch(id, { raw: { ...raw, ordering: value as ReduceOrdering } });
  }

  function changeOutputKind(value: string) {
    onPatch(id, {
      raw: { ...raw, output: { ...raw.output, kind: value as ReduceNode["output"]["kind"] } },
    });
  }

  function commitDescriptor() {
    const next = descriptor.trim();
    if (next === raw.output.descriptor) return;
    onPatch(id, { raw: { ...raw, output: { ...raw.output, descriptor: next } } });
  }

  return (
    <>
      <FieldRow
        htmlFor={`${prefix}-reduce-from-loop`}
        label={t("workflow.editor.properties.reduceFromLoop", { defaultValue: "From loop" })}
        hint={t("workflow.editor.properties.reduceFromLoopHint", {
          defaultValue: "Loop node id whose aggregated output feeds this reduce",
        })}
      >
        {nodes ? (
          <ResourceSelect
            id={`${prefix}-reduce-from-loop`}
            aria-describedby={`${prefix}-reduce-from-loop-hint`}
            label={t("workflow.editor.properties.reduceFromLoop")}
            options={nodes
              .filter((node) => node.data.kind === "Loop" && node.id !== id)
              .map((node) => ({ value: node.id, label: node.data.name, description: node.id }))}
            value={fromLoop}
            onValueChange={(value) => {
              setFromLoop(value);
              setFromOutput("");
              onPatch(id, { raw: { ...raw, from: { loop: value, output: "" } } });
            }}
          />
        ) : (
          <Input
            id={`${prefix}-reduce-from-loop`}
            aria-describedby={`${prefix}-reduce-from-loop-hint`}
            data-testid="rf-prop-reduce-from-loop"
            value={fromLoop}
            className="font-mono text-[11px]"
            onChange={(event) => setFromLoop(event.target.value)}
            onBlur={commitFromLoop}
          />
        )}
      </FieldRow>
      <FieldRow
        htmlFor={`${prefix}-reduce-from-output`}
        label={t("workflow.editor.properties.reduceFromOutput", { defaultValue: "From output" })}
      >
        {nodes ? (
          <ResourceSelect
            id={`${prefix}-reduce-from-output`}
            label={t("workflow.editor.properties.reduceFromOutput")}
            options={nodes.flatMap((node) =>
              node.id === fromLoop && node.data.raw.type === "Loop"
                ? (node.data.raw.outputs ?? []).map((slot) => ({
                    value: slot.descriptor,
                    label: slot.descriptor,
                    description: slot.aggregate,
                  }))
                : [],
            )}
            value={fromOutput}
            onValueChange={(value) => {
              setFromOutput(value);
              onPatch(id, { raw: { ...raw, from: { ...raw.from, output: value } } });
            }}
          />
        ) : (
          <Input
            id={`${prefix}-reduce-from-output`}
            data-testid="rf-prop-reduce-from-output"
            value={fromOutput}
            className="font-mono text-[11px]"
            onChange={(event) => setFromOutput(event.target.value)}
            onBlur={commitFromOutput}
          />
        )}
      </FieldRow>
      <FieldRow
        htmlFor={`${prefix}-reduce-ordering`}
        label={t("workflow.editor.properties.reduceOrdering", { defaultValue: "Ordering" })}
      >
        <NativeSelect
          id={`${prefix}-reduce-ordering`}
          data-testid="rf-prop-reduce-ordering"
          className="text-xs"
          value={raw.ordering ?? ""}
          onChange={(e: ChangeEvent<HTMLSelectElement>) => changeOrdering(e.target.value)}
        >
          <option value="">{t("workflow.editor.properties.defaultOption")}</option>
          <option value="ByIndex">ByIndex</option>
          <option value="Unordered">Unordered</option>
        </NativeSelect>
      </FieldRow>
      <FieldRow
        htmlFor={`${prefix}-reduce-output-kind`}
        label={t("workflow.editor.properties.reduceOutputKind", { defaultValue: "Output kind" })}
      >
        <NativeSelect
          id={`${prefix}-reduce-output-kind`}
          data-testid="rf-prop-reduce-output-kind"
          className="text-xs"
          value={raw.output.kind}
          onChange={(e: ChangeEvent<HTMLSelectElement>) => changeOutputKind(e.target.value)}
        >
          <option value="Value">Value</option>
          <option value="SingleFile">SingleFile</option>
          <option value="OrderedFolder">OrderedFolder</option>
        </NativeSelect>
      </FieldRow>
      <FieldRow
        htmlFor={`${prefix}-reduce-output-descriptor`}
        label={t("workflow.editor.properties.reduceOutputDescriptor", {
          defaultValue: "Output descriptor",
        })}
      >
        <Input
          id={`${prefix}-reduce-output-descriptor`}
          data-testid="rf-prop-reduce-output-descriptor"
          value={descriptor}
          className="font-mono text-[11px]"
          onChange={(e: ChangeEvent<HTMLInputElement>) => setDescriptor(e.target.value)}
          onBlur={commitDescriptor}
        />
      </FieldRow>
      <ReadOnlyBody value={{ reducer: raw.reducer }} />
    </>
  );
}

interface SubWorkflowFieldsProps {
  id: string;
  raw: SubWorkflowNode;
  onPatch: (id: string, patch: NodePatch) => void;
}

const EMPTY_SPEC: workflowDsl.WorkflowSpec = { nodeDrafts: [], nodeRelations: [] };

/** Structured form for the `SubWorkflow` node — discriminated ref + depth controls. */
function SubWorkflowFields({ id, raw, onPatch }: SubWorkflowFieldsProps) {
  const prefix = useId();
  const { t } = useTranslation();
  const { ref } = raw;
  const [versionId, setVersionId] = useState(ref.kind === "ByVersion" ? ref.workflowVersionId : "");
  const [inlineBody, setInlineBody] = useState(ref.kind === "Inline" ? ref.body : EMPTY_SPEC);
  const [maxDepth, setMaxDepth] = useState(String(raw.maxDepth));

  useEffect(() => {
    if (ref.kind === "ByVersion") setVersionId(ref.workflowVersionId);
    else setInlineBody(ref.body);
    setMaxDepth(String(raw.maxDepth));
  }, [ref, raw.maxDepth]);

  function changeRefKind(kind: SubWorkflowRef["kind"]) {
    if (kind === ref.kind) return;
    // ByVersion carries any id already typed; with none, `workflowVersionId` is
    // a schema-required field that cannot be type-cleanly omitted, so the emit
    // is transient-invalid (fails `UuidSchema`) until the user enters a UUID —
    // consistent with how Switch empty `to`/`default` are handled. The YAML pane
    // surfaces the schema error in the meantime.
    const next: SubWorkflowRef =
      kind === "ByVersion"
        ? { kind: "ByVersion", workflowVersionId: versionId.trim() }
        : { kind: "Inline", body: inlineBody };
    onPatch(id, { raw: { ...raw, ref: next } });
  }

  function commitVersionId() {
    if (ref.kind !== "ByVersion") return;
    const next = versionId.trim();
    if (next === ref.workflowVersionId) return;
    onPatch(id, { raw: { ...raw, ref: { kind: "ByVersion", workflowVersionId: next } } });
  }

  function commitMaxDepth() {
    const parsed = Number(maxDepth.trim());
    if (parsed === raw.maxDepth) return;
    onPatch(id, { raw: { ...raw, maxDepth: parsed } });
  }

  function changeOnDepthExceeded(value: string) {
    if (value === "") {
      const { onDepthExceeded: _omit, ...rest } = raw;
      onPatch(id, { raw: rest as SubWorkflowNode });
      return;
    }
    onPatch(id, { raw: { ...raw, onDepthExceeded: value as OnExhausted } });
  }

  return (
    <>
      <FieldRow
        htmlFor={`${prefix}-subworkflow-ref-kind`}
        label={t("workflow.editor.properties.subworkflowRefKind", { defaultValue: "Reference" })}
        hint={t("workflow.editor.properties.subworkflowRefKindHint", {
          defaultValue: "ByVersion points at a published workflow; Inline embeds a body",
        })}
      >
        <NativeSelect
          id={`${prefix}-subworkflow-ref-kind`}
          aria-describedby={`${prefix}-subworkflow-ref-kind-hint`}
          data-testid="rf-prop-subworkflow-ref-kind"
          className="text-xs"
          value={ref.kind}
          onChange={(e: ChangeEvent<HTMLSelectElement>) =>
            changeRefKind(e.target.value as SubWorkflowRef["kind"])
          }
        >
          <option value="ByVersion">{t("workflow.editor.properties.byVersion")}</option>
          <option value="Inline">{t("workflow.editor.properties.inline")}</option>
        </NativeSelect>
      </FieldRow>
      {ref.kind === "ByVersion" ? (
        <FieldRow
          htmlFor={`${prefix}-subworkflow-version-id`}
          label={t("workflow.editor.properties.subworkflowVersionId", {
            defaultValue: "Workflow version id",
          })}
        >
          <Input
            id={`${prefix}-subworkflow-version-id`}
            data-testid="rf-prop-subworkflow-version-id"
            value={versionId}
            className="font-mono text-[11px]"
            onChange={(e: ChangeEvent<HTMLInputElement>) => setVersionId(e.target.value)}
            onBlur={commitVersionId}
          />
        </FieldRow>
      ) : (
        <FieldRow
          label={t("workflow.editor.properties.subworkflowInlineBody", {
            defaultValue: "Inline body",
          })}
        >
          <details>
            <summary className="cursor-pointer py-1 text-muted-foreground">
              {t("workflow.editor.properties.fullDefinition")}
            </summary>
            <pre data-testid="rf-prop-subworkflow-body" className={PRE_CLASS}>
              {JSON.stringify(ref.body, null, 2)}
            </pre>
          </details>
        </FieldRow>
      )}
      <FieldRow
        htmlFor={`${prefix}-subworkflow-max-depth`}
        label={t("workflow.editor.properties.subworkflowMaxDepth", { defaultValue: "Max depth" })}
      >
        <Input
          id={`${prefix}-subworkflow-max-depth`}
          data-testid="rf-prop-subworkflow-max-depth"
          type="number"
          value={maxDepth}
          onChange={(e: ChangeEvent<HTMLInputElement>) => setMaxDepth(e.target.value)}
          min={1}
          onBlur={commitMaxDepth}
        />
      </FieldRow>
      <FieldRow
        htmlFor={`${prefix}-subworkflow-on-depth-exceeded`}
        label={t("workflow.editor.properties.subworkflowOnDepthExceeded", {
          defaultValue: "On depth exceeded",
        })}
      >
        <NativeSelect
          id={`${prefix}-subworkflow-on-depth-exceeded`}
          data-testid="rf-prop-subworkflow-on-depth-exceeded"
          className="text-xs"
          value={raw.onDepthExceeded ?? ""}
          onChange={(e: ChangeEvent<HTMLSelectElement>) => changeOnDepthExceeded(e.target.value)}
        >
          <option value="">{t("workflow.editor.properties.defaultOption")}</option>
          <option value="Fail">{t("workflow.editor.properties.fail")}</option>
          <option value="SucceedWithLast">{t("workflow.editor.properties.lastResult")}</option>
        </NativeSelect>
      </FieldRow>
      <ReadOnlyBody value={{ inputs: raw.inputs, outputs: raw.outputs }} />
    </>
  );
}

interface GenerateFieldsProps {
  id: string;
  raw: GenerateNode;
  onPatch: (id: string, patch: NodePatch) => void;
}

/** Structured form for the `Generate` node — simple output descriptor; rule stays read-only. */
function GenerateFields({ id, raw, onPatch }: GenerateFieldsProps) {
  const prefix = useId();
  const { t } = useTranslation();
  const [descriptor, setDescriptor] = useState(raw.output.descriptor);

  useEffect(() => {
    setDescriptor(raw.output.descriptor);
  }, [raw.output.descriptor]);

  function commitDescriptor() {
    const next = descriptor.trim();
    if (next === raw.output.descriptor) return;
    onPatch(id, { raw: { ...raw, output: { ...raw.output, descriptor: next } } });
  }

  function changeAs(value: string) {
    onPatch(id, { raw: { ...raw, output: { ...raw.output, as: value as GenOutputAs } } });
  }

  return (
    <>
      <FieldRow
        htmlFor={`${prefix}-generate-output-descriptor`}
        label={t("workflow.editor.properties.generateOutputDescriptor", {
          defaultValue: "Output descriptor",
        })}
      >
        <Input
          id={`${prefix}-generate-output-descriptor`}
          data-testid="rf-prop-generate-output-descriptor"
          value={descriptor}
          className="font-mono text-[11px]"
          onChange={(e: ChangeEvent<HTMLInputElement>) => setDescriptor(e.target.value)}
          onBlur={commitDescriptor}
        />
      </FieldRow>
      <FieldRow
        htmlFor={`${prefix}-generate-output-as`}
        label={t("workflow.editor.properties.generateOutputAs", { defaultValue: "Output as" })}
      >
        <NativeSelect
          id={`${prefix}-generate-output-as`}
          data-testid="rf-prop-generate-output-as"
          className="text-xs"
          value={raw.output.as}
          onChange={(e: ChangeEvent<HTMLSelectElement>) => changeAs(e.target.value)}
        >
          <option value="List">List</option>
          <option value="BatchFiles">BatchFiles</option>
        </NativeSelect>
      </FieldRow>
      <ReadOnlyBody value={{ rule: raw.rule }} />
    </>
  );
}
