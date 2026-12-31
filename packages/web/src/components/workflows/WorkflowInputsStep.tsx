import {
  type UseQueryResult,
  useInfiniteQuery,
  useQueries,
  useQueryClient,
} from "@tanstack/react-query";
import {
  CheckCircle2,
  ChevronRight,
  Cloud,
  FileIcon,
  FileUp,
  FolderOpen,
  GripVertical,
  Loader2,
  RefreshCw,
  Sparkles,
  UploadCloud,
  X,
} from "lucide-react";
import {
  forwardRef,
  type DragEvent as ReactDragEvent,
  useImperativeHandle,
  useMemo,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useActiveOrganizationId } from "../../lib/active-organization";
import { api, uploadFileToNetDrive } from "../../lib/api-client";
import { type NetDriveListEnvelope, netDriveFilesKey } from "../../lib/netdrive-client";
import { toUserFacingError } from "../../lib/user-facing-error";
import type {
  WorkflowDatasetCandidate,
  WorkflowDatasetRequirement,
  WorkflowFileRequirement,
  WorkflowValueIssue,
} from "../../lib/workflow-input-config";
import {
  resolveWorkflowDatasetBinding,
  sameWorkflowDatasetInput,
  smartMatchWorkflowFiles,
  uniqueWorkflowFiles,
  type WorkflowFileCandidate,
  type WorkflowInputModel,
} from "../../lib/workflow-input-config";
import {
  datasetLabel,
  useDatasetScope,
  useSelectedDatasetLabel,
} from "../data-market/dataset-reference";
import { type PathPickerSelection, PathPickerSheet } from "../files/PathPickerSheet";
import { fmtBytes } from "../files/path-picker-utils";
import { uploadFailure } from "../files/transfer-errors";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { CardContent, CardHeader, CardTitle } from "../ui/card";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { Input, Textarea } from "../ui/input";
import { NativeSelect } from "../ui/native-select";
import { ResourceSelectField } from "../ui/resource-select-field";
import { SearchInput } from "../ui/search-input";
import { WorkflowPanel } from "./WorkflowCreationLayout";

interface UploadProgress {
  completed: number;
  currentName: string;
  total: number;
}

interface DatasetOption {
  fileName?: string;
  assetId: string;
  assetKind: string;
  assetName: string;
  format: string | null;
  input: WorkflowDatasetCandidate;
  manifestDigest: string;
  schemaUri: string | null;
  sizeBytes: number | null;
  tags: string[];
  version: string;
  versionId: string;
}

interface DatasetOptionsResp {
  acceptedFormats?: string[];
  allowUserPrivate?: boolean;
  limit: number;
  offset: number;
  options: DatasetOption[];
  total: number;
}

type DatasetValidation = UseQueryResult<{ valid: boolean }>;

// A saved binding must be checked even when the user jumps straight to review.
export function useWorkflowDatasetValidation(
  requirements: WorkflowDatasetRequirement[],
  bindings: Record<string, WorkflowDatasetCandidate | null>,
) {
  const scope = useDatasetScope();
  const results = useQueries({
    queries: requirements.map((requirement) => {
      const { key, usecaseVersionId, descriptor } = requirement;
      const input = resolveWorkflowDatasetBinding(bindings, key, requirement.bound);
      return {
        queryKey: ["workflow-dataset-validation", ...scope, key, usecaseVersionId, input],
        enabled: !!usecaseVersionId && !!input,
        queryFn: () =>
          api.post<{ valid: boolean }>(
            `/jobs/usecase/${usecaseVersionId}/dataset-options/validate`,
            { descriptor, input },
          ),
        retry: false,
      };
    }),
  });
  const validation: Record<string, DatasetValidation> = {};
  const validity: Record<string, boolean> = {};
  requirements.forEach(({ key }, index) => {
    const result = results[index];
    if (!result) return;
    validation[key] = result;
    if (!result.isFetching) validity[key] = result.isSuccess && result.data.valid === true;
  });
  return { validation, validity };
}

function errorMessage(error: unknown): string | null {
  return error ? toUserFacingError(error) : null;
}

interface DroppedEntry {
  isDirectory: boolean;
  isFile: boolean;
  name: string;
  file?: (callback: (file: File) => void, onError?: () => void) => void;
  createReader?: () => {
    readEntries: (callback: (entries: DroppedEntry[]) => void, onError?: () => void) => void;
  };
}

interface StagedLocalFile {
  file: File;
  path: string;
}

async function readDroppedEntry(entry: DroppedEntry, parent = ""): Promise<StagedLocalFile[]> {
  const path = [parent, entry.name].filter(Boolean).join("/");
  if (entry.isFile && entry.file) {
    return new Promise((resolve) =>
      entry.file?.(
        (file) => resolve([{ file, path }]),
        () => resolve([]),
      ),
    );
  }
  const reader = entry.createReader?.();
  if (!entry.isDirectory || !reader) return [];
  const children: DroppedEntry[] = [];
  while (true) {
    const batch = await new Promise<DroppedEntry[]>((resolve) =>
      reader.readEntries(resolve, () => resolve([])),
    );
    if (batch.length === 0) break;
    children.push(...batch);
  }
  return (await Promise.all(children.map((child) => readDroppedEntry(child, path)))).flat();
}

async function readDroppedFiles(event: ReactDragEvent<HTMLElement>): Promise<StagedLocalFile[]> {
  const entries = Array.from(event.dataTransfer.items).flatMap((item) => {
    const entry = (
      item as DataTransferItem & { webkitGetAsEntry?: () => DroppedEntry | null }
    ).webkitGetAsEntry?.();
    return entry ? [entry] : [];
  });
  if (entries.length > 0) {
    return (await Promise.all(entries.map((entry) => readDroppedEntry(entry)))).flat();
  }
  return Array.from(event.dataTransfer.files).map((file) => ({ file, path: file.name }));
}

export function displayCloudPath(path: string): string {
  // Local uploads are isolated per draft and candidate. Show the user's folder hierarchy.
  return path.replace(/^workflows\/drafts\/[0-9a-f-]{36}\/(?:[0-9a-f-]{36}\/)?/, "");
}

function candidateDirectory(candidate: WorkflowFileCandidate): string {
  const separator = candidate.path.lastIndexOf("/");
  return separator > 0 ? candidate.path.slice(0, separator) : "";
}

interface CandidateTreeNode {
  children: CandidateTreeNode[];
  files: WorkflowFileCandidate[];
  name: string;
  path: string;
}

