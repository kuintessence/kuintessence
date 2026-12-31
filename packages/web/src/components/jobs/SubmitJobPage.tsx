import {
  isHpcScheduler,
  type JobDataInputs,
  type JobSubmit,
  schedulerLimitRejection,
} from "@kuintessence/shared/browser";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ChevronDown,
  Cpu,
  FilePlus2,
  FlaskConical,
  FolderOpen,
  ListChecks,
  Loader2,
  MemoryStick,
  Save,
  Send,
  Server,
  SlidersHorizontal,
  TerminalSquare,
  X,
} from "lucide-react";
import {
  type FormEvent,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useActiveOrganizationId } from "../../lib/active-organization";
import { api } from "../../lib/api-client";
import { getAuthState, subscribeAuthState } from "../../lib/auth";
import { formatVersion } from "../../lib/format";
import {
  clearJobSubmitDraft,
  jobSubmitDraftStorageKey,
  loadJobSubmitDraft,
  saveJobSubmitDraft,
  type UsecaseDraft,
} from "../../lib/job-submit-draft";
import { isLocalMode } from "../../lib/local-mode";
import {
  listAllNetDriveFiles,
  netDriveFilesKey,
  unavailableFileFields,
} from "../../lib/netdrive-client";
import { useOrganizationChangeGuard } from "../../lib/organization-change-guard";
import {
  buildSchedulingStrategy,
  type PlacementSelection,
  parseVisibleQueues,
  queueDisplayName,
  queueEligibility,
  queueTargetLabel,
  queueTargetMode,
} from "../../lib/queue-selection";
import { listUsecasePackages, type UsecasePackage } from "../../lib/software-client";
import { useJobSubmission } from "../../lib/use-job-submission";
import { useWorkspaceGuard } from "../../lib/use-workspace-guard";
import { jobSubmissionError, toUserFacingError } from "../../lib/user-facing-error";
import { DatasetLabels, DatasetReference } from "../data-market/dataset-reference";
import { type PathPickerSelection, PathPickerSheet } from "../files/PathPickerSheet";
import { fmtBytes } from "../files/path-picker-utils";
import { SchedulingOrganizationRequired } from "../SchedulingOrganization";
import { PlacementPreviewPanel } from "../scheduler";
import { softwareSummary } from "../software/spack-spec";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { FormField } from "../ui/form-field";
import { Input, Textarea } from "../ui/input";
import { NativeSelect } from "../ui/native-select";
import { ResourceSelectField } from "../ui/resource-select-field";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs";
import {
  CommandWorkdirDialog,
  type CommandWorkdirEntry,
  refreshWorkdirSources,
} from "./CommandWorkdirDialog";
import {
  CommandWorkdirPreviewTree,
  commandWorkdirBytes,
  commandWorkdirFolderCount,
} from "./CommandWorkdirPreviewTree";
import { asDatasetInput, DatasetInputPicker } from "./DatasetInputPicker";
import {
  datasetInputs,
  firstInvalidUsecaseInput,
  hasUnboundInputs,
  initialUsecaseInputs,
  isBatchFileSlot,
  isDomainUsecase,
  isStdinTextSlot,
  type UsecaseInputs,
  usecaseFieldId,
  usecaseInputCount,
  validTextInput,
  visibleInputSlots,
} from "./job-usecase-inputs";
import { type JobDetail, type JobReceipt, requestedResources } from "./types";
import { UsecasePickerDialog } from "./UsecasePickerDialog";

export interface SubmitJobPageProps {
  onClose: () => void;
  onBusyChange?: (busy: boolean) => void;
  initialSection?: "resources" | "summary";
  openUsecasePickerOnOpen?: boolean;
  requestedUsecaseId?: string;
  sourceJob?: JobDetail;
  onSubmitted?: (job: JobReceipt) => void;
}

type SubmitMode = "command" | "usecase";

const MAX_RESOURCE = 2_147_483_647;

function isResourceCount(value: number, min: number) {
  return Number.isInteger(value) && value >= min && value <= MAX_RESOURCE;
}

interface MaterializeResp {
  job: JobSubmit;
}

function queueSubmissionErrorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  return typeof error.code === "string" ? error.code : null;
}

function commandInputStaging(
  entries: CommandWorkdirEntry[],
): NonNullable<JobSubmit["inputStaging"]> {
  return entries.map((entry) => ({
    fileMetadataId: entry.fileMetadataId,
    stagePath: entry.stagePath.trim(),
  }));
}

export function SubmitJobPage(props: SubmitJobPageProps) {
  const organizationId = useActiveOrganizationId();
  const email = useSyncExternalStore(subscribeAuthState, () => getAuthState().email);
  const storageKey = jobSubmitDraftStorageKey({ email, organizationId });
  return (
    <DatasetLabels
      key={JSON.stringify([email, organizationId, props.requestedUsecaseId, props.sourceJob?.id])}
    >
      <SubmitJobForm {...props} storageKey={storageKey} activeOrganizationId={organizationId} />
    </DatasetLabels>
  );
}

