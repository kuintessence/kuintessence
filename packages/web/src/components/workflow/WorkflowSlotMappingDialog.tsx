import { ArrowRight, GripVertical, Link2, Plus, X } from "lucide-react";
import { type DragEvent, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "../../lib/utils";
import type { GraphEdge, GraphNode } from "../../lib/yaml-graph-sync";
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
import { NativeSelect } from "../ui/native-select";
import { ResourceSelectField } from "../ui/resource-select-field";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs";

export interface SlotOption {
  batch?: boolean;
  description?: string | null;
  descriptor: string;
  optional?: boolean;
  type: "Dataset" | "File" | "Text";
}

type SlotMapping = NonNullable<GraphEdge["slotRelations"]>[number];
const EMPTY_MAPPINGS: SlotMapping[] = [];

function slotsCompatible(source: SlotOption, target: SlotOption): boolean {
  return source.type === target.type && Boolean(source.batch) === Boolean(target.batch);
}

export function workflowOutputSlots(node: GraphNode): SlotOption[] {
  const raw = node.data.raw;
  if (raw.type === "Federation")
    return raw.outputs.map((output) => ({
      batch: output.type === "FileBatch",
      descriptor: output.descriptor,
      type: "File",
    }));
  if ("outputSlots" in raw && raw.outputSlots && raw.outputSlots.length > 0) {
    return raw.outputSlots.map((slot) => ({
      batch: slot.type === "File" ? slot.isBatch : false,
      description: slot.description,
      descriptor: slot.descriptor,
      optional: slot.optional,
      type: slot.type,
    }));
  }
  if (raw.type !== "Script") return [];
  return Object.entries(raw.outputs).map(([descriptor, output]) => ({
    batch: output.type === "FileBatch",
    descriptor,
    type: output.type === "File" || output.type === "FileBatch" ? "File" : "Text",
  }));
}

export function workflowInputSlots(node: GraphNode): SlotOption[] {
  const raw = node.data.raw;
  if ("inputSlots" in raw && raw.inputSlots && raw.inputSlots.length > 0) {
    return raw.inputSlots.map((slot) => ({
      batch: slot.type === "File" ? slot.isBatch : false,
      description: slot.description,
      descriptor: slot.descriptor,
      optional: slot.optional,
      type: slot.type,
    }));
  }
  if (raw.type !== "Script") return [];
  return Object.entries(raw.inputs).map(([descriptor, input]) => ({
    batch: input.type === "FileBatch",
    descriptor,
    type: input.type === "File" || input.type === "FileBatch" ? "File" : "Text",
  }));
}

function replaceMapping(current: SlotMapping[], next: SlotMapping): SlotMapping[] {
  return [
    ...current.filter(
      (mapping) => mapping.fromSlot !== next.fromSlot && mapping.toSlot !== next.toSlot,
    ),
    next,
  ];
}

export function WorkflowSlotMappingDialog({
  edge,
  initialMappings = EMPTY_MAPPINGS,
  onConfirm,
  onOpenChange,
  open,
  source,
  target,
}: {
  edge: GraphEdge | null;
  initialMappings?: SlotMapping[];
  onConfirm: (mappings: SlotMapping[]) => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  source: GraphNode | null;
  target: GraphNode | null;
}) {
  const { t } = useTranslation();
  const sources = useMemo(() => (source ? workflowOutputSlots(source) : []), [source]);
  const targets = useMemo(() => (target ? workflowInputSlots(target) : []), [target]);
  const [mappings, setMappings] = useState<SlotMapping[]>([]);
  const [fromSlot, setFromSlot] = useState("");
  const [toSlot, setToSlot] = useState("");
  const [transferType, setTransferType] = useState<"Network" | "Disk">("Network");
  const [draggedSlot, setDraggedSlot] = useState<string | null>(null);
  const [selectedOutput, setSelectedOutput] = useState<string | null>(null);
  const activeOutput = sources.find((slot) => slot.descriptor === (draggedSlot ?? selectedOutput));
  const [mode, setMode] = useState<"visual" | "standard">("visual");
  const compatibleTargets = useMemo(() => {
    const sourceSlot = sources.find((slot) => slot.descriptor === fromSlot);
    return sourceSlot ? targets.filter((slot) => slotsCompatible(sourceSlot, slot)) : targets;
  }, [fromSlot, sources, targets]);

  useEffect(() => {
    if (!open) return;
    const existing = edge?.slotRelations ?? initialMappings;
    const firstSource = sources[0];
    const exact = firstSource
      ? targets.find(
          (slot) =>
            slotsCompatible(firstSource, slot) && slot.descriptor === firstSource.descriptor,
        )
      : undefined;
    const compatible = firstSource
      ? targets.find((slot) => slotsCompatible(firstSource, slot))
      : targets[0];
    const firstTarget = exact ?? compatible;
    const singleCompatibleTargets = firstSource
      ? targets.filter((slot) => slotsCompatible(firstSource, slot))
      : [];
    const automatic =
      existing.length === 0 &&
      sources.length === 1 &&
      firstTarget &&
      singleCompatibleTargets.length === 1
        ? [
            {
              fromSlot: firstSource?.descriptor ?? "",
              toSlot: firstTarget.descriptor,
              transferStrategy: { type: "Network" as const },
            },
          ]
        : existing;
    setMappings(automatic);
    setFromSlot(firstSource?.descriptor ?? "");
    setToSlot(firstTarget?.descriptor ?? "");
    setTransferType("Network");
    setDraggedSlot(null);
    setSelectedOutput(null);
    setMode("visual");
  }, [edge, initialMappings, open, sources, targets]);

  function addMapping(nextFrom = fromSlot, nextTo = toSlot) {
    if (!nextFrom || !nextTo) return;
    const sourceSlot = sources.find((slot) => slot.descriptor === nextFrom);
    const targetSlot = targets.find((slot) => slot.descriptor === nextTo);
    if (!sourceSlot || !targetSlot || !slotsCompatible(sourceSlot, targetSlot)) return;
    setMappings((current) =>
      replaceMapping(current, {
        fromSlot: nextFrom,
        toSlot: nextTo,
        transferStrategy: { type: transferType },
      }),
    );
  }

  function beginSlotDrag(event: DragEvent<HTMLButtonElement>, descriptor: string) {
    event.dataTransfer.effectAllowed = "link";
    event.dataTransfer.setData("application/x-kq-workflow-slot", descriptor);
    setDraggedSlot(descriptor);
  }

  function completeSlotDrop(event: DragEvent<HTMLButtonElement>, descriptor: string) {
    event.preventDefault();
    const sourceDescriptor =
      event.dataTransfer.getData("application/x-kq-workflow-slot") || draggedSlot;
    if (sourceDescriptor) addMapping(sourceDescriptor, descriptor);
    setDraggedSlot(null);
  }

  const validMappings = mappings.every((mapping) => {
    const output = sources.find((slot) => slot.descriptor === mapping.fromSlot);
    const input = targets.find((slot) => slot.descriptor === mapping.toSlot);
    return output && input && slotsCompatible(output, input);
  });
  const canAdd =
    compatibleTargets.some((slot) => slot.descriptor === toSlot) &&
    sources.some((slot) => slot.descriptor === fromSlot);
  const hasSlots = sources.length > 0 && targets.length > 0;
  const canConfirm =
    source !== null &&
    target !== null &&
    source.id !== target.id &&
    validMappings &&
    (!hasSlots || mappings.length > 0);

  function closeDialog() {
    if (!dirty || window.confirm(t("common.discardConfirm"))) onOpenChange(false);
  }
  const dirty = JSON.stringify(mappings) !== JSON.stringify(edge?.slotRelations ?? initialMappings);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && closeDialog()}>
      <DialogContent
        className="w-[min(calc(100vw-1rem),760px)]"
        data-testid="workflow-slot-mapping-dialog"
        dirty={dirty}
        outsideDismissPolicy="never"
      >
        <DialogHeader>
          <DialogTitle>
            {hasSlots
              ? t("workflow.editor.slotMapping.title")
              : t("workflow.editor.slotMapping.dependencyTitle")}
          </DialogTitle>
          <DialogDescription>
            {hasSlots
              ? t("workflow.editor.slotMapping.description")
              : t("workflow.editor.slotMapping.dependencyHint")}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4">
          <div className="grid gap-1 p-3 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:items-center sm:gap-3">
            <div className="min-w-0">
              <p className="[overflow-wrap:anywhere] text-sm font-semibold">{source?.data.name}</p>
              <p className="[overflow-wrap:anywhere] font-mono text-xs text-muted-foreground">
                {source?.id}
              </p>
            </div>
            <ArrowRight className="h-4 w-4 rotate-90 text-muted-foreground sm:rotate-0" />
            <div className="min-w-0 sm:text-right">
              <p className="[overflow-wrap:anywhere] text-sm font-semibold">{target?.data.name}</p>
              <p className="[overflow-wrap:anywhere] font-mono text-xs text-muted-foreground">
                {target?.id}
              </p>
            </div>
          </div>

          {hasSlots && (
            <Tabs value={mode} onValueChange={(value) => setMode(value as typeof mode)}>
              <TabsList className="grid w-full grid-cols-2">
                <TabsTrigger value="visual">
                  {t("workflow.editor.slotMapping.visualMode")}
                </TabsTrigger>
                <TabsTrigger value="standard">
                  {t("workflow.editor.slotMapping.standardMode")}
                </TabsTrigger>
              </TabsList>
              <TabsContent value="visual">
                <div className="grid gap-3 border-border p-3 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
                  <SlotColumn
                    active={activeOutput}
                    label={t("workflow.editor.slotMapping.output")}
                    mappings={mappings}
                    onDragEnd={() => setDraggedSlot(null)}
                    onSelect={setSelectedOutput}
                    onDragStart={beginSlotDrag}
                    side="source"
                    slots={sources}
                  />
                  <div className="flex items-center justify-center gap-2 py-1 text-brand sm:min-w-20 sm:flex-col sm:py-8">
                    <ArrowRight className="h-5 w-5 rotate-90 sm:rotate-0" />
                    <span className="text-center text-[11px] sm:max-w-24 text-muted-foreground">
                      {t("workflow.editor.slotMapping.visualHint")}
                    </span>
                  </div>
                  <SlotColumn
                    active={activeOutput}
                    label={t("workflow.editor.slotMapping.input")}
                    mappings={mappings}
                    onSelect={(descriptor) => {
                      if (selectedOutput) addMapping(selectedOutput, descriptor);
                    }}
                    onDrop={completeSlotDrop}
                    side="target"
                    slots={targets}
                  />
                </div>
              </TabsContent>
              <TabsContent value="standard">
                <div className="grid gap-2 border-border p-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_140px_auto]">
                  <label className="kq-form-field text-xs text-muted-foreground">
                    {t("workflow.editor.slotMapping.output")}
                    <ResourceSelectField
                      resourceType="workflow-output-slots"
                      expandable
                      className="w-full"
                      value={fromSlot}
                      onChange={(event) => {
                        const next = event.target.value;
                        setFromSlot(next);
                        const sourceSlot = sources.find((slot) => slot.descriptor === next);
                        const compatible = sourceSlot
                          ? targets.filter((slot) => slotsCompatible(sourceSlot, slot))
                          : [];
                        setToSlot(
                          compatible.find((slot) => slot.descriptor === next)?.descriptor ??
                            compatible.find((slot) => slot.descriptor === toSlot)?.descriptor ??
                            compatible[0]?.descriptor ??
                            "",
                        );
                      }}
                    >
                      {sources.map((slot) => (
                        <option key={slot.descriptor} value={slot.descriptor}>
                          {slot.descriptor}, {slot.type}
                        </option>
                      ))}
                    </ResourceSelectField>
                  </label>
                  <label className="kq-form-field text-xs text-muted-foreground">
                    {t("workflow.editor.slotMapping.input")}
                    <ResourceSelectField
                      resourceType="workflow-input-slots"
                      expandable
                      className="w-full"
                      value={toSlot}
                      onChange={(event) => setToSlot(event.target.value)}
                    >
                      {compatibleTargets.map((slot) => (
                        <option key={slot.descriptor} value={slot.descriptor}>
                          {slot.descriptor}, {slot.type}
                        </option>
                      ))}
                    </ResourceSelectField>
                  </label>
                  <label className="kq-form-field text-xs text-muted-foreground">
                    {t("workflow.editor.slotMapping.transfer")}
                    <NativeSelect
                      className="w-full"
                      value={transferType}
                      onChange={(event) =>
                        setTransferType(event.target.value as "Network" | "Disk")
                      }
                    >
                      <option value="Network">Network</option>
                      <option value="Disk">Disk</option>
                    </NativeSelect>
                  </label>
                  <Button
                    type="button"
                    className="self-end"
                    variant="outline"
                    onClick={() => addMapping()}
                    disabled={!canAdd}
                    data-testid="workflow-slot-mapping-add"
                  >
                    <Plus />
                    {t("workflow.editor.slotMapping.add")}
                  </Button>
                </div>
              </TabsContent>
            </Tabs>
          )}

          <div className="space-y-2" hidden={!hasSlots && mappings.length === 0}>
            {!validMappings && (
              <p role="alert" className="text-sm text-destructive">
                {t("workflow.editor.slotMapping.invalidMappings")}
              </p>
            )}
            <p className="text-sm font-medium">
              {t("workflow.editor.slotMapping.configured", { count: mappings.length })}
            </p>
            {mappings.length === 0 ? (
              <p className="p-3 text-xs text-muted-foreground">
                {t("workflow.editor.slotMapping.dependencyOnly")}
              </p>
            ) : (
              mappings.map((mapping) => (
                <div
                  key={`${mapping.fromSlot}:${mapping.toSlot}`}
                  className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 border-b border-border px-2 py-2 text-sm sm:flex"
                >
                  <Link2 className="h-4 w-4 shrink-0 text-brand" />
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere] font-mono text-xs">
                    {mapping.fromSlot} → {mapping.toSlot}
                  </span>
                  <Badge className="col-start-2 row-start-2 justify-self-start" variant="outline">
                    {mapping.transferStrategy.type}
                  </Badge>
                  <button
                    type="button"
                    className="col-start-3 row-span-2 row-start-1 grid size-8 place-items-center rounded focus-visible:outline-2 focus-visible:outline-ring"
                    aria-label={t("common.remove")}
                    onClick={() =>
                      setMappings((current) =>
                        current.filter(
                          (candidate) =>
                            candidate.fromSlot !== mapping.fromSlot ||
                            candidate.toSlot !== mapping.toSlot,
                        ),
                      )
                    }
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ))
            )}
          </div>
        </DialogBody>
        <DialogFooter className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end fluent:sm:[&>button]:flex-initial">
          <Button type="button" variant="outline" onClick={closeDialog}>
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            onClick={() => {
              if (canConfirm) onConfirm(mappings);
            }}
            disabled={!canConfirm}
            data-testid="workflow-slot-mapping-confirm"
          >
            {edge ? t("workflow.editor.slotMapping.save") : t("workflow.editor.slotMapping.create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SlotColumn({
  active,
  onSelect,
  label,
  mappings,
  onDragEnd,
  onDragStart,
  onDrop,
  side,
  slots,
}: {
  active?: SlotOption;
  onSelect: (descriptor: string) => void;
  label: string;
  mappings: SlotMapping[];
  onDragEnd?: () => void;
  onDragStart?: (event: DragEvent<HTMLButtonElement>, descriptor: string) => void;
  onDrop?: (event: DragEvent<HTMLButtonElement>, descriptor: string) => void;
  side: "source" | "target";
  slots: SlotOption[];
}) {
  return (
    <div className="space-y-2">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      {slots.map((slot) => {
        const mapped = mappings.some((mapping) =>
          side === "source"
            ? mapping.fromSlot === slot.descriptor
            : mapping.toSlot === slot.descriptor,
        );
        const compatible = side === "source" || Boolean(active && slotsCompatible(active, slot));
        return (
          <button
            key={slot.descriptor}
            type="button"
            className={cn(
              "flex min-h-12 w-full items-center gap-2 border-b px-3 py-2 text-left focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-65 aria-pressed:bg-accent",
              mapped && "border-brand text-brand font-semibold ",
              active && side === "target" && compatible && "border-brand/60 bg-accent/50",
            )}
            disabled={!compatible}
            aria-pressed={side === "source" ? slot.descriptor === active?.descriptor : undefined}
            onClick={() => onSelect(slot.descriptor)}
            draggable={side === "source"}
            onDragEnd={onDragEnd}
            onDragOver={(event) => {
              if (side === "target" && compatible) event.preventDefault();
            }}
            onDragStart={(event) => onDragStart?.(event, slot.descriptor)}
            onDrop={(event) => {
              if (compatible) onDrop?.(event, slot.descriptor);
            }}
            data-testid={`workflow-slot-${side}-${slot.descriptor}`}
          >
            {side === "source" ? <GripVertical className="h-4 w-4 shrink-0" /> : null}
            <span className="min-w-0 flex-1">
              <span className="block [overflow-wrap:anywhere] font-mono text-xs font-medium">
                {slot.descriptor}
              </span>
              {slot.description ? (
                <span className="block truncate text-[11px] text-muted-foreground">
                  {slot.description}
                </span>
              ) : null}
            </span>
            <Badge variant="outline">{slot.type}</Badge>
          </button>
        );
      })}
    </div>
  );
}