interface CandidateTree {
  key: string;
  label: string;
  nodes: CandidateTreeNode[];
  source: WorkflowFileCandidate["source"];
}

function buildCandidateTrees(candidates: WorkflowFileCandidate[]): CandidateTree[] {
  const roots = new Map<
    string,
    { label: string; source: WorkflowFileCandidate["source"]; nodes: Map<string, MutableTreeNode> }
  >();
  for (const candidate of candidates) {
    const rootPath = candidate.rootPath ?? candidateDirectory(candidate);
    const key = `${candidate.source}:${rootPath}`;
    const root = roots.get(key) ?? {
      label: rootPath || "/",
      source: candidate.source,
      nodes: new Map<string, MutableTreeNode>(),
    };
    const relativePath =
      rootPath && candidate.path.startsWith(rootPath)
        ? candidate.path.slice(rootPath.length).replace(/^\/+/, "")
        : candidate.path;
    const segments = relativePath.split("/").filter(Boolean);
    const directories = segments.slice(0, -1);
    let nodes = root.nodes;
    let currentPath = rootPath;
    for (const directory of directories) {
      currentPath = [currentPath, directory].filter(Boolean).join("/");
      const node = nodes.get(directory) ?? {
        children: new Map<string, MutableTreeNode>(),
        files: [],
        name: directory,
        path: currentPath,
      };
      nodes.set(directory, node);
      nodes = node.children;
    }
    if (directories.length === 0) {
      const leaf = root.nodes.get("__files__") ?? {
        children: new Map<string, MutableTreeNode>(),
        files: [],
        name: "",
        path: rootPath,
      };
      leaf.files.push(candidate);
      root.nodes.set("__files__", leaf);
    } else {
      const parent = findMutableNode(root.nodes, directories);
      parent?.files.push(candidate);
    }
    roots.set(key, root);
  }
  return [...roots.entries()]
    .map(([key, root]) => ({
      key,
      label: root.label,
      nodes: freezeTree(root.nodes),
      source: root.source,
    }))
    .toSorted((left, right) => left.key.localeCompare(right.key));
}

interface MutableTreeNode {
  children: Map<string, MutableTreeNode>;
  files: WorkflowFileCandidate[];
  name: string;
  path: string;
}

function findMutableNode(
  nodes: Map<string, MutableTreeNode>,
  segments: string[],
): MutableTreeNode | undefined {
  let current: MutableTreeNode | undefined;
  let children = nodes;
  for (const segment of segments) {
    current = children.get(segment);
    if (!current) return undefined;
    children = current.children;
  }
  return current;
}

function freezeTree(nodes: Map<string, MutableTreeNode>): CandidateTreeNode[] {
  return [...nodes.values()]
    .map((node) => ({
      children: freezeTree(node.children),
      files: node.files.toSorted((left, right) => left.name.localeCompare(right.name)),
      name: node.name,
      path: node.path,
    }))
    .toSorted((left, right) => left.name.localeCompare(right.name));
}

export interface WorkflowInputsStepHandle {
  confirmAssociations: () => Promise<Record<string, WorkflowFileCandidate[]> | null>;
}

interface WorkflowInputsStepProps {
  bindings: Record<string, WorkflowFileCandidate[]>;
  candidates: WorkflowFileCandidate[];
  confirmed: boolean;
  draftId: string;
  datasetBindings: Record<string, WorkflowDatasetCandidate | null>;
  model: WorkflowInputModel;
  onBindingsChange: (bindings: Record<string, WorkflowFileCandidate[]>) => void;
  onCandidatesChange: (candidates: WorkflowFileCandidate[]) => void;
  onConfirmedChange: (confirmed: boolean) => void;
  onDatasetBindingChange: (key: string, binding: WorkflowDatasetCandidate | null) => void;
  datasetValidation: Record<string, DatasetValidation>;
  onValuesChange: (values: Record<string, string>) => void;
  values: Record<string, string>;
  valueIssues: Record<string, WorkflowValueIssue>;
  showMissingValues: boolean;
}