function SubmitJobForm({
  onClose,
  onBusyChange,
  initialSection,
  openUsecasePickerOnOpen = false,
  requestedUsecaseId,
  sourceJob,
  onSubmitted,
  storageKey,
  activeOrganizationId,
}: SubmitJobPageProps & { storageKey: string | null; activeOrganizationId: string | null }) {
  const { t } = useTranslation();
  const local = isLocalMode();
  const [storedDraft] = useState(() => loadJobSubmitDraft(storageKey));
  const incoming = Boolean(requestedUsecaseId || sourceJob);
  const [confirmSeparate, setConfirmSeparate] = useState(Boolean(incoming && storedDraft));
  const draft = incoming ? null : storedDraft;
  // A standalone submission must never overwrite or clear the user's previous work.
  const draftStorageKey = sourceJob || (incoming && storedDraft) ? null : storageKey;
  const commandCopy = sourceJob && !sourceJob.usecasePackageId;
  const modeChosen = useRef(Boolean(draft || incoming || openUsecasePickerOnOpen));
  const [mode, setMode] = useState<SubmitMode>(
    local ? "command" : (draft?.mode ?? (commandCopy ? "command" : "usecase")),
  );
  const [name, setName] = useState(draft?.name ?? sourceJob?.name ?? "");
  const [command, setCommand] = useState(draft?.command ?? "");
  const sourceResources = sourceJob ? requestedResources(sourceJob) : undefined;
  const [cpuInput, setCpuInput] = useState(String(draft?.cpus ?? sourceResources?.cpus ?? 1));
  const [memoryInput, setMemoryInput] = useState(
    String(draft?.memMb ?? sourceResources?.memoryMb ?? 1024),
  );
  const [gpuInput, setGpuInput] = useState(String(draft?.gpus ?? sourceResources?.gpus ?? 0));
  const [nodeInput, setNodeInput] = useState(
    String(draft?.nodeCount ?? sourceJob?.schedulerLimits?.nodeCount ?? 1),
  );
  const [wallInput, setWallInput] = useState(
    String(draft?.wallTimeSec ?? sourceResources?.wallTimeSec ?? ""),
  );
  const cpus = Number(cpuInput);
  const gpus = Number(gpuInput);
  const nodeCount = Number(nodeInput);
  const wallTimeSec = wallInput ? Number(wallInput) : undefined;
  const memMb = Number(memoryInput);
  const validCpus = isResourceCount(cpus, 1);
  const minimumMemory = local ? 1 : 64;
  const validMemory = isResourceCount(memMb, minimumMemory);
  const validBasicResources = validCpus && validMemory;
  const [placementSelection, setPlacementSelection] = useState<PlacementSelection>(
    draft?.placementSelection ??
      (sourceJob?.queueId ? { mode: "named", queueId: sourceJob.queueId } : { mode: "auto" }),
  );
  const [recentQueueIds, setRecentQueueIds] = useState({
    default: placementSelection.mode === "default" ? placementSelection.queueId : "",
    named: placementSelection.mode === "named" ? placementSelection.queueId : "",
  });
  // Old drafts and failed jobs identify an explicit queue by ID. Resolve its current mode before submission.
  const [unresolvedQueueId, setUnresolvedQueueId] = useState<string | null>(
    draft?.legacyQueueId ?? sourceJob?.queueId ?? null,
  );
  const [invalidQueueId, setInvalidQueueId] = useState<string | null>(null);
  const [queueSubmitError, setQueueSubmitError] = useState<string | null>(null);
  const queueErrorRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (queueSubmitError) queueErrorRef.current?.focus();
  }, [queueSubmitError]);
  const [nativeSelection, setNativeSelection] = useState<{ queue: string; job: string } | null>(
    draft?.nativeProfileJobId && placementSelection.mode !== "auto"
      ? { queue: placementSelection.queueId, job: draft.nativeProfileJobId }
      : null,
  );
  const [busy, setBusy] = useState(false);
  const [previewStatus, setPreviewStatus] = useState<"checking" | "blocked" | null>(null);
  const submissionPending = useRef(false);
  const commandTab = useRef<HTMLButtonElement>(null);
  const usecaseButton = useRef<HTMLButtonElement>(null);
  const [usecasePickerOpen, setUsecasePickerOpen] = useState(false);
  const [selectedUsecaseId, setSelectedUsecaseId] = useState(
    requestedUsecaseId ?? sourceJob?.usecasePackageId ?? draft?.selectedUsecaseId ?? null,
  );
  const [selectedVersion, setSelectedVersion] = useState(
    sourceJob?.usecasePackageVersion ?? draft?.selectedUsecaseVersion,
  );
  const [otherUsecases, setOtherUsecases] = useState<UsecaseDraft[]>(draft?.otherUsecases ?? []);
  const [inputsReady, setInputsReady] = useState(Boolean(draft?.selectedUsecaseId));
  const [usecaseInputs, setUsecaseInputs] = useState<UsecaseInputs>(draft?.usecaseInputs ?? {});
  const [usecaseDataInputs, setUsecaseDataInputs] = useState<JobDataInputs>(
    draft?.usecaseDataInputs ?? sourceJob?.dataInputs ?? {},
  );
  const [usecaseDataInputValidity, setUsecaseDataInputValidity] = useState<Record<string, boolean>>(
    {},
  );
  const [pickerSlot, setPickerSlot] = useState<string | null>(null);
  const [commandWorkdirOpen, setCommandWorkdirOpen] = useState(false);
  const [commandWorkdirEntries, setCommandWorkdirEntries] = useState<CommandWorkdirEntry[]>(
    draft?.commandWorkdirEntries ?? [],
  );
  const [commandWorkdirFolders, setCommandWorkdirFolders] = useState<string[]>(
    draft?.commandWorkdirFolders ?? [],
  );
  const [commandDraftId] = useState(
    () => `draft-${Date.now()}-${Math.random().toString(16).slice(2)}`,
  );
  const queryClient = useQueryClient();
  const [draftAction, setDraftAction] = useState<"reset" | "discard" | null>(null);
  const draftCleared = useRef(false);
  const [edited, setEdited] = useState(false);
  const isCurrentView = useWorkspaceGuard();
  const sendJob = useJobSubmission(draftStorageKey);
  const [draftRestored, setDraftRestored] = useState(Boolean(draft));

  const resetForm = useCallback(() => {
    setEdited(false);
    modeChosen.current = false;
    setNativeSelection(null);
    setMode(local ? "command" : "usecase");
    setName("");
    setCommand("");
    setCpuInput("1");
    setMemoryInput("1024");
    setGpuInput("0");
    setNodeInput("1");
    setWallInput("");
    setPlacementSelection({ mode: "auto" });
    setRecentQueueIds({ default: "", named: "" });
    setUnresolvedQueueId(null);
    setInvalidQueueId(null);
    setQueueSubmitError(null);
    setSelectedUsecaseId(null);
    setSelectedVersion(undefined);
    setOtherUsecases([]);
    setInputsReady(false);
    setUsecaseInputs({});
    setUsecaseDataInputs({});
    setUsecaseDataInputValidity({});
    setPickerSlot(null);
    setCommandWorkdirEntries([]);
    setCommandWorkdirFolders([]);
  }, [local]);

  const usecasesQ = useQuery({
    enabled: !local,
    queryKey: ["software-usecases", activeOrganizationId, getAuthState().email],
    queryFn: () => listUsecasePackages({ orgId: activeOrganizationId ?? undefined }),
    retry: false,
  });
  const queuesQ = useQuery({
    enabled: !local,
    queryKey: ["queues-visible", activeOrganizationId, getAuthState().email],
    queryFn: async () => parseVisibleQueues(await api.get<unknown>("/queues/visible")),
    refetchInterval: (query) =>
      query.state.data?.length === 0 && !query.state.error ? 15_000 : false,
    retry: false,
  });
  const usecases = usecasesQ.data ?? [];
  const selectableUsecases = useMemo(() => usecases.filter(isDomainUsecase), [usecases]);
  const queues = queuesQ.data ?? [];
  const schedulingStrategy = useMemo(
    () => buildSchedulingStrategy(placementSelection),
    [placementSelection],
  );
  const selectedQueue =
    placementSelection.mode === "auto"
      ? null
      : (queues.find(
          (queue) =>
            queue.queueId === placementSelection.queueId &&
            queueTargetMode(queue) === placementSelection.mode,
        ) ?? null);
  const resources = useMemo<JobSubmit["resources"]>(
    () => ({
      cpus,
      memoryMb: memMb,
      ...(gpus > 0 ? { gpus } : {}),
      ...(wallTimeSec !== undefined ? { wallTimeSec } : {}),
      ...(nodeCount > 1 ? { schedulerLimits: { nodeCount } } : {}),
    }),
    [cpus, memMb, gpus, nodeCount, wallTimeSec],
  );
  const validGpus = gpuInput !== "" && isResourceCount(gpus, 0);
  const validNodeCount = isResourceCount(nodeCount, 1);
  const validWallTime = wallTimeSec === undefined || isResourceCount(wallTimeSec, 1);
  const validAdvancedResources = validGpus && validNodeCount && validWallTime;
  // With automatic placement, only the even split across nodes is known up front.
  const multiNodeError =
    nodeCount > 1 &&
    validAdvancedResources &&
    validBasicResources &&
    Boolean(
      selectedQueue
        ? schedulerLimitRejection(selectedQueue.schedulerType, resources)
        : cpus % nodeCount || memMb % nodeCount || gpus % nodeCount,
    );
  const validResources = validBasicResources && validAdvancedResources && !multiNodeError;
  const nodeCountError = multiNodeError
    ? t(
        selectedQueue && !isHpcScheduler(selectedQueue.schedulerType)
          ? "jobs.compose.unsupported"
          : "jobs.compose.divide",
      )
    : !validNodeCount
      ? t("jobs.compose.minInteger", { min: 1 })
      : undefined;
  const envQuery = useQuery({
    queryKey: [
      "queue-native-environment",
      activeOrganizationId,
      getAuthState().revision,
      selectedQueue?.queueId,
    ],
    enabled:
      mode === "command" &&
      isHpcScheduler(selectedQueue?.schedulerType) &&
      !selectedQueue?.federation,
    queryFn: () =>
      api.get<{ environment: { id: string; spec: string } | null }>(
        `/queues/${encodeURIComponent(selectedQueue?.queueId ?? "")}/native-environment`,
      ),
    retry: false,
  });
  const nativeJobId =
    nativeSelection?.queue === selectedQueue?.queueId ? nativeSelection?.job : undefined;
  const selectedQueueEligibility = selectedQueue ? queueEligibility(selectedQueue) : null;
  const explicitPlacementBlocked =
    placementSelection.mode !== "auto" &&
    (Boolean(invalidQueueId) ||
      Boolean(queuesQ.error) ||
      !selectedQueue ||
      selectedQueueEligibility?.state === "blocked");
  const defaultQueues = useMemo(
    () => queues.filter((queue) => queueTargetMode(queue) === "default"),
    [queues],
  );
  const namedQueues = useMemo(
    () => queues.filter((queue) => queueTargetMode(queue) === "named"),
    [queues],
  );
  const selectedUsecase =
    selectableUsecases.find(
      (pkg) =>
        pkg.id === selectedUsecaseId && (!selectedVersion || pkg.version === selectedVersion),
    ) ?? null;
  const unavailableUsecase = Boolean(
    selectedUsecaseId && !selectedUsecase && usecasesQ.isSuccess && !usecasesQ.isFetching,
  );
  const referencedFiles = useMemo(() => {
    if (mode === "command") {
      return commandWorkdirEntries.map((entry) => ({
        descriptor: entry.stagePath,
        id: entry.fileMetadataId,
      }));
    }
    return Object.entries(usecaseInputs).flatMap(([descriptor, value]) => {
      if (typeof value === "string") return [];
      return (Array.isArray(value) ? value : [value]).map((file) => ({
        descriptor,
        id: file.fileMetadataId,
      }));
    });
  }, [commandWorkdirEntries, mode, usecaseInputs]);
  const fileAccess = useQuery({
    queryKey: netDriveFilesKey(activeOrganizationId),
    staleTime: 0,
    queryFn: listAllNetDriveFiles,
    enabled: referencedFiles.length > 0 && (mode === "command" || Boolean(selectedUsecase)),
    retry: false,
    refetchOnMount: "always",
  });
  const invalidFileSlots = useMemo(
    () => unavailableFileFields(referencedFiles, fileAccess.data?.data.files ?? []),
    [fileAccess.data, referencedFiles],
  );
  const filesVerified =
    !referencedFiles.length || (fileAccess.isSuccess && invalidFileSlots.size === 0);
  const usecaseAutoNames = useMemo(
    () => new Set(usecases.map((pkg) => `${pkg.name}-run`)),
    [usecases],
  );
  const unboundInputs = selectedUsecase && hasUnboundInputs(selectedUsecase);
  const invalidUsecaseInput = selectedUsecase
    ? firstInvalidUsecaseInput(
        selectedUsecase,
        usecaseInputs,
        usecaseDataInputs,
        usecaseDataInputValidity,
      )
    : undefined;
  const usecaseInputsValid =
    !!selectedUsecase && !unboundInputs && invalidUsecaseInput === undefined;
  const canSubmitCommand = mode === "command" && filesVerified && !!name.trim() && !!command.trim();
  const canSubmitUsecase =
    mode === "usecase" &&
    inputsReady &&
    filesVerified &&
    usecasesQ.isSuccess &&
    !usecasesQ.isFetching &&
    !!name.trim() &&
    usecaseInputsValid;
  const organizationRequired = useContext(SchedulingOrganizationRequired);
  const canPreview =
    !organizationRequired &&
    validResources &&
    (mode === "command" ? canSubmitCommand : canSubmitUsecase) &&
    !explicitPlacementBlocked;
  const commandWorkdirSize = commandWorkdirBytes(commandWorkdirEntries);
  const commandWorkdirFolderTotal = commandWorkdirFolderCount(commandWorkdirFolders);

  useEffect(() => {
    if (!local && openUsecasePickerOnOpen) {
      setMode("usecase");
      setUsecasePickerOpen(true);
    }
  }, [openUsecasePickerOnOpen, local]);

  useEffect(() => {
    if (!usecasesQ.isSuccess || usecasesQ.isFetching) return;
    const initial = selectedUsecaseId
      ? selectedUsecase
      : (selectableUsecases.find((pkg) => pkg.spec.softwareRef) ?? selectableUsecases[0]);
    if (!initial) {
      if (!modeChosen.current) setMode("command");
      return;
    }
    if (!selectedUsecaseId) setSelectedUsecaseId(initial.id);
    if (!selectedVersion) setSelectedVersion(initial.version);
    if (inputsReady) return;
    const previousInputs =
      initial.id === sourceJob?.usecasePackageId ? (sourceJob.usecaseInputs ?? null) : undefined;
    setUsecaseInputs(initialUsecaseInputs(initial, previousInputs));
    setName((current) => current || (mode === "usecase" ? `${initial.name}-run` : ""));
    setInputsReady(true);
  }, [
    inputsReady,
    selectedUsecase,
    selectedUsecaseId,
    selectedVersion,
    selectableUsecases,
    sourceJob,
    mode,
    usecasesQ.isSuccess,
    usecasesQ.isFetching,
  ]);

  function selectMode(next: SubmitMode) {
    modeChosen.current = true;
    setMode(next);
  }

  function selectUsecase(next: UsecasePackage) {
    setEdited(true);
    if (next.id === selectedUsecase?.id && next.version === selectedUsecase.version) return;
    const saved = otherUsecases.find(
      (item) => item.id === next.id && item.version === next.version,
    );
    const remaining = otherUsecases.filter((item) => item !== saved);
    if (selectedUsecaseId && selectedVersion && inputsReady) {
      remaining.push({
        id: selectedUsecaseId,
        version: selectedVersion,
        inputs: usecaseInputs,
        dataInputs: usecaseDataInputs,
      });
    }
    setOtherUsecases(remaining);
    setSelectedUsecaseId(next.id);
    setSelectedVersion(next.version);
    setName((current) =>
      !current.trim() || usecaseAutoNames.has(current) ? `${next.name}-run` : current,
    );
    setUsecaseInputs(saved?.inputs ?? initialUsecaseInputs(next));
    setUsecaseDataInputs(saved?.dataInputs ?? {});
    setUsecaseDataInputValidity({});
    setInputsReady(true);
    setPickerSlot(null);
  }

  useEffect(() => {
    if (queuesQ.isLoading || queuesQ.error) return;
    if (unresolvedQueueId) {
      const queue = queues.find((item) => item.queueId === unresolvedQueueId);
      const targetMode = queue ? queueTargetMode(queue) : null;
      if (queue && targetMode) {
        setPlacementSelection({ mode: targetMode, queueId: queue.queueId });
        setRecentQueueIds((current) => ({ ...current, [targetMode]: queue.queueId }));
        setInvalidQueueId(null);
      } else {
        setPlacementSelection({ mode: "named", queueId: unresolvedQueueId });
        setInvalidQueueId(unresolvedQueueId);
      }
      setUnresolvedQueueId(null);
      return;
    }
    if (placementSelection.mode === "auto" || !placementSelection.queueId) return;
    const queue = queues.find(
      (item) =>
        item.queueId === placementSelection.queueId &&
        queueTargetMode(item) === placementSelection.mode,
    );
    setInvalidQueueId(queue ? null : placementSelection.queueId);
  }, [unresolvedQueueId, placementSelection, queues, queuesQ.error, queuesQ.isLoading]);

  const emptyDraft =
    !name.trim() &&
    !command.trim() &&
    !selectedUsecaseId &&
    !otherUsecases.length &&
    !commandWorkdirEntries.length &&
    !commandWorkdirFolders.length &&
    placementSelection.mode === "auto" &&
    !unresolvedQueueId &&
    !nativeJobId &&
    cpuInput === "1" &&
    memoryInput === "1024" &&
    gpuInput === "0" &&
    nodeInput === "1" &&
    !wallInput;

  useOrganizationChangeGuard(
    () => edited && !emptyDraft,
    () => busy,
  );

  const saveDraft = useCallback(() => {
    if (
      busy ||
      !draftStorageKey ||
      draftCleared.current ||
      (mode === "usecase" && selectedUsecaseId && !inputsReady)
    )
      return false;
    if (emptyDraft) {
      clearJobSubmitDraft(draftStorageKey);
      return false;
    }
    return saveJobSubmitDraft(draftStorageKey, {
      mode,
      name,
      command,
      cpus: cpuInput,
      memMb: memoryInput,
      gpus: gpuInput,
      nodeCount: nodeInput,
      wallTimeSec: wallInput,
      placementSelection,
      nativeProfileJobId: nativeJobId,
      selectedUsecaseId,
      selectedUsecaseVersion: selectedVersion,
      otherUsecases,
      usecaseInputs,
      usecaseDataInputs,
      commandWorkdirEntries,
      commandWorkdirFolders,
    });
  }, [
    busy,
    emptyDraft,
    command,
    commandWorkdirEntries,
    commandWorkdirFolders,
    cpuInput,
    draftStorageKey,
    inputsReady,
    selectedVersion,
    otherUsecases,
    memoryInput,
    mode,
    name,
    gpuInput,
    nodeInput,
    wallInput,
    placementSelection,
    nativeJobId,
    selectedUsecaseId,
    usecaseDataInputs,
    usecaseInputs,
  ]);

  useEffect(() => {
    if (edited) saveDraft();
  }, [edited, saveDraft]);

  const getCommandJobSpec = useCallback((): JobSubmit | null => {
    if (!name.trim() || !command.trim()) return null;
    const inputStaging = commandInputStaging(commandWorkdirEntries);
    return {
      name: name.trim(),
      command,
      resources,
      ...(nativeJobId ? { nativeProfileJobId: nativeJobId } : {}),
      ...(inputStaging.length > 0 ? { inputStaging } : {}),
      ...(schedulingStrategy ? { schedulingStrategy } : {}),
    };
  }, [name, command, commandWorkdirEntries, resources, schedulingStrategy, nativeJobId]);

  const usecasePayload = useCallback(() => {
    if (!selectedUsecase || !name.trim() || !usecaseInputsValid) {
      return null;
    }
    const dataInputs: JobDataInputs = {};
    for (const { descriptor } of datasetInputs(selectedUsecase)) {
      const input = usecaseDataInputs[descriptor];
      if (input && usecaseDataInputValidity[descriptor]) dataInputs[descriptor] = input;
    }
    return {
      name: name.trim(),
      usecasePackageId: selectedUsecase.id,
      inputs: Object.fromEntries(
        visibleInputSlots(selectedUsecase).map((slot) => [
          slot.descriptor,
          usecaseInputs[slot.descriptor] ?? "",
        ]),
      ),
      ...(Object.keys(dataInputs).length > 0 ? { dataInputs } : {}),
      resources,
      ...(schedulingStrategy ? { schedulingStrategy } : {}),
    };
  }, [
    resources,
    name,
    schedulingStrategy,
    selectedUsecase,
    usecaseDataInputs,
    usecaseDataInputValidity,
    usecaseInputs,
    usecaseInputsValid,
  ]);

  const refreshFiles = fileAccess.refetch;
  const verifyCurrentFiles = useCallback(async () => {
    if (!referencedFiles.length) return true;
    const latest = await refreshFiles();
    if (!isCurrentView()) return false;
    if (!latest.isSuccess) {
      toast.error(t("jobs.commandWorkdir.cloudLoadFailed"));
      return false;
    }
    const missing = unavailableFileFields(referencedFiles, latest.data.data.files);
    if (!missing.size) return true;
    toast.error(t("jobs.invalidFiles", { fields: [...missing].join(", ") }));
    return false;
  }, [referencedFiles, refreshFiles, isCurrentView, t]);

  const getJobSpec = useCallback(async (): Promise<JobSubmit | null> => {
    if (!(await verifyCurrentFiles())) return null;
    if (mode === "command") return getCommandJobSpec();
    const payload = usecasePayload();
    if (!payload) return null;
    const materialized = await api.post<MaterializeResp>("/jobs/usecase/materialize", payload);
    return isCurrentView() ? materialized.job : null;
  }, [getCommandJobSpec, isCurrentView, mode, usecasePayload, verifyCurrentFiles]);

  function setTextInput(descriptor: string, value: string) {
    setUsecaseInputs((current) => ({ ...current, [descriptor]: value }));
  }

  function removeFileInput(descriptor: string, fileMetadataId?: string) {
    setEdited(true);
    setUsecaseInputs((current) => {
      const value = current[descriptor];
      if (!Array.isArray(value)) {
        const next = { ...current };
        delete next[descriptor];
        return next;
      }
      return {
        ...current,
        [descriptor]: value.filter((file) => file.fileMetadataId !== fileMetadataId),
      };
    });
  }

  function applyFileSelection(selection: PathPickerSelection) {
    if (!pickerSlot || !selectedUsecase || !selection.id) {
      toast.error(
        t("jobs.usecase.fileSelectionInvalid", { defaultValue: "Choose a NetDrive file" }),
      );
      return;
    }
    setEdited(true);
    const nextFile = {
      fileMetadataId: selection.id,
      fileMetadataName: selection.name ?? selection.path.split("/").pop() ?? selection.path,
    };
    if (isBatchFileSlot(selectedUsecase, pickerSlot)) {
      setUsecaseInputs((current) => {
        const existing = current[pickerSlot];
        const files = Array.isArray(existing) ? existing : [];
        if (files.some((file) => file.fileMetadataId === nextFile.fileMetadataId)) return current;
        return { ...current, [pickerSlot]: [...files, nextFile] };
      });
    } else {
      setUsecaseInputs((current) => ({ ...current, [pickerSlot]: nextFile }));
    }
    setPickerSlot(null);
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (
      organizationRequired ||
      submissionPending.current ||
      previewStatus ||
      !validResources ||
      !filesVerified
    )
      return;
    if (!name.trim()) {
      toast.error(t("jobs.nameRequired"));
      return;
    }
    if (mode === "usecase" && !canSubmitUsecase) {
      toast.error(t("jobs.usecase.inputRequired", { defaultValue: "Complete required inputs" }));
      return;
    }
    if (mode === "command" && nativeJobId && nativeJobId !== envQuery.data?.environment?.id) {
      setQueueSubmitError(t("cp.modules.changed"));
      return;
    }
    if (explicitPlacementBlocked) {
      setQueueSubmitError(
        t("jobs.queueSelectionInvalid", {
          defaultValue: "Choose an available queue target or switch to Auto placement.",
        }),
      );
      return;
    }
    setQueueSubmitError(null);
    submissionPending.current = true;
    onBusyChange?.(true);
    setBusy(true);
    const receipt = { id: `submit-job-${draftStorageKey ?? "local"}` };
    try {
      const payload = mode === "usecase" ? usecasePayload() : getCommandJobSpec();
      if (!payload) {
        toast.error(t("jobs.submitFailed"));
        return;
      }
      if (!(await verifyCurrentFiles())) return;
      const r = await sendJob<JobReceipt>(mode === "usecase" ? "/jobs/usecase" : "/jobs", payload);
      if (!isCurrentView()) return;
      if (!r) {
        toast.error(t("jobs.submitFailed"));
        return;
      }
      queryClient.invalidateQueries({ queryKey: ["jobs-list"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      draftCleared.current = true;
      clearJobSubmitDraft(draftStorageKey);
      onBusyChange?.(false);
      if (onSubmitted) {
        onSubmitted(r);
      } else {
        toast.success(t("jobs.submitted", { name: r.name, id: r.id.slice(0, 8) }), receipt);
        onClose();
      }
    } catch (err) {
      if (!isCurrentView()) return;
      const code = queueSubmissionErrorCode(err);
      if (code === "QUEUE_UNAVAILABLE") {
        setQueueSubmitError(
          t("jobs.queueUnavailable", {
            defaultValue:
              "This queue target is no longer available. Choose another target or Auto placement.",
          }),
        );
      } else if (code === "QUEUE_INVENTORY_UNAVAILABLE") {
        setQueueSubmitError(
          t("jobs.queueInventoryUnavailable", {
            defaultValue: "Queue observation is temporarily unavailable. Retry after it recovers.",
          }),
        );
      } else {
        toast.error(jobSubmissionError(err, t("jobs.submitFailed")), {
          ...receipt,
          duration: 10000,
        });
      }
    } finally {
      submissionPending.current = false;
      if (isCurrentView() && !draftCleared.current) {
        onBusyChange?.(false);
        setBusy(false);
      }
    }
  }

  const pageTitle = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (confirmSeparate || openUsecasePickerOnOpen) return;
    if (!initialSection) {
      pageTitle.current?.focus({ preventScroll: true });
      return;
    }
    const frame = requestAnimationFrame(() => {
      const id = initialSection === "resources" ? "job-resources-title" : "job-summary-heading";
      const heading = document.getElementById(id);
      heading?.focus({ preventScroll: true });
      heading?.scrollIntoView({ block: "center", inline: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [confirmSeparate, openUsecasePickerOnOpen, initialSection]);

  if (confirmSeparate && storedDraft) {
    return (
      <Dialog
        open
        onOpenChange={(next) => {
          if (!next) onClose();
        }}
      >
        <DialogContent className="max-w-md" data-testid="submit-job-draft-conflict">
          <DialogHeader>
            <DialogTitle>{t("jobs.separateDraft.title")}</DialogTitle>
            <DialogDescription className="mt-2 text-sm [overflow-wrap:anywhere]">
              {t("jobs.separateDraft.description", {
                name: storedDraft.name || t("jobs.submitJobTitle"),
              })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button onClick={() => setConfirmSeparate(false)}>
              {t("jobs.separateDraft.start")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  const noUsecases = usecasesQ.isSuccess && selectableUsecases.length === 0 && !selectedUsecase;
  const fileAccessNotice = !filesVerified ? (
    <div
      role="status"
      className="mt-2 flex flex-wrap items-center gap-2 text-sm [overflow-wrap:anywhere] fluent:col-span-full"
    >
      {fileAccess.isFetching
        ? t("jobs.checkingFiles")
        : fileAccess.isError
          ? t("jobs.commandWorkdir.cloudLoadFailed")
          : t("jobs.invalidFiles", {
              fields: [...invalidFileSlots].join(", "),
            })}
      {!fileAccess.isFetching && (
        <Button type="button" variant="outline" size="sm" onClick={() => void fileAccess.refetch()}>
          {t("common.retry")}
        </Button>
      )}
    </div>
  ) : null;

  function previewPrompt() {
    if (organizationRequired) return { message: t("workspace.chooseSchedulingOrganization") };
    if (mode === "usecase" && usecasesQ.isError) {
      return { message: t("software.unreachable"), target: "submit-job-usecase-retry" };
    }
    if (mode === "usecase" && usecasesQ.isFetching) return { message: t("common.loading") };
    if (mode === "usecase" && !selectedUsecase) {
      return {
        message: t(noUsecases ? "jobs.compose.noUsecases" : "jobs.compose.choose"),
        target: "submit-job-usecase-open",
      };
    }
    if (!name.trim()) {
      return {
        message: t(
          mode === "command" && !command.trim()
            ? "jobs.compose.missingNameAndCommand"
            : "jobs.compose.missingName",
        ),
        target: "submit-job-name-input",
      };
    }
    if (mode === "command" && !command.trim()) {
      return { message: t("jobs.compose.missingCommand"), target: "submit-job-command-input" };
    }
    if (!filesVerified) {
      if (fileAccess.isFetching) return { message: t("jobs.checkingFiles") };
      const [firstInvalid] = invalidFileSlots;
      return {
        message: t("jobs.compose.checkFiles"),
        target:
          mode === "command"
            ? "submit-command-workdir-open"
            : firstInvalid && usecaseFieldId(firstInvalid),
      };
    }
    if (mode === "usecase" && inputsReady) {
      if (unboundInputs)
        return { message: t("jobs.compose.choose"), target: "submit-job-usecase-open" };
      if (invalidUsecaseInput !== undefined) {
        return {
          message: t("jobs.compose.checkField", { field: invalidUsecaseInput }),
          target: usecaseFieldId(invalidUsecaseInput),
        };
      }
    }
    if (!validResources) {
      const fields = [
        { valid: validCpus, id: "submit-job-cpus-input", label: t("jobs.cpusLabel") },
        { valid: validMemory, id: "submit-job-memory-input", label: t("jobs.memoryLabel") },
        { valid: validGpus, id: "job-gpus", label: t("jobs.compose.gpus") },
        { valid: !nodeCountError, id: "job-nodes", label: t("jobs.compose.nodes") },
        { valid: validWallTime, id: "job-wall-time", label: t("jobs.compose.wallTime") },
      ];
      const invalid = fields.find((field) => !field.valid);
      if (invalid)
        return {
          message: t("jobs.compose.checkField", { field: invalid.label }),
          target: invalid.id,
        };
    }
    if (explicitPlacementBlocked)
      return { message: t("jobs.queueSelectionInvalid"), target: "submit-job-queue-options" };
    return { message: t("jobs.usecase.inputRequired") };
  }

  const prompt = canPreview ? null : previewPrompt();
  let submitLabel = sourceJob ? t("jobs.reuse.submit") : t("jobs.submitJobTitle");
  if (busy) {
    submitLabel = t("jobs.importJson.submitting");
  } else if (previewStatus === "checking") {
    submitLabel = t("jobs.compose.checking");
  } else if (previewStatus === "blocked") {
    submitLabel = t("jobs.compose.checkFailed");
  }

  function focusPromptTarget() {
    if (!prompt?.target) return;
    const field = document.getElementById(prompt.target);
    if (!field) return;
    const advanced = field.closest("details");
    if (advanced) advanced.open = true;
    field.focus({ preventScroll: true });
    field.scrollIntoView({ block: "center" });
  }

  const modeLabel = mode === "command" ? t("jobs.commandMode") : t("jobs.usecase.mode");
  const ModeIcon = mode === "command" ? TerminalSquare : FlaskConical;
  const placementLabel = local
    ? t("jobs.queueSchedulerDefault")
    : placementSelection.mode === "auto"
      ? t("jobs.queueAuto")
      : placementSelection.mode === "default"
        ? t("jobs.queueSchedulerDefault")
        : t("jobs.queueNamed");

  return (
    <div className="kq-job-page" data-testid="submit-job-page">
      <button
        type="button"
        className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-brand hover:underline"
        disabled={busy}
        onClick={onClose}
      >
        <ArrowLeft size={16} aria-hidden />
        {t(sourceJob ? "common.back" : "jobs.compose.back")}
      </button>
      <header className="kq-job-header">
        <h1
          ref={pageTitle}
          tabIndex={-1}
          className="kq-page-title font-semibold tracking-tight outline-none"
        >
          {t("jobs.compose.title")}
        </h1>
        <div className="kq-job-actions">
          {draftStorageKey ? (
            <Button
              type="button"
              variant="outline"
              disabled={busy || emptyDraft || (!edited && !draftRestored && !incoming)}
              data-testid="submit-job-save"
              onClick={() => {
                if (saveDraft()) {
                  toast.success(t("jobs.compose.saved"));
                } else {
                  toast.error(t("jobs.compose.saveFailed"));
                }
              }}
            >
              <Save aria-hidden />
              {t("jobs.compose.save")}
            </Button>
          ) : (
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              {t("common.cancel")}
            </Button>
          )}
          <Button
            type="submit"
            form="submit-job-form"
            disabled={busy || !canPreview || previewStatus !== null}
            aria-busy={busy || previewStatus === "checking"}
            data-testid="submit-job-confirm"
          >
            {busy || previewStatus === "checking" ? (
              <Loader2 aria-hidden className="animate-spin" />
            ) : previewStatus === null ? (
              <Send aria-hidden />
            ) : null}
            {submitLabel}
          </Button>
        </div>
      </header>
      <form
        id="submit-job-form"
        onChangeCapture={() => setEdited(true)}
        onKeyDown={(event) => {
          // Only an explicit submit should start a job. Keep Enter for pickers and multiline commands.
          const field = event.target;
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          if (
            field instanceof HTMLInputElement &&
            field.getAttribute("role") !== "combobox" &&
            (field.type === "text" || field.type === "number")
          ) {
            event.preventDefault();
          }
        }}
        onSubmit={onSubmit}
        inert={busy}
        className="kq-job-layout"
      >
        <div className="kq-job-editor">
          {sourceJob ? (
            <div
              className="space-y-1 border-l-2 border-brand px-3 py-2 text-sm"
              data-testid="submit-job-source"
            >
              <p className="font-medium tabular-nums [overflow-wrap:anywhere]">
                {t("jobs.reuse.original", {
                  name: sourceJob.name,
                  cpus: sourceResources?.cpus ?? "—",
                  memory: sourceResources?.memoryMb ?? "—",
                })}
              </p>
              <p className="text-pretty text-muted-foreground">
                {t(commandCopy ? "jobs.reuse.commandHint" : "jobs.reuse.hint")}
              </p>
            </div>
          ) : null}
          {incoming && storedDraft ? (
            <p className="text-sm text-muted-foreground">{t("jobs.separateDraft.retained")}</p>
          ) : null}
          {draftRestored ? (
            <div
              className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3 text-sm text-muted-foreground"
              data-testid="submit-job-draft-restored"
            >
              <span>
                {t("jobs.draftRestored", {
                  defaultValue: "Your unsent job draft has been restored for this organization.",
                })}
              </span>
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setDraftAction("reset")}
                >
                  {t("jobs.resetDraft", { defaultValue: "Clear form" })}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setDraftAction("discard")}
                >
                  {t("jobs.discardDraft", { defaultValue: "Discard and close" })}
                </Button>
              </div>
            </div>
          ) : null}
          <Tabs value={mode} onValueChange={(value) => selectMode(value as SubmitMode)}>
            {!local && (
              <TabsList data-testid="submit-job-mode-tabs">
                <TabsTrigger
                  value="usecase"
                  onClick={() => selectMode("usecase")}
                  data-testid="submit-mode-usecase"
                >
                  <FlaskConical />
                  {t("jobs.usecase.mode", { defaultValue: "Usecase" })}
                </TabsTrigger>
                <TabsTrigger
                  ref={commandTab}
                  value="command"
                  onClick={() => selectMode("command")}
                  data-testid="submit-mode-command"
                >
                  <TerminalSquare />
                  {t("jobs.commandMode", { defaultValue: "Command" })}
                </TabsTrigger>
              </TabsList>
            )}
            <div className="kq-form-field mt-5">
              <label
                htmlFor="submit-job-name-input"
                className="text-xs font-medium uppercase text-muted-foreground"
              >
                {t("jobs.compose.name")}
              </label>
              <Input
                id="submit-job-name-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("jobs.namePlaceholder")}
                data-testid="submit-job-name"
                maxLength={255}
                required
              />
            </div>
            <TabsContent value="usecase" className="space-y-4 pt-3">
              {unavailableUsecase ? (
                <p
                  role="alert"
                  className="text-sm text-status-failed"
                  data-testid="submit-usecase-unavailable"
                >
                  {t("jobs.usecaseUnavailable")}
                </p>
              ) : null}
              <div className="space-y-3">
                <section
                  className="border-border p-3 fluent:px-0 fluent:py-1"
                  aria-label={t("jobs.usecase.selected", { defaultValue: "Selected usecase" })}
                >
                  <div className="kq-usecase-summary grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
                    <div className="min-w-0">
                      <div className="text-xs font-medium uppercase text-muted-foreground">
                        {selectedUsecase ? t("jobs.usecase.selected") : t("jobs.usecase.mode")}
                      </div>
                      {selectedUsecase ? (
                        <div className="mt-1 min-w-0">
                          <div className="truncate text-sm font-semibold fluent:whitespace-normal fluent:text-base fluent:[overflow-wrap:anywhere]">
                            {selectedUsecase.name}
                          </div>
                          <div className="truncate font-mono text-[11px] fluent:text-xs text-muted-foreground">
                            {softwareSummary(selectedUsecase)}
                          </div>
                        </div>
                      ) : (
                        <p className="mt-1 text-sm text-muted-foreground">
                          {usecasesQ.isLoading
                            ? t("common.loading")
                            : usecasesQ.error
                              ? t("software.unreachable")
                              : noUsecases
                                ? t("jobs.compose.noUsecases")
                                : t("jobs.usecase.empty", {
                                    defaultValue: "No usecase selected",
                                  })}
                        </p>
                      )}
                    </div>
                    <div className="flex min-w-0 flex-wrap items-center gap-2 sm:justify-end fluent:contents">
                      {selectedUsecase ? (
                        <div className="contents fluent:col-span-full fluent:flex fluent:flex-wrap fluent:gap-2">
                          <Badge variant="brand">{selectedUsecase.spec.software.kind}</Badge>
                          <Badge variant="outline">{formatVersion(selectedUsecase.version)}</Badge>
                          <Badge variant="outline">
                            {t("jobs.usecase.inputCount", {
                              count: usecaseInputCount(selectedUsecase),
                              defaultValue: "{{count}} inputs",
                            })}
                          </Badge>
                          <Badge variant="outline">
                            {t("jobs.usecase.outputCount", {
                              count: selectedUsecase.spec.filesomeOutputs?.length ?? 0,
                              defaultValue: "{{count}} outputs",
                            })}
                          </Badge>
                        </div>
                      ) : null}
                      {usecasesQ.isError ? (
                        <Button
                          type="button"
                          variant="outline"
                          className="w-full sm:w-auto fluent:sm:col-start-2 fluent:sm:row-start-1"
                          id="submit-job-usecase-retry"
                          disabled={usecasesQ.isFetching}
                          onClick={() => void usecasesQ.refetch()}
                        >
                          {t("common.retry")}
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          variant="outline"
                          className="w-full sm:w-auto fluent:sm:col-start-2 fluent:sm:row-start-1"
                          onClick={() => {
                            if (noUsecases) {
                              selectMode("command");
                              commandTab.current?.focus();
                            } else {
                              setUsecasePickerOpen(true);
                            }
                          }}
                          id="submit-job-usecase-open"
                          ref={usecaseButton}
                          data-testid="submit-usecase-picker-open"
                        >
                          {noUsecases ? <TerminalSquare /> : <SlidersHorizontal />}
                          {noUsecases
                            ? t("jobs.commandMode")
                            : selectedUsecase
                              ? t("jobs.usecase.changeUsecase", {
                                  defaultValue: "Change usecase",
                                })
                              : t("jobs.usecase.chooseUsecase", {
                                  defaultValue: "Choose usecase",
                                })}
                        </Button>
                      )}
                    </div>
                  </div>
                  {selectedUsecase?.description ? (
                    <p className="kq-prose mt-2 text-sm text-muted-foreground">
                      {selectedUsecase.description}
                    </p>
                  ) : null}
                  {selectedUsecase && inputsReady ? (
                    <div className="mt-4 grid gap-3 border-t border-border pt-4 fluent:sm:grid-cols-2">
                      {fileAccessNotice}
                      {visibleInputSlots(selectedUsecase).map((slot) => {
                        const value = usecaseInputs[slot.descriptor];
                        const batch = isBatchFileSlot(selectedUsecase, slot.descriptor);
                        const fieldId = usecaseFieldId(slot.descriptor);
                        const contract = selectedUsecase.spec.inputs?.find(
                          (input) => input.descriptor === slot.descriptor,
                        );
                        const required = contract?.required ?? true;
                        const textValue = typeof value === "string" ? value : "";
                        const invalid =
                          slot.kind === "Text" &&
                          textValue !== "" &&
                          !validTextInput(textValue, contract);
                        const files = Array.isArray(value)
                          ? value
                          : value && typeof value === "object"
                            ? [value]
                            : [];
                        return (
                          <div
                            key={slot.descriptor}
                            className={
                              slot.kind === "Text"
                                ? "min-w-0 space-y-1"
                                : "min-w-0 space-y-1 fluent:col-span-full"
                            }
                          >
                            <label
                              htmlFor={fieldId}
                              className="text-xs font-medium uppercase text-muted-foreground"
                            >
                              {slot.descriptor}
                              {required ? (
                                <span
                                  className="hidden fluent:inline ml-1 text-status-failed"
                                  title={t("jobs.usecase.required")}
                                >
                                  *
                                </span>
                              ) : null}
                            </label>
                            {slot.kind === "Text" ? (
                              contract?.type === "Boolean" || contract?.type === "Enum" ? (
                                <NativeSelect
                                  id={fieldId}
                                  required={required}
                                  value={textValue}
                                  onChange={(event) =>
                                    setTextInput(slot.descriptor, event.target.value)
                                  }
                                  data-testid={`submit-usecase-input-${slot.descriptor}`}
                                >
                                  <option value="">{t("ui.choose")}</option>
                                  {(contract.type === "Boolean"
                                    ? ["true", "false"]
                                    : (contract.enum ?? [])
                                  ).map((option) => (
                                    <option key={option} value={option}>
                                      {contract.type === "Boolean"
                                        ? t(`jobs.usecase.boolean.${option}`)
                                        : option}
                                    </option>
                                  ))}
                                </NativeSelect>
                              ) : isStdinTextSlot(selectedUsecase, slot.descriptor) ? (
                                <Textarea
                                  id={fieldId}
                                  rows={4}
                                  required={required}
                                  aria-invalid={invalid || undefined}
                                  value={typeof value === "string" ? value : ""}
                                  onChange={(event) =>
                                    setTextInput(slot.descriptor, event.target.value)
                                  }
                                  className="font-mono text-xs"
                                  data-testid={`submit-usecase-input-${slot.descriptor}`}
                                />
                              ) : (
                                <Input
                                  id={fieldId}
                                  required={required}
                                  type={
                                    contract?.type === "Integer" || contract?.type === "Number"
                                      ? "number"
                                      : "text"
                                  }
                                  step={
                                    contract?.type === "Integer"
                                      ? 1
                                      : contract?.type === "Number"
                                        ? "any"
                                        : undefined
                                  }
                                  min={contract?.minimum}
                                  max={contract?.maximum}
                                  aria-invalid={invalid || undefined}
                                  value={typeof value === "string" ? value : ""}
                                  onChange={(event) =>
                                    setTextInput(slot.descriptor, event.target.value)
                                  }
                                  data-testid={`submit-usecase-input-${slot.descriptor}`}
                                />
                              )
                            ) : (
                              <div className="space-y-2">
                                <div className="flex items-center gap-2">
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    onClick={() => setPickerSlot(slot.descriptor)}
                                    id={fieldId}
                                    data-testid={`submit-usecase-file-${slot.descriptor}`}
                                  >
                                    <FilePlus2 />
                                    {batch
                                      ? t("jobs.usecase.addFile", {
                                          defaultValue: "Add file",
                                        })
                                      : t("jobs.usecase.chooseFile", {
                                          defaultValue: "Choose file",
                                        })}
                                  </Button>
                                  {(batch || files.length === 0) && (
                                    <span className="text-xs text-muted-foreground">
                                      {batch
                                        ? t("jobs.usecase.batchFileHint", {
                                            count: files.length,
                                            defaultValue: "{{count}} files selected",
                                          })
                                        : t("jobs.usecase.noFile", {
                                            defaultValue: "No file selected",
                                          })}
                                    </span>
                                  )}
                                </div>
                                {files.length > 0 ? (
                                  <div className="space-y-1">
                                    {files.map((file) => (
                                      <div
                                        key={file.fileMetadataId}
                                        className="flex items-center gap-2 border-border px-2 py-1"
                                      >
                                        <span className="min-w-0 flex-1 truncate font-mono text-xs">
                                          {file.fileMetadataName}
                                        </span>
                                        <Button
                                          type="button"
                                          variant="ghost"
                                          size="icon"
                                          onClick={() =>
                                            removeFileInput(slot.descriptor, file.fileMetadataId)
                                          }
                                          aria-label={t("jobs.usecase.removeFile", {
                                            defaultValue: "Remove file",
                                          })}
                                        >
                                          <X />
                                        </Button>
                                      </div>
                                    ))}
                                  </div>
                                ) : null}
                              </div>
                            )}
                            {invalid ? (
                              <p className="text-xs text-status-failed" role="alert">
                                <span>{t("jobs.usecase.invalidInput")}</span>
                                {contract?.minimum !== undefined && contract.maximum !== undefined
                                  ? ` (${contract.minimum} – ${contract.maximum})`
                                  : null}
                              </p>
                            ) : null}
                          </div>
                        );
                      })}
                      {usecaseInputCount(selectedUsecase) === 0 ? (
                        <p
                          className="text-sm text-muted-foreground"
                          data-testid="submit-usecase-no-inputs"
                        >
                          {t("jobs.usecase.noInputs")}
                        </p>
                      ) : null}
                      {unboundInputs ? (
                        <p className="text-sm text-status-failed" role="alert">
                          {t("jobs.usecase.unboundInputs")}
                        </p>
                      ) : null}
                      {datasetInputs(selectedUsecase).map((input) => (
                        <div
                          className="min-w-0 space-y-1 [overflow-wrap:anywhere] fluent:col-span-full"
                          key={input.descriptor}
                        >
                          <div className="flex items-center gap-2 text-xs font-medium uppercase text-muted-foreground">
                            <span>{input.descriptor}</span>
                            {input.required ? (
                              <Badge variant="outline">{t("jobs.usecase.required")}</Badge>
                            ) : null}
                          </div>
                          <DatasetInputPicker
                            key={JSON.stringify([
                              selectedUsecase.id,
                              selectedUsecase.version,
                              input.descriptor,
                            ])}
                            descriptor={input.descriptor}
                            required={input.required}
                            onChange={(next) => {
                              setEdited(true);
                              setUsecaseDataInputs((current) => {
                                if (next) return { ...current, [input.descriptor]: next };
                                const updated = { ...current };
                                delete updated[input.descriptor];
                                return updated;
                              });
                            }}
                            onValidityChange={(valid) =>
                              setUsecaseDataInputValidity((current) => {
                                if (current[input.descriptor] === valid) return current;
                                return { ...current, [input.descriptor]: valid };
                              })
                            }
                            activeOrganizationId={activeOrganizationId}
                            usecaseId={selectedUsecase.id}
                            value={asDatasetInput(usecaseDataInputs[input.descriptor])}
                          />
                        </div>
                      ))}
                    </div>
                  ) : null}
                </section>
              </div>
              {selectedUsecase && !selectedUsecase.spec.softwareRef && !isLocalMode() && (
                <p role="status" className="text-sm">
                  {t("jobs.usecase.unmanaged")}
                </p>
              )}
              <UsecasePickerDialog
                error={!!usecasesQ.error}
                loading={usecasesQ.isLoading}
                onOpenChange={setUsecasePickerOpen}
                onCloseAutoFocus={(event) => {
                  if (!usecaseButton.current?.isConnected) return;
                  event.preventDefault();
                  usecaseButton.current.focus();
                }}
                onSelect={(id) => {
                  const next = selectableUsecases.find((pkg) => pkg.id === id);
                  if (next) selectUsecase(next);
                }}
                open={usecasePickerOpen}
                packages={selectableUsecases}
                selectedId={selectedUsecase?.id ?? null}
              />
            </TabsContent>
            <TabsContent value="command" className="space-y-4 pt-3">
              <div className="kq-form-field">
                <label
                  htmlFor="submit-job-command-input"
                  className="text-xs font-medium uppercase text-muted-foreground"
                >
                  {t("jobs.commandLabel")}
                </label>
                <Textarea
                  id="submit-job-command-input"
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                  rows={4}
                  required
                  placeholder={t("jobs.compose.commandExample")}
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  className="kq-job-command font-mono text-sm"
                  data-testid="submit-job-command"
                />
              </div>
              {!local && (
                <div className="border-border p-3 fluent:p-0">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-xs font-medium uppercase text-muted-foreground fluent:text-sm fluent:text-foreground fluent:normal-case">
                        {t("jobs.commandWorkdir.section", {
                          defaultValue: "Working directory",
                        })}
                      </div>
                      <div className="mt-1 text-sm text-muted-foreground">
                        {commandWorkdirEntries.length > 0
                          ? t("jobs.commandWorkdir.summary", {
                              count: commandWorkdirEntries.length,
                              size: fmtBytes(commandWorkdirSize),
                              defaultValue: "{{count}} files ({{size}})",
                            })
                          : commandWorkdirFolderTotal > 0
                            ? t("jobs.commandWorkdir.folderSummary", {
                                count: commandWorkdirFolderTotal,
                                defaultValue: "{{count}} folders",
                              })
                            : t("jobs.commandWorkdir.previewEmpty", {
                                defaultValue: "No input files staged.",
                              })}
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={(event) => {
                        event.currentTarget.focus({ preventScroll: true });
                        setCommandWorkdirOpen(true);
                      }}
                      id="submit-command-workdir-open"
                      data-testid="submit-command-workdir-open"
                    >
                      <FilePlus2 />
                      {t("jobs.commandWorkdir.manageFiles", {
                        defaultValue: "Manage files",
                      })}
                    </Button>
                  </div>
                  {fileAccessNotice}
                  {commandWorkdirEntries.length > 0 || commandWorkdirFolders.length > 0 ? (
                    <CommandWorkdirPreviewTree
                      entries={refreshWorkdirSources(
                        commandWorkdirEntries,
                        fileAccess.data?.data.files ?? [],
                      )}
                      folders={commandWorkdirFolders}
                      t={t}
                    />
                  ) : null}
                </div>
              )}
            </TabsContent>
          </Tabs>
          <section
            className="space-y-4 border-t border-border pt-5"
            aria-labelledby="job-resources-title"
          >
            <h2
              id="job-resources-title"
              data-page-focus={initialSection === "resources" || undefined}
              tabIndex={-1}
              className="flex w-fit items-center gap-2 rounded-sm font-semibold focus:text-brand focus:outline-2 focus:outline-offset-4 focus:outline-ring"
            >
              <Cpu className="size-5 text-brand" aria-hidden />
              {t("jobs.compose.resources")}
            </h2>
            <div className="kq-field-grid grid-cols-2">
              <FormField
                id="submit-job-cpus-input"
                label={t("jobs.cpusLabel")}
                error={!validCpus ? t("jobs.compose.minInteger", { min: 1 }) : undefined}
              >
                {(field) => (
                  <Input
                    {...field}
                    type="number"
                    min={1}
                    required
                    value={cpuInput}
                    onChange={(event) => setCpuInput(event.target.value)}
                    data-testid="submit-job-cpus"
                  />
                )}
              </FormField>
              <FormField
                id="submit-job-memory-input"
                label={t("jobs.memoryLabel")}
                error={
                  !validMemory ? t("jobs.compose.minInteger", { min: minimumMemory }) : undefined
                }
              >
                {(field) => (
                  <Input
                    {...field}
                    type="number"
                    presets={[256, 512, 1024, 2048, 4096, 8192, 16384]}
                    min={minimumMemory}
                    required
                    value={memoryInput}
                    onChange={(event) => setMemoryInput(event.target.value)}
                    data-testid="submit-job-memory"
                  />
                )}
              </FormField>
            </div>
            {!local && (
              <fieldset
                className="min-w-0 space-y-2"
                data-testid="submit-job-queue"
                id="submit-job-queue-options"
                tabIndex={-1}
              >
                <legend className="text-xs font-medium uppercase text-muted-foreground">
                  {t("jobs.queueLabel", { defaultValue: "Queue placement" })}
                </legend>
                <div className="kq-job-placement grid gap-1 sm:grid-cols-3 sm:gap-2">
                  <label className="flex min-h-11 min-w-0 items-center gap-2 border-b border-border px-3 text-sm">
                    <input
                      type="radio"
                      name="submit-job-placement"
                      checked={placementSelection.mode === "auto"}
                      onChange={() => {
                        setUnresolvedQueueId(null);
                        setPlacementSelection({ mode: "auto" });
                        setInvalidQueueId(null);
                        setQueueSubmitError(null);
                      }}
                      data-testid="submit-job-placement-auto"
                    />
                    {t("jobs.queueAuto", { defaultValue: "Auto placement" })}
                  </label>
                  <label className="flex min-h-11 min-w-0 items-center gap-2 border-b border-border px-3 text-sm">
                    <input
                      type="radio"
                      name="submit-job-placement"
                      checked={placementSelection.mode === "default"}
                      onChange={() => {
                        setUnresolvedQueueId(null);
                        setPlacementSelection({ mode: "default", queueId: recentQueueIds.default });
                        setInvalidQueueId(null);
                        setQueueSubmitError(null);
                      }}
                      data-testid="submit-job-placement-default"
                    />
                    {t("jobs.queueSchedulerDefault", { defaultValue: "Scheduler default" })}
                  </label>
                  <label className="flex min-h-11 min-w-0 items-center gap-2 border-b border-border px-3 text-sm">
                    <input
                      type="radio"
                      name="submit-job-placement"
                      checked={placementSelection.mode === "named"}
                      onChange={() => {
                        setUnresolvedQueueId(null);
                        setPlacementSelection({ mode: "named", queueId: recentQueueIds.named });
                        setInvalidQueueId(null);
                        setQueueSubmitError(null);
                      }}
                      data-testid="submit-job-placement-named"
                    />
                    {t("jobs.queueNamed", { defaultValue: "Named queue" })}
                  </label>
                </div>
                {placementSelection.mode === "auto" ? (
                  queuesQ.error ? (
                    <p
                      className="text-xs text-muted-foreground"
                      data-testid="submit-job-queue-help"
                    >
                      {t("jobs.queueAutoHelp", {
                        defaultValue:
                          "The Server selects a suitable Agent and that scheduler's current default queue.",
                      })}
                    </p>
                  ) : null
                ) : queuesQ.isLoading ? (
                  <div
                    className="flex min-h-11 items-center gap-2 border-border px-3 text-sm text-muted-foreground"
                    data-testid="submit-job-queue-loading"
                    role="status"
                  >
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    {t("common.loading")}
                  </div>
                ) : queuesQ.error ? (
                  <div
                    className="flex flex-wrap items-center gap-2 text-xs text-status-failed"
                    data-testid="submit-job-queue-error"
                    role="alert"
                  >
                    <span>
                      {toUserFacingError(
                        queuesQ.error,
                        t("jobs.queueLoadFailed", { defaultValue: "Queue list unavailable" }),
                      )}
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void queuesQ.refetch()}
                      data-testid="submit-job-queue-retry"
                    >
                      {t("common.retry", { defaultValue: "Retry" })}
                    </Button>
                  </div>
                ) : placementSelection.mode === "default" && defaultQueues.length === 0 ? (
                  <p
                    className="text-xs text-muted-foreground"
                    data-testid="submit-job-queue-empty-default"
                  >
                    {namedQueues.some((queue) => queueEligibility(queue).state !== "blocked")
                      ? t("jobs.queueTryNamed")
                      : t("jobs.queueDefaultEmpty")}
                  </p>
                ) : placementSelection.mode === "named" && namedQueues.length === 0 ? (
                  <p
                    className="text-xs text-muted-foreground"
                    data-testid="submit-job-queue-empty-named"
                  >
                    {defaultQueues.some((queue) => queueEligibility(queue).state !== "blocked")
                      ? t("jobs.queueTryDefault")
                      : t("jobs.queueNamedEmpty")}
                  </p>
                ) : (
                  <ResourceSelectField
                    resourceType="agents"
                    required
                    aria-label={t("jobs.queueChoose")}
                    recent
                    expandable
                    id="submit-job-queue-select"
                    value={placementSelection.queueId}
                    onChange={(event) => {
                      const queueId = event.currentTarget.value;
                      const selectedMode = placementSelection.mode;
                      setPlacementSelection({ mode: selectedMode, queueId });
                      setRecentQueueIds((current) => ({ ...current, [selectedMode]: queueId }));
                      setInvalidQueueId(null);
                      setQueueSubmitError(null);
                    }}
                    className="h-11 w-full sm:h-9 fluent:h-auto fluent:min-h-11 fluent:sm:min-h-9 fluent:[&>span:first-child]:whitespace-normal fluent:[&>span:first-child]:[overflow-wrap:anywhere]"
                    data-testid="submit-job-queue-select"
                  >
                    <option value="">
                      {t("jobs.queueChoose", { defaultValue: "Choose a queue target" })}
                    </option>
                    {(placementSelection.mode === "default" ? defaultQueues : namedQueues).map(
                      (queue) => {
                        const eligibility = queueEligibility(queue);
                        const status =
                          eligibility.state === "ready"
                            ? ""
                            : `, ${eligibility.state}${eligibility.reason ? `: ${eligibility.reason}` : ""}`;
                        const targetName =
                          queueTargetMode(queue) === "default"
                            ? (queue.resolvedQueueName ??
                              t("jobs.queueUnresolved", { defaultValue: "unresolved" }))
                            : queue.queueName;
                        const labels = [queueDisplayName(queue)];
                        if (targetName && !queue.name.split(" · ").includes(targetName)) {
                          labels.push(targetName);
                        }
                        if (!queue.federation && queue.agentId !== queue.name)
                          labels.push(queue.agentId);
                        if (!queue.federation && queue.qos) labels.push(queue.qos);
                        return (
                          <option
                            key={queue.queueId}
                            value={queue.queueId}
                            disabled={eligibility.state === "blocked"}
                          >
                            {labels.join(" · ")}
                            {status}
                          </option>
                        );
                      },
                    )}
                  </ResourceSelectField>
                )}
                {mode === "command" &&
                  selectedQueue &&
                  (nativeJobId || envQuery.data?.environment) && (
                    <label className="fluent:grid fluent:gap-1 fluent:text-sm fluent:font-medium">
                      {t("cp.modules.environment")}
                      <NativeSelect
                        value={nativeJobId ?? ""}
                        onChange={(e) =>
                          setNativeSelection(
                            e.target.value
                              ? { queue: selectedQueue.queueId, job: e.target.value }
                              : null,
                          )
                        }
                      >
                        <option value="">{t("cp.modules.noEnvironment")}</option>
                        {nativeJobId && nativeJobId !== envQuery.data?.environment?.id && (
                          <option disabled value={nativeJobId}>
                            {t("cp.modules.changed")}
                          </option>
                        )}
                        {envQuery.data?.environment && (
                          <option value={envQuery.data.environment.id}>
                            {envQuery.data.environment.spec}
                          </option>
                        )}
                      </NativeSelect>
                    </label>
                  )}
                {placementSelection.mode === "auto" &&
                !queuesQ.isLoading &&
                !queuesQ.error &&
                queues.length === 0 ? (
                  <p className="text-xs text-muted-foreground" data-testid="submit-job-queue-empty">
                    {t("jobs.queueEmptyDiagnostic", {
                      defaultValue:
                        "No enabled and visible queues are available. Auto placement remains available; disabled or unauthorized queues stay hidden until a CP admin enables or shares them.",
                    })}
                  </p>
                ) : null}
                {!queuesQ.isLoading &&
                  !queuesQ.error &&
                  (queues.length === 0 || placementSelection.mode !== "auto") && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={queuesQ.isFetching}
                      onClick={() => void queuesQ.refetch()}
                    >
                      {t("jobs.refreshQueues")}
                    </Button>
                  )}
                {queuesQ.error && placementSelection.mode === "auto" ? (
                  <p
                    className="text-xs text-status-failed"
                    data-testid="submit-job-queue-error"
                    role="alert"
                  >
                    {toUserFacingError(
                      queuesQ.error,
                      t("jobs.queueLoadFailed", { defaultValue: "Queue list unavailable" }),
                    )}
                  </p>
                ) : null}
                {invalidQueueId ? (
                  <p
                    className="text-xs text-status-failed"
                    role="alert"
                    data-testid="submit-job-queue-invalid"
                  >
                    {t("jobs.queueOriginalUnavailable", {
                      defaultValue:
                        "Your original queue selection is no longer available. Choose a new target or Auto placement.",
                    })}
                  </p>
                ) : null}
                {selectedQueueEligibility && selectedQueueEligibility.state !== "ready" ? (
                  <p
                    className={
                      selectedQueueEligibility.state === "blocked"
                        ? "text-xs text-status-failed"
                        : "text-xs text-muted-foreground"
                    }
                    role={selectedQueueEligibility.state === "blocked" ? "alert" : undefined}
                    data-testid="submit-job-queue-eligibility"
                  >
                    {t(`jobs.queueEligibility.${selectedQueueEligibility.state}`, {
                      defaultValue:
                        selectedQueueEligibility.reason ?? selectedQueueEligibility.state,
                    })}
                  </p>
                ) : null}
                {queueSubmitError ? (
                  <p
                    className="text-xs text-status-failed"
                    role="alert"
                    ref={queueErrorRef}
                    tabIndex={-1}
                    data-testid="submit-job-queue-submit-error"
                  >
                    {queueSubmitError}
                  </p>
                ) : null}
              </fieldset>
            )}
            <details
              className="group kq-job-advanced"
              open={Boolean(
                (draftRestored &&
                  (Number(draft?.gpus) ||
                    draft?.gpus === "" ||
                    (draft?.nodeCount !== undefined && Number(draft.nodeCount) !== 1) ||
                    draft?.wallTimeSec)) ||
                  sourceResources?.gpus ||
                  sourceResources?.wallTimeSec,
              )}
            >
              <summary className="flex w-fit cursor-pointer items-center gap-1.5 py-1 text-sm font-medium text-brand">
                <ChevronDown className="size-4" aria-hidden />
                <span>{t("jobs.compose.advanced")}</span>
                {(!validAdvancedResources || multiNodeError) && (
                  <span className="text-status-failed group-open:hidden">
                    {t("jobs.compose.checkResources")}
                  </span>
                )}
              </summary>
              <div className="kq-field-grid mt-3 grid-cols-2 sm:grid-cols-3">
                <FormField
                  id="job-gpus"
                  label={t("jobs.compose.gpus")}
                  error={!validGpus ? t("jobs.compose.minInteger", { min: 0 }) : undefined}
                >
                  {(field) => (
                    <Input
                      {...field}
                      type="number"
                      min={0}
                      required
                      value={gpuInput}
                      onChange={(event) => setGpuInput(event.target.value)}
                    />
                  )}
                </FormField>
                {!local && (
                  <FormField id="job-nodes" label={t("jobs.compose.nodes")} error={nodeCountError}>
                    {(field) => (
                      <Input
                        {...field}
                        type="number"
                        min={1}
                        required
                        value={nodeInput}
                        onChange={(event) => setNodeInput(event.target.value)}
                      />
                    )}
                  </FormField>
                )}
                <FormField
                  id="job-wall-time"
                  className="col-span-full sm:col-span-1"
                  label={t("jobs.compose.wallTime")}
                  error={!validWallTime ? t("jobs.compose.minInteger", { min: 1 }) : undefined}
                >
                  {(field) => (
                    <Input
                      {...field}
                      type="number"
                      min={1}
                      presets={[300, 900, 1800, 3600, 7200, 14400]}
                      value={wallInput}
                      placeholder={t("jobs.compose.inherit")}
                      onChange={(event) => setWallInput(event.target.value)}
                    />
                  )}
                </FormField>
              </div>
            </details>
          </section>
        </div>
        <aside className="kq-job-summary" aria-labelledby="job-summary-heading">
          <h2
            id="job-summary-heading"
            data-page-focus={initialSection === "summary" || undefined}
            tabIndex={-1}
            className="w-fit rounded-sm font-semibold focus:text-brand focus:outline-2 focus:outline-offset-4 focus:outline-ring"
          >
            {t("jobs.compose.overview")}
          </h2>
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-brand">
              <ModeIcon aria-hidden className="size-5" />
            </span>
            <div className="min-w-0">
              <div className="font-semibold [overflow-wrap:anywhere]">
                {name.trim() || t("jobs.compose.unnamed")}
              </div>
              <div className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
                {mode === "usecase" && selectedUsecase
                  ? `${selectedUsecase.name} · ${formatVersion(selectedUsecase.version)}`
                  : modeLabel}
              </div>
            </div>
          </div>
          {mode === "usecase" &&
            selectedUsecase &&
            datasetInputs(selectedUsecase).map(({ descriptor }) => {
              const binding = asDatasetInput(usecaseDataInputs[descriptor]);
              if (!binding) return null;
              return (
                <div
                  key={descriptor}
                  className="min-w-0 text-sm [overflow-wrap:anywhere]"
                  data-testid={`job-summary-dataset-${descriptor}`}
                >
                  <div className="text-xs text-muted-foreground">
                    {t("jobs.usecase.datasetInputs")} · {descriptor}
                  </div>
                  {usecaseDataInputValidity[descriptor] ? (
                    <DatasetReference value={binding} />
                  ) : (
                    <span className="text-status-failed">
                      {t("jobs.usecase.datasetSelectionUnverified")}
                    </span>
                  )}
                </div>
              );
            })}
          <dl className="kq-job-totals">
            <div>
              <dt>
                <Cpu aria-hidden /> CPU
              </dt>
              <dd>
                {validCpus ? cpus : "—"} <span>{t("jobs.compose.cores")}</span>
              </dd>
            </div>
            <div>
              <dt>
                <MemoryStick aria-hidden />
                {t("jobs.compose.memory")}
              </dt>
              <dd>
                {validMemory ? (memMb % 1024 === 0 ? memMb / 1024 : memMb) : "—"}{" "}
                <span>{memMb % 1024 === 0 ? "GiB" : "MiB"}</span>
              </dd>
            </div>
          </dl>
          <dl className="kq-job-facts">
            <div>
              <dt>
                <Server aria-hidden />
                {t("jobs.queueLabel")}
              </dt>
              <dd>{selectedQueue ? queueTargetLabel(selectedQueue) : placementLabel}</dd>
            </div>
            <div>
              <dt>
                <Server aria-hidden />
                {t("jobs.compose.nodes")}
              </dt>
              <dd>{validNodeCount ? nodeCount : "—"}</dd>
            </div>
            {!local && mode === "command" && (
              <div>
                <dt>
                  <FolderOpen aria-hidden />
                  {t("jobs.compose.files")}
                </dt>
                <dd>{t("jobs.compose.fileCount", { count: commandWorkdirEntries.length })}</dd>
              </div>
            )}
            {validAdvancedResources && gpus > 0 && (
              <div>
                <dt>GPU</dt>
                <dd>{gpus}</dd>
              </div>
            )}
            {validAdvancedResources && wallTimeSec && (
              <div>
                <dt>{t("jobs.compose.wallTime")}</dt>
                <dd>{wallTimeSec}</dd>
              </div>
            )}
          </dl>
          <section className="space-y-3 border-t border-border pt-5">
            <h2 className="flex items-center gap-2 font-semibold">
              <ListChecks aria-hidden className="size-5 text-brand" />
              {t(local ? "jobs.localExecution" : "jobs.compose.preview")}
            </h2>
            {prompt && (
              <div className="flex flex-wrap items-center justify-between gap-x-2 text-sm text-muted-foreground">
                <span role="status" className="min-w-0 [overflow-wrap:anywhere]">
                  {prompt.message}
                </span>
                {prompt.target && (
                  <button
                    type="button"
                    data-testid="submit-job-fix"
                    onClick={focusPromptTarget}
                    className="py-1 font-medium text-brand hover:underline"
                  >
                    {t("jobs.compose.fixField")}
                  </button>
                )}
              </div>
            )}
            <p className="text-xs text-muted-foreground">
              {t(
                local
                  ? "jobs.localGuidance"
                  : mode === "command" && commandWorkdirEntries.length > 0
                    ? "jobs.compose.stagingCheck"
                    : "jobs.compose.placementCheck",
              )}
            </p>
            {!local && (
              <PlacementPreviewPanel
                key={JSON.stringify([
                  mode,
                  selectedUsecaseId,
                  selectedVersion,
                  filesVerified,
                  organizationRequired,
                  placementSelection,
                ])}
                getJobSpec={getJobSpec}
                canPreview={canPreview}
                onStatusChange={setPreviewStatus}
              />
            )}
          </section>
        </aside>
      </form>
      <Dialog
        open={draftAction !== null}
        onOpenChange={(open) => {
          if (!open) setDraftAction(null);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {t("jobs.removeDraftTitle", { defaultValue: "Delete this draft?" })}
            </DialogTitle>
            <DialogDescription>
              {t("jobs.removeDraftDescription", {
                defaultValue:
                  "This removes the saved draft and unsent changes. You cannot undo this.",
              })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" type="button" onClick={() => setDraftAction(null)}>
              {t("jobs.keepDraft", { defaultValue: "Keep editing" })}
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                if (!draftAction || !isCurrentView()) return;
                clearJobSubmitDraft(draftStorageKey);
                setDraftAction(null);
                if (draftAction === "discard") {
                  draftCleared.current = true;
                  onClose();
                } else {
                  resetForm();
                  setDraftRestored(false);
                }
              }}
            >
              {draftAction === "reset"
                ? t("jobs.confirmResetDraft", { defaultValue: "Delete and start over" })
                : t("jobs.confirmDiscardDraft", { defaultValue: "Delete and close" })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <PathPickerSheet
        open={!!pickerSlot}
        onOpenChange={(next) => {
          if (!next) setPickerSlot(null);
        }}
        mode="file"
        locations={["cloud"]}
        title={t("jobs.usecase.chooseInputFile", { defaultValue: "Choose input file" })}
        description={t("jobs.usecase.chooseInputFileDesc", {
          defaultValue: "Select a NetDrive file to stage into the job run directory.",
        })}
        onSelect={applyFileSelection}
      />
      <CommandWorkdirDialog
        entries={commandWorkdirEntries}
        folders={commandWorkdirFolders}
        onApply={(entries, folders) => {
          setEdited(true);
          setCommandWorkdirEntries(entries);
          setCommandWorkdirFolders(folders);
        }}
        onOpenChange={setCommandWorkdirOpen}
        open={commandWorkdirOpen}
        uploadPrefix={`jobs/command-drafts/${commandDraftId}`}
      />
    </div>
  );
}