export const WorkflowInputsStep = forwardRef<WorkflowInputsStepHandle, WorkflowInputsStepProps>(
  function WorkflowInputsStep(
    {
      bindings,
      candidates,
      confirmed,
      datasetBindings,
      draftId,
      model,
      onBindingsChange,
      onCandidatesChange,
      onConfirmedChange,
      onDatasetBindingChange,
      datasetValidation,
      onValuesChange,
      values,
      valueIssues,
      showMissingValues,
    },
    ref,
  ) {
    const { t } = useTranslation();
    const queryClient = useQueryClient();
    const activeOrganizationId = useActiveOrganizationId();
    const [selectedFile, setSelectedFile] = useState<WorkflowFileCandidate | null>(null);
    const [cloudPickerOpen, setCloudPickerOpen] = useState(false);
    const [cloudRequirementKey, setCloudRequirementKey] = useState<string | null>(null);
    const [uploadProgress, setUploadProgress] = useState<UploadProgress | null>(null);
    const [uploadError, setUploadError] = useState<{ id: string; message: string } | null>(null);
    const assignedIds = useMemo(
      () => new Set(Object.values(bindings).flatMap((files) => files.map((file) => file.id))),
      [bindings],
    );
    const candidateTrees = useMemo(() => buildCandidateTrees(candidates), [candidates]);
    const requirementGroups = useMemo(() => {
      const groups = new Map<
        string,
        { nodeId: string; nodeName: string; files: WorkflowFileRequirement[] }
      >();
      for (const requirement of model.files) {
        const current = groups.get(requirement.nodeId);
        groups.set(requirement.nodeId, {
          nodeId: requirement.nodeId,
          nodeName: requirement.nodeName,
          files: [...(current?.files ?? []), requirement],
        });
      }
      return [...groups.values()];
    }, [model.files]);
    const datasetGroups = useMemo(() => {
      const groups = new Map<
        string,
        { datasets: WorkflowDatasetRequirement[]; nodeId: string; nodeName: string }
      >();
      for (const requirement of model.datasets) {
        const current = groups.get(requirement.nodeId);
        groups.set(requirement.nodeId, {
          datasets: [...(current?.datasets ?? []), requirement],
          nodeId: requirement.nodeId,
          nodeName: requirement.nodeName,
        });
      }
      return [...groups.values()];
    }, [model.datasets]);
    function bindFiles(requirement: WorkflowFileRequirement, files: WorkflowFileCandidate[]) {
      const previous = bindings[requirement.key] ?? requirement.bound;
      let selected = files;
      if (requirement.batch) {
        selected = uniqueWorkflowFiles([...previous, ...files]);
      } else if (files.length > 1) {
        selected = smartMatchWorkflowFiles([requirement], files, {})[requirement.key] ?? [];
        if (!selected.length) {
          toast.info(t("workflows.creation.inputs.chooseOneFile"));
          return;
        }
      }
      onBindingsChange({ ...bindings, [requirement.key]: selected });
      onConfirmedChange(false);
    }

    function addCandidates(files: WorkflowFileCandidate[], preferredRequirementKey?: string) {
      const merged = uniqueWorkflowFiles([...candidates, ...files]);
      onCandidatesChange(merged);
      const target = model.files.find((item) => item.key === preferredRequirementKey);
      if (target) {
        bindFiles(target, files);
      } else {
        onBindingsChange(smartMatchWorkflowFiles(model.files, files, bindings));
      }
    }

    function selectCloudFiles(selection: PathPickerSelection) {
      // Use the complete, permission-checked listing the picker showed, including the content hash.
      const listing = queryClient.getQueryData<NetDriveListEnvelope>(
        netDriveFilesKey(activeOrganizationId),
      );
      const directory = selection.mode === "directory";
      const prefix =
        selection.path && !selection.path.endsWith("/") ? `${selection.path}/` : selection.path;
      const selected = (listing?.data.files ?? [])
        .filter(
          (file) =>
            file.canUse &&
            file.sha256 &&
            (directory
              ? file.path.startsWith(prefix)
              : file.id === selection.id && file.path === selection.path),
        )
        .map((file) => ({
          id: file.id,
          name: file.path.split("/").at(-1) ?? file.path,
          path: displayCloudPath(file.path),
          size: file.size,
          sha256: file.sha256,
          source: "cloud" as const,
          rootPath: directory ? displayCloudPath(prefix).replace(/\/$/, "") : undefined,
        }));
      if (!selected.length) {
        toast.error(t("workflows.creation.inputs.noUsableCloudFiles"));
        return;
      }
      addCandidates(selected, cloudRequirementKey ?? undefined);
      toast.success(t("workflows.creation.inputs.cloudLoaded", { count: selected.length }));
    }

    function stageLocalEntries(entries: StagedLocalFile[], preferredRequirementKey?: string) {
      if (entries.length === 0) return;
      const staged = entries.map(({ file, path }) => ({
        id: `local:${crypto.randomUUID()}`,
        name: file.name,
        path,
        size: file.size,
        source: "local" as const,
        rootPath: path.includes("/") ? path.split("/")[0] : "",
        localFile: file,
      }));
      addCandidates(staged, preferredRequirementKey);
      toast.success(t("workflows.creation.inputs.localStaged", { count: staged.length }));
    }

    function stageLocalFiles(files: FileList | null, preferredRequirementKey?: string) {
      if (!files || files.length === 0) return;
      stageLocalEntries(
        Array.from(files).map((file) => ({
          file,
          path: file.webkitRelativePath || file.name,
        })),
        preferredRequirementKey,
      );
    }

    function removeCandidate(candidateId: string) {
      onCandidatesChange(candidates.filter((candidate) => candidate.id !== candidateId));
      onBindingsChange(
        Object.fromEntries(
          Object.entries(bindings).map(([key, files]) => [
            key,
            files.filter((file) => file.id !== candidateId),
          ]),
        ),
      );
      onConfirmedChange(false);
    }

    function openCloudPicker(requirementKey: string | null) {
      setCloudRequirementKey(requirementKey);
      setCloudPickerOpen(true);
    }

    async function confirmAssociations(): Promise<Record<string, WorkflowFileCandidate[]> | null> {
      setUploadError(null);
      const missingRequired = model.files.filter(
        (requirement) =>
          !requirement.optional &&
          (bindings[requirement.key]?.length ?? requirement.bound.length) === 0,
      );
      if (missingRequired[0]) {
        document.getElementById(`workflow-file-${missingRequired[0].key}`)?.focus();
        toast.error(t("workflows.creation.inputs.missingRequiredFiles"));
        return null;
      }
      const pending = uniqueWorkflowFiles(
        Object.values(bindings)
          .flat()
          .filter((candidate) => candidate.source === "local" && candidate.localFile),
      );
      if (pending.length === 0) {
        onConfirmedChange(true);
        toast.success(t("workflows.creation.inputs.associationsConfirmed"));
        return bindings;
      }

      setUploadProgress({
        completed: 0,
        currentName: pending[0]?.name ?? "",
        total: pending.length,
      });
      const replacements = new Map<string, WorkflowFileCandidate>();
      try {
        for (const [index, candidate] of pending.entries()) {
          const file = candidate.localFile;
          if (!file) continue;
          setUploadProgress({
            completed: index,
            currentName: candidate.name,
            total: pending.length,
          });
          const directory = candidateDirectory(candidate);
          // NetDrive replaces files at the same path. Distinct local samples can share a name.
          const prefix = [
            "workflows",
            "drafts",
            draftId,
            candidate.id.slice("local:".length),
            directory,
          ]
            .filter(Boolean)
            .join("/");
          const uploaded = await uploadFileToNetDrive(file, prefix);
          replacements.set(candidate.id, {
            id: uploaded.id,
            name: candidate.name,
            path: candidate.path,
            size: uploaded.size,
            sha256: uploaded.sha256,
            source: "local",
            rootPath: candidate.rootPath,
          });
          setUploadProgress({
            completed: index + 1,
            currentName: candidate.name,
            total: pending.length,
          });
        }
      } catch (error) {
        const failed = pending.find((candidate) => !replacements.has(candidate.id));
        const message = failed?.localFile
          ? uploadFailure(error, failed.localFile, t).message
          : toUserFacingError(error, t("common.error"));
        if (failed) setUploadError({ id: failed.id, message: `${failed.path} · ${message}` });
        toast.error(message, { description: failed?.path });
      } finally {
        setUploadProgress(null);
      }

      // Retain committed uploads if a later file failed so the next attempt only sends pending files.
      if (replacements.size === 0) return null;
      const nextBindings = Object.fromEntries(
        Object.entries(bindings).map(([key, files]) => [
          key,
          files.map((file) => replacements.get(file.id) ?? file),
        ]),
      );
      onCandidatesChange(candidates.map((file) => replacements.get(file.id) ?? file));
      onBindingsChange(nextBindings);
      void queryClient.invalidateQueries({ queryKey: netDriveFilesKey(activeOrganizationId) });
      if (replacements.size !== pending.length) return null;
      onConfirmedChange(true);
      toast.success(t("workflows.creation.inputs.uploaded", { count: pending.length }));
      return nextBindings;
    }

    useImperativeHandle(ref, () => ({ confirmAssociations }));

    return (
      <div className="space-y-4" data-testid="workflow-inputs-step">
        {model.values.length === 0 && model.datasets.length === 0 && model.files.length === 0 && (
          <p className="rounded-xl border bg-card p-5 text-sm text-muted-foreground">
            {t(
              model.unresolvedSubworkflowRefs.length
                ? "workflows.creation.inputs.unresolvedInputs"
                : "workflows.creation.inputs.noInputs",
            )}
          </p>
        )}
        {model.values.length > 0 && (
          <WorkflowPanel className="rounded-md px-4 shadow-none">
            <CardHeader>
              <div>
                <CardTitle>{t("workflows.creation.inputs.parametersTitle")}</CardTitle>
              </div>
            </CardHeader>
            <CardContent>
              {model.values.length === 0 ? (
                <EmptyMessage text={t("workflows.creation.inputs.noParameters")} />
              ) : (
                <div className="grid gap-4 md:grid-cols-2 fluent:[&>:only-child]:col-span-full">
                  {model.values.map((requirement) => {
                    const fieldId = `workflow-value-${requirement.key}`;
                    const type = typeof requirement.type === "object" ? "json" : requirement.type;
                    const issue = valueIssues[requirement.key];
                    const invalid = Boolean(issue && (issue !== "required" || showMissingValues));
                    const field = {
                      id: fieldId,
                      "data-testid": fieldId,
                      "aria-invalid": invalid,
                      "aria-describedby": invalid ? `${fieldId}-error` : undefined,
                      required: requirement.required,
                      value: values[requirement.key] ?? requirement.initialValue,
                      onChange: (
                        event: React.ChangeEvent<
                          HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
                        >,
                      ) => onValuesChange({ ...values, [requirement.key]: event.target.value }),
                    };
                    const placeholder = t("workflows.creation.inputs.valuePlaceholder", {
                      label: requirement.label,
                    });
                    return (
                      <div key={requirement.key} className="min-w-0 space-y-1.5">
                        <label
                          htmlFor={fieldId}
                          className="flex flex-wrap items-center gap-2 text-sm font-medium [overflow-wrap:anywhere]"
                        >
                          {requirement.label}
                          <span className="text-xs font-normal text-muted-foreground">
                            {t(`workflows.creation.inputs.types.${type}`)}
                          </span>
                          {requirement.required ? (
                            <Badge variant="outline">{t("common.required")}</Badge>
                          ) : null}
                        </label>
                        {type === "bool" ? (
                          <NativeSelect {...field} className="w-full">
                            <option value="">{t("workflows.creation.inputs.notSet")}</option>
                            <option value="true">true</option>
                            <option value="false">false</option>
                          </NativeSelect>
                        ) : type === "string" || type === "json" ? (
                          <Textarea
                            {...field}
                            rows={requirement.initialValue.includes("\n") ? 6 : 2}
                            placeholder={placeholder}
                          />
                        ) : (
                          <Input {...field} placeholder={requirement.description ?? placeholder} />
                        )}
                        {invalid ? (
                          <p
                            id={`${fieldId}-error`}
                            role="alert"
                            className="text-sm text-status-failed"
                          >
                            {t(`workflows.creation.inputs.errors.${issue}`, {
                              label: requirement.label,
                            })}
                          </p>
                        ) : null}
                        {requirement.description ? (
                          <p className="text-xs leading-5 text-muted-foreground">
                            {requirement.description}
                          </p>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </WorkflowPanel>
        )}

        {model.datasets.length > 0 && (
          <WorkflowPanel className="rounded-md px-4 shadow-none">
            <CardHeader>
              <CardTitle>{t("workflows.creation.inputs.datasetsTitle")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3" data-testid="workflow-dataset-requirements">
              {model.datasets.length === 0 ? (
                <EmptyMessage text={t("workflows.creation.inputs.noDatasets")} />
              ) : (
                datasetGroups.map((group) => (
                  <article
                    key={group.nodeId}
                    className="overflow-hidden rounded-lg border border-border bg-background"
                    data-testid={`workflow-dataset-node-${group.nodeId}`}
                  >
                    <header className="flex items-center justify-between gap-3 border-b border-border bg-muted/30 px-3 py-2.5">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold">{group.nodeName}</p>
                        <p className="truncate font-mono text-[11px] text-muted-foreground">
                          {group.nodeId}
                        </p>
                      </div>
                      <Badge variant="outline">{group.datasets.length}</Badge>
                    </header>
                    <div className="grid gap-3 p-3 xl:grid-cols-2 fluent:[&>:only-child]:col-span-full">
                      {group.datasets.map((requirement) => (
                        <DatasetInputPicker
                          key={requirement.key}
                          onChange={(value) => onDatasetBindingChange(requirement.key, value)}
                          validationQ={datasetValidation[requirement.key]}
                          requirement={requirement}
                          value={resolveWorkflowDatasetBinding(
                            datasetBindings,
                            requirement.key,
                            requirement.bound,
                          )}
                        />
                      ))}
                    </div>
                  </article>
                ))
              )}
            </CardContent>
          </WorkflowPanel>
        )}

        {model.files.length > 0 && (
          <WorkflowPanel className="rounded-md px-4 shadow-none">
            <CardHeader className="flex flex-col items-start gap-3 space-y-0 sm:flex-row sm:justify-between">
              <div>
                <CardTitle>{t("workflows.creation.inputs.filesTitle")}</CardTitle>
                <p className="mt-1 text-sm text-muted-foreground">
                  {t("workflows.creation.inputs.filesDescription")}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    onBindingsChange(smartMatchWorkflowFiles(model.files, candidates, bindings));
                    onConfirmedChange(false);
                  }}
                  disabled={model.files.length === 0 || candidates.length === 0}
                >
                  <Sparkles />
                  {t("workflows.creation.inputs.smartMatch")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void confirmAssociations()}
                  disabled={model.files.length === 0 || uploadProgress !== null || confirmed}
                  data-testid="workflow-confirm-file-bindings"
                >
                  {confirmed ? <CheckCircle2 /> : <UploadCloud />}
                  {confirmed
                    ? t("workflows.creation.inputs.associationsConfirmed")
                    : t("workflows.creation.inputs.confirmAssociations")}
                </Button>
              </div>
            </CardHeader>
            {uploadError && assignedIds.has(uploadError.id) && (
              <p
                role="alert"
                className="px-4 pb-3 text-sm text-status-failed [overflow-wrap:anywhere]"
              >
                {uploadError.message}
              </p>
            )}
            <CardContent className="grid gap-4 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
              <section
                aria-label={t("workflows.creation.inputs.candidateFiles")}
                className="min-w-0 rounded-lg border border-border bg-muted/20 p-3 transition-colors hover:border-brand/50"
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault();
                  void readDroppedFiles(event).then((entries) => stageLocalEntries(entries));
                }}
              >
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="outline" onClick={() => openCloudPicker(null)}>
                    <Cloud />
                    {t("workflows.creation.inputs.chooseCloudDirectory")}
                  </Button>
                  <Button type="button" variant="outline" asChild>
                    <label>
                      <FileUp />
                      {t("workflows.creation.inputs.chooseLocalFile")}
                      <input
                        data-testid="workflow-choose-local-file"
                        type="file"
                        multiple
                        className="sr-only"
                        onChange={(event) => {
                          stageLocalFiles(event.target.files);
                          event.target.value = "";
                        }}
                      />
                    </label>
                  </Button>
                  <Button type="button" variant="outline" asChild>
                    <label>
                      <FolderOpen />
                      {t("workflows.creation.inputs.chooseLocalFolder")}
                      <input
                        data-testid="workflow-choose-local-folder"
                        ref={(element) => element?.setAttribute("webkitdirectory", "")}
                        type="file"
                        multiple
                        className="sr-only"
                        onChange={(event) => {
                          stageLocalFiles(event.target.files);
                          event.target.value = "";
                        }}
                      />
                    </label>
                  </Button>
                </div>
                <p className="mt-3 text-xs leading-5 text-muted-foreground">
                  {t("workflows.creation.inputs.matchHint")}
                </p>
                <div className="mt-3 space-y-3" data-testid="workflow-file-candidates">
                  {candidateTrees.length === 0 ? (
                    <EmptyMessage text={t("workflows.creation.inputs.noCandidates")} />
                  ) : (
                    candidateTrees.map((tree) => (
                      <div
                        key={tree.key}
                        className="overflow-hidden rounded-md border border-border bg-card"
                      >
                        <div className="flex items-center gap-2 border-b border-border bg-muted/30 px-2.5 py-2 text-xs font-medium">
                          {tree.source === "local" ? (
                            <FolderOpen
                              className="h-3.5 w-3.5 text-brand"
                              aria-label={t("workflows.creation.inputs.localSource")}
                            />
                          ) : (
                            <Cloud
                              className="h-3.5 w-3.5 text-brand"
                              aria-label={t("workflows.creation.inputs.cloudSource")}
                            />
                          )}
                          <span className="truncate font-mono">
                            {tree.label || t("workflows.creation.inputs.directoryRoot")}
                          </span>
                        </div>
                        <div className="py-1">
                          <CandidateTreeBranches
                            assignedIds={assignedIds}
                            depth={1}
                            nodes={tree.nodes}
                            onChoose={setSelectedFile}
                            onRemove={removeCandidate}
                          />
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </section>

              <section className="min-w-0 space-y-3" data-testid="workflow-file-requirements">
                {model.files.length === 0 ? (
                  <EmptyMessage text={t("workflows.creation.inputs.noFiles")} />
                ) : (
                  requirementGroups.map((group) => (
                    <article
                      key={group.nodeId}
                      className="overflow-hidden rounded-md border border-border bg-card"
                      data-testid={`workflow-file-node-${group.nodeId}`}
                    >
                      <header className="flex items-center justify-between gap-3 border-b border-border bg-muted/30 px-3 py-2.5">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold">{group.nodeName}</p>
                          <p className="truncate font-mono text-[11px] text-muted-foreground">
                            {group.nodeId}
                          </p>
                        </div>
                        <Badge variant="outline">{group.files.length}</Badge>
                      </header>
                      <div className="grid min-w-0 grid-cols-1 gap-3 p-3">
                        {group.files.map((requirement) => {
                          const assigned = bindings[requirement.key] ?? requirement.bound;
                          return (
                            <fieldset
                              key={requirement.key}
                              id={`workflow-file-${requirement.key}`}
                              tabIndex={-1}
                              aria-label={`${requirement.nodeName} / ${requirement.descriptor}`}
                              className="min-w-0 scroll-mt-40 rounded-md border border-border bg-background p-3 transition-colors focus-within:border-brand focus-visible:ring-2 focus-visible:ring-brand"
                              onDragOver={(event) => event.preventDefault()}
                              onDrop={(event) => {
                                event.preventDefault();
                                if (event.dataTransfer.files.length > 0) {
                                  void readDroppedFiles(event).then((entries) =>
                                    stageLocalEntries(entries, requirement.key),
                                  );
                                  return;
                                }
                                const id = event.dataTransfer.getData(
                                  "application/x-kq-workflow-file",
                                );
                                const file = candidates.find((item) => item.id === id);
                                if (file) bindFiles(requirement, [file]);
                              }}
                              data-testid={`workflow-file-requirement-${requirement.key}`}
                            >
                              <div className="flex items-start justify-between gap-3">
                                <div className="min-w-0">
                                  <p className="truncate text-sm font-semibold">
                                    {requirement.descriptor}
                                    {requirement.optional && (
                                      <span className="ml-2 font-normal text-muted-foreground">
                                        {t("workflows.creation.review.optional")}
                                      </span>
                                    )}
                                  </p>
                                  {requirement.description && (
                                    <p className="mt-1 text-sm text-muted-foreground [overflow-wrap:anywhere]">
                                      {requirement.description}
                                    </p>
                                  )}
                                  {requirement.expectedFileName ? (
                                    <p className="mt-1 font-mono text-[11px] text-muted-foreground">
                                      {t("workflows.creation.inputs.expectedFile", {
                                        name: requirement.expectedFileName,
                                      })}
                                    </p>
                                  ) : null}
                                </div>
                                <Badge variant="outline">
                                  {requirement.batch
                                    ? t("workflows.creation.inputs.fileBatch")
                                    : t("workflows.creation.inputs.singleFile")}
                                </Badge>
                              </div>
                              <div className="mt-2 flex flex-wrap items-start gap-2">
                                <div className="flex min-h-10 min-w-0 flex-1 basis-44 flex-col items-stretch justify-center gap-1.5 rounded-md border border-dashed border-input bg-card px-2 py-1.5">
                                  {assigned.length === 0 ? (
                                    <span className="block min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                                      {t("workflows.creation.inputs.dropHere")}
                                    </span>
                                  ) : (
                                    assigned.map((candidate) => (
                                      <span
                                        key={candidate.id}
                                        className="flex min-w-0 w-full items-center gap-1 rounded-md bg-brand-soft px-2 py-1 text-xs text-brand"
                                      >
                                        <span
                                          className="min-w-0 flex-1 [overflow-wrap:anywhere]"
                                          data-testid={`workflow-file-binding-name-${candidate.id}`}
                                        >
                                          {candidate.path}
                                        </span>
                                        <button
                                          type="button"
                                          aria-label={t("common.remove")}
                                          className="relative z-10 shrink-0"
                                          data-testid={`workflow-file-binding-remove-${candidate.id}`}
                                          onClick={() => {
                                            onBindingsChange({
                                              ...bindings,
                                              [requirement.key]: assigned.filter(
                                                (item) => item.id !== candidate.id,
                                              ),
                                            });
                                            onConfirmedChange(false);
                                          }}
                                        >
                                          <X className="h-3.5 w-3.5" />
                                        </button>
                                      </span>
                                    ))
                                  )}
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    className="h-10"
                                    asChild
                                  >
                                    <label>
                                      <FileUp />
                                      {t("workflows.creation.inputs.chooseLocalFile")}
                                      <input
                                        data-testid={`workflow-choose-local-file-${requirement.key}`}
                                        type="file"
                                        multiple={requirement.batch}
                                        className="sr-only"
                                        onChange={(event) => {
                                          stageLocalFiles(event.target.files, requirement.key);
                                          event.target.value = "";
                                        }}
                                      />
                                    </label>
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    className="h-10"
                                    asChild
                                  >
                                    <label>
                                      <FolderOpen />
                                      {t("workflows.creation.inputs.chooseLocalFolder")}
                                      <input
                                        data-testid={`workflow-choose-local-folder-${requirement.key}`}
                                        ref={(element) =>
                                          element?.setAttribute("webkitdirectory", "")
                                        }
                                        type="file"
                                        multiple
                                        className="sr-only"
                                        onChange={(event) => {
                                          stageLocalFiles(event.target.files, requirement.key);
                                          event.target.value = "";
                                        }}
                                      />
                                    </label>
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    className="h-10"
                                    onClick={() => openCloudPicker(requirement.key)}
                                  >
                                    <Cloud />
                                    {t("workflows.creation.inputs.chooseFromCloud")}
                                  </Button>
                                </div>
                              </div>
                            </fieldset>
                          );
                        })}
                      </div>
                    </article>
                  ))
                )}
              </section>
            </CardContent>
          </WorkflowPanel>
        )}

        <Dialog
          open={selectedFile !== null}
          onOpenChange={(open) => {
            if (!open) setSelectedFile(null);
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t("workflows.creation.inputs.chooseTarget")}</DialogTitle>
              <DialogDescription className="[overflow-wrap:anywhere]">
                {selectedFile?.path}
              </DialogDescription>
            </DialogHeader>
            <DialogBody className="space-y-2">
              {selectedFile &&
                model.files.map((requirement) => {
                  const assigned = bindings[requirement.key] ?? requirement.bound;
                  const selected = assigned.some((file) => file.id === selectedFile.id);
                  const replacing = !requirement.batch && assigned[0] && !selected;
                  return (
                    <Button
                      key={requirement.key}
                      variant="outline"
                      type="button"
                      className="h-auto w-full justify-between whitespace-normal px-3 py-2 text-left"
                      disabled={selected}
                      onClick={() => {
                        bindFiles(requirement, [selectedFile]);
                        setSelectedFile(null);
                      }}
                    >
                      <span className="min-w-0 [overflow-wrap:anywhere]">
                        {requirement.nodeName} / {requirement.descriptor}
                        {replacing && (
                          <span className="block text-sm font-normal text-muted-foreground">
                            {t("workflows.creation.inputs.replaces", { name: assigned[0]?.path })}
                          </span>
                        )}
                      </span>
                      {selected ? (
                        <CheckCircle2 aria-label={t("workflows.creation.inputs.assigned")} />
                      ) : (
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {t(
                            requirement.batch
                              ? "workflows.creation.inputs.fileBatch"
                              : "workflows.creation.inputs.singleFile",
                          )}
                        </span>
                      )}
                    </Button>
                  );
                })}
            </DialogBody>
          </DialogContent>
        </Dialog>
        <PathPickerSheet
          open={cloudPickerOpen}
          onOpenChange={setCloudPickerOpen}
          mode={cloudRequirementKey ? "file" : "directory"}
          locations={["cloud"]}
          title={t(
            cloudRequirementKey
              ? "workflows.creation.inputs.cloudFilePickerTitle"
              : "workflows.creation.inputs.cloudPickerTitle",
          )}
          description={t(
            cloudRequirementKey
              ? "workflows.creation.inputs.cloudFilePickerDescription"
              : "workflows.creation.inputs.cloudPickerDescription",
          )}
          onSelect={selectCloudFiles}
        />

        {uploadProgress ? <UploadOverlay progress={uploadProgress} /> : null}
      </div>
    );
  },
);

function DatasetInputPicker({
  onChange,
  validationQ,
  requirement,
  value,
}: {
  onChange: (value: WorkflowDatasetCandidate | null) => void;
  validationQ: DatasetValidation | undefined;
  requirement: WorkflowDatasetRequirement;
  value: WorkflowDatasetCandidate | null;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<DatasetOption>();
  const remembered =
    picked &&
    value &&
    picked.assetId === value.assetId &&
    picked.versionId === value.versionId &&
    picked.manifestDigest === value.manifestDigest
      ? picked
      : undefined;
  const scope = useDatasetScope();
  const optionsQ = useInfiniteQuery({
    queryKey: [
      "workflow-dataset-options",
      ...scope,
      requirement.key,
      requirement.usecaseVersionId,
      query,
    ],
    enabled: requirement.usecaseVersionId !== null,
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      if (!requirement.usecaseVersionId) throw new Error("Usecase version is not resolved");
      const params = new URLSearchParams({
        descriptor: requirement.descriptor,
        limit: "25",
        offset: String(pageParam),
        q: query.trim(),
      });
      return api.get<DatasetOptionsResp>(
        `/jobs/usecase/${requirement.usecaseVersionId}/dataset-options?${params.toString()}`,
      );
    },
    getNextPageParam: (lastPage) => {
      const nextOffset = lastPage.offset + lastPage.options.length;
      return nextOffset < lastPage.total ? nextOffset : undefined;
    },
    retry: false,
  });
  const requirements = optionsQ.data?.pages[0];
  const options = optionsQ.data?.pages.flatMap((page) => page.options) ?? [];
  const selected = value
    ? options.find((option) => sameWorkflowDatasetInput(option.input, value))
    : undefined;
  const selectionValid =
    value === null ||
    (validationQ?.isSuccess && !validationQ.isFetching && validationQ.data.valid === true);
  useSelectedDatasetLabel(selectionValid ? selected : undefined);
  const outsideSearch = Boolean(value && !selected && query.trim() && optionsQ.isSuccess);
  const displayedOptions =
    value && !selected
      ? [
          {
            assetId: value.assetId,
            assetKind: "",
            assetName:
              selectionValid && remembered
                ? remembered.assetName
                : selectionValid || validationQ?.isFetching
                  ? t("workflows.creation.inputs.datasetSelectedCurrent")
                  : t("workflows.creation.inputs.datasetSelectedUnavailable"),
            format: null,
            input: value,
            manifestDigest: value.manifestDigest,
            schemaUri: null,
            sizeBytes: null,
            tags: [],
            fileName: selectionValid ? remembered?.fileName : undefined,
            version: remembered?.version ?? value.versionId.slice(-8),
            versionId: value.versionId,
          },
          ...options.filter((option) => option.versionId !== value.versionId),
        ]
      : options;

  if (!requirement.usecaseVersionId) {
    return (
      <section
        className="space-y-2 rounded-lg border border-status-failed/40 bg-status-failed/10 p-3"
        data-testid={`workflow-dataset-unresolved-${requirement.key}`}
      >
        <p className="text-sm font-semibold">{requirement.descriptor}</p>
        <p className="text-xs text-status-failed" role="alert">
          {t("workflows.creation.inputs.datasetUsecaseUnresolved")}
        </p>
      </section>
    );
  }

  return (
    <section
      className="min-w-0 space-y-2 rounded-lg border border-border bg-muted/10 p-3"
      data-testid={`workflow-dataset-requirement-${requirement.key}`}
    >
      <div className="flex items-center justify-between gap-2">
        <p className="truncate text-sm font-semibold">{requirement.descriptor}</p>
        <Badge variant="outline">
          {requirement.optional
            ? t("workflows.creation.inputs.datasetOptional")
            : t("workflows.creation.inputs.datasetRequired")}
        </Badge>
      </div>
      <SearchInput
        aria-label={t("workflows.creation.inputs.datasetSearchPlaceholder")}
        data-testid={`workflow-dataset-search-${requirement.key}`}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={t("workflows.creation.inputs.datasetSearchPlaceholder")}
        value={query}
      />
      <div className="flex min-w-0 items-center gap-2">
        <ResourceSelectField
          searchable={false}
          resourceType="dataset-versions"
          wrapLabel
          className="min-w-0 flex-1"
          data-testid={`workflow-dataset-select-${requirement.key}`}
          disabled={optionsQ.isLoading || optionsQ.isError || displayedOptions.length === 0}
          onChange={(event) => {
            const option = options.find((candidate) => candidate.versionId === event.target.value);
            setPicked(option);
            onChange(option?.input ?? null);
          }}
          value={value?.versionId ?? ""}
        >
          <option value="">
            {optionsQ.isLoading
              ? t("workflows.creation.inputs.datasetLoading")
              : optionsQ.isError
                ? t("workflows.creation.inputs.datasetLoadFailed")
                : options.length === 0
                  ? t("workflows.creation.inputs.datasetEmpty")
                  : t("workflows.creation.inputs.datasetPlaceholder")}
          </option>
          {displayedOptions.map((option) => (
            <option
              key={option.versionId}
              value={option.versionId}
              title={option.assetId}
              hidden={outsideSearch && option.versionId === value?.versionId}
            >
              {outsideSearch && selectionValid && value?.versionId === option.versionId
                ? `${t(options.length ? "dataMarket.outsideResults" : "dataMarket.noMatchRetained")} · `
                : ""}
              {datasetLabel(option)}
            </option>
          ))}
        </ResourceSelectField>
        <Button
          aria-label={t("workflows.creation.inputs.refreshDatasets")}
          data-testid={`workflow-dataset-refresh-${requirement.key}`}
          disabled={value ? validationQ?.isFetching : optionsQ.isFetching}
          onClick={() => {
            if (!optionsQ.isFetching) void optionsQ.refetch();
            if (value !== null) void validationQ?.refetch();
          }}
          size="icon"
          type="button"
          variant="ghost"
        >
          <RefreshCw className={optionsQ.isFetching ? "animate-spin" : undefined} />
        </Button>
        {value ? (
          <Button
            aria-label={t("workflows.creation.inputs.clearDataset")}
            data-testid={`workflow-dataset-clear-${requirement.key}`}
            onClick={() => {
              onChange(null);
            }}
            size="icon"
            type="button"
            variant="ghost"
          >
            <X />
          </Button>
        ) : null}
      </div>
      {optionsQ.isError || validationQ?.isError ? (
        <p className="text-xs text-status-failed" role="alert">
          {errorMessage(optionsQ.error ?? validationQ?.error) ??
            t("workflows.creation.inputs.datasetLoadFailed")}
        </p>
      ) : null}
      {value && !selectionValid && !validationQ?.isFetching ? (
        <p className="text-xs text-status-failed" role="alert">
          {validationQ?.isError
            ? t("workflows.creation.inputs.datasetSelectionUnverified")
            : t("workflows.creation.inputs.datasetSelectionUnavailable")}
        </p>
      ) : null}
      {outsideSearch && selectionValid ? (
        <p role="status" className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {t("dataMarket.retainedSelection")}
        </p>
      ) : null}
      {!value && !optionsQ.isLoading && !optionsQ.isError && options.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t("workflows.creation.inputs.datasetEmptyHint")}
          {requirements?.acceptedFormats?.length ? (
            <span className="block">
              {t("jobs.usecase.requiredDatasetFormats", {
                formats: requirements.acceptedFormats.join(", "),
              })}
            </span>
          ) : null}
          {requirements?.allowUserPrivate === false && (
            <span className="block">{t("jobs.usecase.noPrivateDataset")}</span>
          )}
        </p>
      ) : null}
      {selected ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Badge variant="outline">{selected.assetKind}</Badge>
          {selected.format ? <Badge variant="outline">{selected.format}</Badge> : null}
          {selected.sizeBytes !== null ? <span>{fmtBytes(selected.sizeBytes)}</span> : null}
          {selected.tags.map((tag) => (
            <span key={tag}>#{tag}</span>
          ))}
        </div>
      ) : null}
      {optionsQ.hasNextPage ? (
        <Button
          data-testid={`workflow-dataset-load-more-${requirement.key}`}
          disabled={optionsQ.isFetchingNextPage}
          onClick={() => optionsQ.fetchNextPage()}
          size="sm"
          type="button"
          variant="outline"
        >
          {optionsQ.isFetchingNextPage ? <Loader2 className="animate-spin" /> : null}
          {t("workflows.creation.inputs.datasetLoadMore")}
        </Button>
      ) : null}
    </section>
  );
}

function CandidateTreeBranches({
  assignedIds,
  depth,
  nodes,
  onChoose,
  onRemove,
}: {
  assignedIds: Set<string>;
  depth: number;
  nodes: CandidateTreeNode[];
  onChoose: (candidate: WorkflowFileCandidate) => void;
  onRemove: (candidateId: string) => void;
}) {
  const { t } = useTranslation();
  return nodes.map((node) => {
    if (!node.name) {
      return node.files.map((candidate) => (
        <CandidateFileRow
          assigned={assignedIds.has(candidate.id)}
          candidate={candidate}
          key={candidate.id}
          onChoose={onChoose}
          onRemove={onRemove}
        />
      ));
    }
    return (
      <details key={node.path} className="group/tree" open={depth <= 3}>
        <summary
          className="flex cursor-pointer list-none items-center gap-2 px-2.5 py-2 text-xs font-medium hover:bg-muted/40"
          style={{ paddingLeft: `${Math.min(depth, 5) * 10}px` }}
        >
          <ChevronRight className="h-3.5 w-3.5 shrink-0 transition-transform duration-150 group-open/tree:rotate-90" />
          <FolderOpen className="h-3.5 w-3.5 shrink-0 text-brand" />
          <span className="min-w-0 flex-1 truncate" title={node.path}>
            {node.name}
          </span>
          <span className="text-[10px] text-muted-foreground">
            {t("workflows.creation.inputs.treeItems", {
              count: node.files.length + node.children.length,
            })}
          </span>
        </summary>
        <CandidateTreeBranches
          assignedIds={assignedIds}
          depth={depth + 1}
          nodes={node.children}
          onChoose={onChoose}
          onRemove={onRemove}
        />
        {node.files.map((candidate) => (
          <CandidateFileRow
            assigned={assignedIds.has(candidate.id)}
            candidate={candidate}
            depth={depth + 1}
            key={candidate.id}
            onChoose={onChoose}
            onRemove={onRemove}
          />
        ))}
      </details>
    );
  });
}

function CandidateFileRow({
  assigned,
  candidate,
  depth = 1,
  onChoose,
  onRemove,
}: {
  assigned: boolean;
  candidate: WorkflowFileCandidate;
  depth?: number;
  onChoose: (candidate: WorkflowFileCandidate) => void;
  onRemove: (candidateId: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      className="flex w-full items-center pr-2.5 transition-colors hover:bg-brand-soft/40"
      style={{ paddingLeft: `${Math.min(depth, 6) * 10 + 20}px` }}
    >
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => onChoose(candidate)}
        draggable
        onDragStart={(event) =>
          event.dataTransfer.setData("application/x-kq-workflow-file", candidate.id)
        }
        title={candidate.path}
        className="flex min-w-0 flex-1 items-center gap-2 py-2 text-left"
      >
        <GripVertical className="h-4 w-4 shrink-0 text-muted-foreground" />
        <FileIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{candidate.name}</span>
        <Badge variant={assigned ? "brand" : "outline"}>
          {assigned ? (
            <CheckCircle2
              className="size-3 shrink-0"
              aria-label={t("workflows.creation.inputs.assigned")}
            />
          ) : null}
          {candidate.source === "local"
            ? t("workflows.creation.inputs.localSource")
            : t("workflows.creation.inputs.cloudSource")}
          {" ("}
          {fmtBytes(candidate.size)})
        </Badge>
      </button>
      <Button
        type="button"
        size="icon"
        variant="ghost"
        className="h-7 w-7 shrink-0"
        aria-label={t("common.remove")}
        onClick={() => onRemove(candidate.id)}
      >
        <X className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
}

function UploadOverlay({ progress }: { progress: UploadProgress }) {
  const { t } = useTranslation();
  const percent = progress.total > 0 ? Math.round((progress.completed / progress.total) * 100) : 0;
  return (
    <Dialog open>
      <DialogContent
        role="alertdialog"
        dismissible={false}
        className="max-w-md gap-4 p-5 [&>button:disabled]:hidden"
        data-testid="workflow-upload-overlay"
      >
        <div className="flex items-start gap-3">
          <Loader2 className="mt-0.5 size-5 shrink-0 animate-spin text-brand" aria-hidden="true" />
          <div className="min-w-0">
            <DialogTitle>{t("workflows.creation.inputs.uploadingTitle")}</DialogTitle>
            <DialogDescription className="mt-1">
              {t("workflows.creation.inputs.uploadingDescription")}
            </DialogDescription>
          </div>
        </div>
        <div className="space-y-2">
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0 break-words [overflow-wrap:anywhere]">
              {progress.currentName}
            </span>
            <span className="shrink-0 font-mono text-xs text-muted-foreground">
              {progress.completed}/{progress.total} ({percent}%)
            </span>
          </div>
          <progress
            aria-label={t("workflows.creation.inputs.uploadingTitle")}
            max={progress.total || 1}
            value={progress.completed}
            className="kq-transfer-progress h-2 w-full text-brand"
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}

function EmptyMessage({ text }: { text: string }) {
  return (
    <div className="rounded-md border border-dashed border-border p-5 text-center text-sm text-muted-foreground">
      {text}
    </div>
  );
}
