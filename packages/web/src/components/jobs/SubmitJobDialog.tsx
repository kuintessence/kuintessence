import { isHpcScheduler, type JobDataInputs, type JobSubmit } from "@kuintessence/shared/browser";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Cpu,
  FilePlus2,
  FlaskConical,
  Loader2,
  SlidersHorizontal,
  TerminalSquare,
  X,
} from "lucide-react";
import {
  type FormEvent,
  useCallback,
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
import { listAllNetDriveFiles } from "../../lib/netdrive-client";
import {
  buildSchedulingStrategy,
  type PlacementSelection,
  parseVisibleQueues,
  queueDisplayName,
  queueEligibility,
  queueTargetMode,
} from "../../lib/queue-selection";
import { listUsecasePackages, type UsecasePackage } from "../../lib/software-client";
import { useWorkspaceGuard } from "../../lib/use-workspace-guard";
import { toUserFacingError } from "../../lib/user-facing-error";
import { type PathPickerSelection, PathPickerSheet } from "../files/PathPickerSheet";
import { fmtBytes } from "../files/path-picker-utils";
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
import { Input, Textarea } from "../ui/input";
import { NativeSelect } from "../ui/native-select";
import { ResourceSelectField } from "../ui/resource-select-field";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "../ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs";
import { CommandWorkdirDialog, type CommandWorkdirEntry } from "./CommandWorkdirDialog";
import {
  CommandWorkdirPreviewTree,
  commandWorkdirBytes,
  commandWorkdirFolderCount,
} from "./CommandWorkdirPreviewTree";
import { asDatasetInput, DatasetInputPicker } from "./DatasetInputPicker";
import {
  datasetInputs,
  hasUnboundInputs,
  initialUsecaseInputs,
  isBatchFileSlot,
  isDomainUsecase,
  isStdinTextSlot,
  type UsecaseInputs,
  usecaseFieldId,
  usecaseInputCount,
  usecaseReady,
  validTextInput,
  visibleInputSlots,
} from "./job-usecase-inputs";
import { type JobDetail, type JobReceipt, requestedResources } from "./types";
import { UsecasePickerDialog } from "./UsecasePickerDialog";

export interface SubmitJobDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  openUsecasePickerOnOpen?: boolean;
  requestedUsecaseId?: string;
  returnFocus?: HTMLElement | null;
  sourceJob?: JobDetail;
  onSubmitted?: (job: JobReceipt) => void;
}

type SubmitMode = "command" | "usecase";

const DEFAULT_COMMAND = 'echo "hello from kq"';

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

export function SubmitJobDialog(props: SubmitJobDialogProps) {
  const organizationId = useActiveOrganizationId();
  const email = useSyncExternalStore(subscribeAuthState, () => getAuthState().email);
  const storageKey = jobSubmitDraftStorageKey({ email, organizationId });
  if (!props.open) return null;
  return (
    <SubmitJobForm
      key={JSON.stringify([email, organizationId, props.requestedUsecaseId, props.sourceJob?.id])}
      {...props}
      storageKey={storageKey}
      activeOrganizationId={organizationId}
    />
  );
}

function SubmitJobForm({
  open,
  onOpenChange,
  openUsecasePickerOnOpen = false,
  requestedUsecaseId,
  returnFocus,
  sourceJob,
  onSubmitted,
  storageKey,
  activeOrganizationId,
}: SubmitJobDialogProps & { storageKey: string | null; activeOrganizationId: string | null }) {
  const { t } = useTranslation();
  const [storedDraft] = useState(() => loadJobSubmitDraft(storageKey));
  const incoming = Boolean(requestedUsecaseId || sourceJob);
  const [confirmSeparate, setConfirmSeparate] = useState(Boolean(incoming && storedDraft));
  const draft = incoming ? null : storedDraft;
  // A standalone submission must never overwrite or clear the user's previous work.
  const draftStorageKey = sourceJob || (incoming && storedDraft) ? null : storageKey;
  const commandCopy = sourceJob && !sourceJob.usecasePackageId;
  const [mode, setMode] = useState<SubmitMode>(
    draft?.mode ?? (commandCopy ? "command" : "usecase"),
  );
  const [name, setName] = useState(draft?.name ?? sourceJob?.name ?? "");
  const [command, setCommand] = useState(draft?.command ?? (commandCopy ? "" : DEFAULT_COMMAND));
  const sourceResources = sourceJob ? requestedResources(sourceJob) : undefined;
  const [cpuInput, setCpuInput] = useState(String(draft?.cpus ?? sourceResources?.cpus ?? 1));
  const [memoryInput, setMemoryInput] = useState(
    String(draft?.memMb ?? sourceResources?.memoryMb ?? 1024),
  );
  const cpus = Number(cpuInput);
  const memMb = Number(memoryInput);
  const validResources =
    Number.isSafeInteger(cpus) && cpus >= 1 && Number.isSafeInteger(memMb) && memMb >= 64;
  const [placementSelection, setPlacementSelection] = useState<PlacementSelection>(
    draft?.placementSelection ?? {
      mode: "auto",
    },
  );
  const [recentQueueIds, setRecentQueueIds] = useState({
    default: placementSelection.mode === "default" ? placementSelection.queueId : "",
    named: placementSelection.mode === "named" ? placementSelection.queueId : "",
  });
  const [legacyQueueId, setLegacyQueueId] = useState<string | null>(draft?.legacyQueueId ?? null);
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
  const submissionPending = useRef(false);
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
    draft?.usecaseDataInputs ?? {},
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
  const draftCleared = useRef(false);
  const isCurrentView = useWorkspaceGuard();
  const [draftRestored, setDraftRestored] = useState(Boolean(draft));

  const resetForm = useCallback(() => {
    setNativeSelection(null);
    setMode("usecase");
    setName("");
    setCommand(DEFAULT_COMMAND);
    setCpuInput("1");
    setMemoryInput("1024");
    setPlacementSelection({ mode: "auto" });
    setRecentQueueIds({ default: "", named: "" });
    setLegacyQueueId(null);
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
  }, []);

  const usecasesQ = useQuery({
    queryKey: ["software-usecases", activeOrganizationId, getAuthState().email],
    queryFn: () => listUsecasePackages(),
    enabled: open,
    retry: false,
  });
  const queuesQ = useQuery({
    queryKey: ["queues-visible", activeOrganizationId, getAuthState().email],
    queryFn: async () => parseVisibleQueues(await api.get<unknown>("/queues/visible")),
    enabled: open,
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
  const envQuery = useQuery({
    queryKey: [
      "queue-native-environment",
      activeOrganizationId,
      getAuthState().revision,
      selectedQueue?.queueId,
    ],
    enabled:
      open &&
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
  const referencedFiles = useMemo(
    () =>
      Object.entries(usecaseInputs).flatMap(([descriptor, value]) => {
        if (typeof value === "string") return [];
        return (Array.isArray(value) ? value : [value]).map((file) => ({
          descriptor,
          id: file.fileMetadataId,
        }));
      }),
    [usecaseInputs],
  );
  const fileAccess = useQuery({
    queryKey: [
      "job-input-access",
      storageKey,
      activeOrganizationId,
      selectedUsecaseId,
      selectedVersion,
      referencedFiles,
    ],
    queryFn: listAllNetDriveFiles,
    enabled: mode === "usecase" && referencedFiles.length > 0 && Boolean(selectedUsecase),
    retry: false,
    refetchOnMount: "always",
  });
  const invalidFileSlots = new Set(
    referencedFiles
      .filter(
        ({ id }) => !fileAccess.data?.data.files.some((file) => file.id === id && file.canUse),
      )
      .map(({ descriptor }) => descriptor),
  );
  const filesVerified =
    !referencedFiles.length ||
    (!fileAccess.isFetching && fileAccess.isSuccess && invalidFileSlots.size === 0);
  const usecaseAutoNames = useMemo(
    () => new Set(usecases.map((pkg) => `${pkg.name}-run`)),
    [usecases],
  );
  const canSubmitCommand = mode === "command" && !!name.trim() && !!command.trim();
  const canSubmitUsecase =
    mode === "usecase" &&
    inputsReady &&
    filesVerified &&
    usecasesQ.isSuccess &&
    !usecasesQ.isFetching &&
    !!name.trim() &&
    usecaseReady(selectedUsecase, usecaseInputs, usecaseDataInputs, usecaseDataInputValidity);
  const canPreview =
    validResources &&
    (mode === "command" ? canSubmitCommand : canSubmitUsecase) &&
    !explicitPlacementBlocked;
  const commandWorkdirSize = commandWorkdirBytes(commandWorkdirEntries);
  const commandWorkdirFolderTotal = commandWorkdirFolderCount(commandWorkdirFolders);

  useEffect(() => {
    if (!open) {
      setUsecasePickerOpen(false);
      return;
    }
    if (openUsecasePickerOnOpen) {
      setMode("usecase");
      setUsecasePickerOpen(true);
    }
  }, [open, openUsecasePickerOnOpen]);

  useEffect(() => {
    if (!usecasesQ.isSuccess || usecasesQ.isFetching) return;
    const initial = selectedUsecaseId ? selectedUsecase : selectableUsecases[0];
    if (!initial) return;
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

  function selectUsecase(next: UsecasePackage) {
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
    if (!open || queuesQ.isLoading || queuesQ.error) return;
    if (legacyQueueId) {
      const queue = queues.find((item) => item.queueId === legacyQueueId);
      const targetMode = queue ? queueTargetMode(queue) : null;
      if (queue && targetMode) {
        setPlacementSelection({ mode: targetMode, queueId: queue.queueId });
        setRecentQueueIds((current) => ({ ...current, [targetMode]: queue.queueId }));
        setInvalidQueueId(null);
      } else {
        setPlacementSelection({ mode: "named", queueId: legacyQueueId });
        setInvalidQueueId(legacyQueueId);
      }
      setLegacyQueueId(null);
      return;
    }
    if (placementSelection.mode === "auto" || !placementSelection.queueId) return;
    const queue = queues.find(
      (item) =>
        item.queueId === placementSelection.queueId &&
        queueTargetMode(item) === placementSelection.mode,
    );
    setInvalidQueueId(queue ? null : placementSelection.queueId);
  }, [legacyQueueId, open, placementSelection, queues, queuesQ.error, queuesQ.isLoading]);

  useEffect(() => {
    if (!open || busy || !draftStorageKey || (mode === "usecase" && !inputsReady)) return;
    if (draftCleared.current || !validResources) return;
    saveJobSubmitDraft(draftStorageKey, {
      mode,
      name,
      command,
      cpus,
      memMb,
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
    validResources,
    command,
    commandWorkdirEntries,
    commandWorkdirFolders,
    cpus,
    draftStorageKey,
    inputsReady,
    selectedVersion,
    otherUsecases,
    memMb,
    mode,
    name,
    open,
    placementSelection,
    nativeJobId,
    selectedUsecaseId,
    usecaseDataInputs,
    usecaseInputs,
  ]);

  const getCommandJobSpec = useCallback((): JobSubmit | null => {
    if (!name.trim() || !command.trim()) return null;
    const inputStaging = commandInputStaging(commandWorkdirEntries);
    return {
      name: name.trim(),
      command,
      resources: { cpus, memoryMb: memMb },
      ...(nativeJobId ? { nativeProfileJobId: nativeJobId } : {}),
      ...(inputStaging.length > 0 ? { inputStaging } : {}),
      ...(schedulingStrategy ? { schedulingStrategy } : {}),
    };
  }, [name, command, commandWorkdirEntries, cpus, memMb, schedulingStrategy, nativeJobId]);

  const usecasePayload = useCallback(() => {
    if (
      !selectedUsecase ||
      !name.trim() ||
      !usecaseReady(selectedUsecase, usecaseInputs, usecaseDataInputs, usecaseDataInputValidity)
    ) {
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
      resources: { cpus, memoryMb: memMb },
      ...(schedulingStrategy ? { schedulingStrategy } : {}),
    };
  }, [
    cpus,
    memMb,
    name,
    schedulingStrategy,
    selectedUsecase,
    usecaseDataInputs,
    usecaseDataInputValidity,
    usecaseInputs,
  ]);

  const getJobSpec = useCallback(async (): Promise<JobSubmit | null> => {
    if (mode === "command") return getCommandJobSpec();
    const payload = usecasePayload();
    if (!payload) return null;
    const materialized = await api.post<MaterializeResp>("/jobs/usecase/materialize", payload);
    return materialized.job;
  }, [getCommandJobSpec, mode, usecasePayload]);

  function setTextInput(descriptor: string, value: string) {
    setUsecaseInputs((current) => ({ ...current, [descriptor]: value }));
  }

  function removeFileInput(descriptor: string, fileMetadataId?: string) {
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
    if (submissionPending.current || !validResources) return;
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
    setBusy(true);
    const receipt = { id: `submit-job-${draftStorageKey ?? "local"}` };
    try {
      const payload = mode === "usecase" ? usecasePayload() : getCommandJobSpec();
      if (!payload) {
        toast.error(t("jobs.submitFailed"));
        return;
      }
      const r = await api.post<JobReceipt>(mode === "usecase" ? "/jobs/usecase" : "/jobs", payload);
      if (!isCurrentView()) return;
      if (!r) {
        toast.error(t("jobs.submitFailed"));
        return;
      }
      if (onSubmitted) onSubmitted(r);
      else toast.success(t("jobs.submitted", { name: r.name, id: r.id.slice(0, 8) }), receipt);
      queryClient.invalidateQueries({ queryKey: ["jobs-list"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      draftCleared.current = true;
      clearJobSubmitDraft(draftStorageKey);
      onOpenChange(false);
      resetForm();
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
        toast.error(toUserFacingError(err, t("jobs.submitFailed")), receipt);
      }
    } finally {
      submissionPending.current = false;
      if (isCurrentView()) setBusy(false);
    }
  }

  function restoreOriginalOpener(event: Event) {
    if (!returnFocus?.isConnected) return;
    const active = document.activeElement;
    if (
      active &&
      active !== document.body &&
      active.closest('[role="dialog"]') &&
      active.closest('[role="dialog"]') !== event.currentTarget
    )
      return;
    returnFocus.focus({ preventScroll: true });
    if (document.activeElement === returnFocus) event.preventDefault();
  }
  if (confirmSeparate && storedDraft) {
    return (
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent
          className="max-w-md"
          data-testid="submit-job-draft-conflict"
          onCloseAutoFocus={restoreOriginalOpener}
        >
          <DialogHeader>
            <DialogTitle>{t("jobs.separateDraft.title")}</DialogTitle>
            <DialogDescription className="mt-2 text-sm [overflow-wrap:anywhere]">
              {t("jobs.separateDraft.description", {
                name: storedDraft.name || t("jobs.submitJobTitle"),
              })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => onOpenChange(false)}>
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

  return (
    <Sheet
      open={open}
      onOpenChange={(nextOpen) => {
        if (!submissionPending.current) onOpenChange(nextOpen);
      }}
    >
      <SheetContent
        data-testid="submit-job-dialog"
        dismissible={!busy}
        onCloseAutoFocus={restoreOriginalOpener}
        width="max-w-4xl fluent:max-w-[36rem]"
        className="kq-submit-sheet fluent:bg-card"
        onEscapeKeyDown={(event) => {
          // Escape can reach the sheet before the newly opened picker registers its layer.
          if (usecasePickerOpen) {
            event.preventDefault();
            setUsecasePickerOpen(false);
          }
        }}
        onOpenAutoFocus={(event) => {
          // The restored draft notice starts with a destructive action.
          if (!(event.target instanceof HTMLElement)) return;
          const activeTab = event.target.querySelector<HTMLElement>(
            '[role="tab"][aria-selected="true"]',
          );
          if (activeTab) {
            event.preventDefault();
            activeTab.focus({ preventScroll: true });
          }
        }}
      >
        <SheetHeader>
          <SheetTitle>{t("jobs.submitJobTitle")}</SheetTitle>
          <SheetDescription className="sr-only">{t("jobs.submitJobDesc")}</SheetDescription>
        </SheetHeader>
        <SheetBody className="fluent:pt-2">
          <form
            id="submit-job-form"
            onSubmit={onSubmit}
            className="space-y-3 sm:space-y-4"
            inert={busy}
          >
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
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
                data-testid="submit-job-draft-restored"
              >
                <span>
                  {t("jobs.draftRestored", {
                    defaultValue: "Your unsent job draft has been restored for this organization.",
                  })}
                </span>
                <Button
                  onClick={() => {
                    draftCleared.current = true;
                    clearJobSubmitDraft(draftStorageKey);
                    resetForm();
                    draftCleared.current = false;
                    setDraftRestored(false);
                  }}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  {t("jobs.resetDraft", { defaultValue: "Clear form" })}
                </Button>
              </div>
            ) : null}
            <Tabs value={mode} onValueChange={(value) => setMode(value as SubmitMode)}>
              <TabsList data-testid="submit-job-mode-tabs">
                <TabsTrigger
                  value="usecase"
                  onClick={() => setMode("usecase")}
                  data-testid="submit-mode-usecase"
                >
                  <FlaskConical />
                  {t("jobs.usecase.mode", { defaultValue: "Usecase" })}
                </TabsTrigger>
                <TabsTrigger
                  value="command"
                  onClick={() => setMode("command")}
                  data-testid="submit-mode-command"
                >
                  <TerminalSquare />
                  {t("jobs.commandMode", { defaultValue: "Command" })}
                </TabsTrigger>
              </TabsList>
              <TabsContent value="usecase" className="space-y-4 pt-3">
                {unavailableUsecase ? (
                  <p
                    role="alert"
                    className="text-sm text-status-failed"
                    data-testid="submit-usecase-unavailable"
                  >
                    {t("jobs.usecaseUnavailable")}
                  </p>
                ) : usecasesQ.isError ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void usecasesQ.refetch()}
                  >
                    {t("common.retry")}
                  </Button>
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
                            <Badge variant="outline">
                              {formatVersion(selectedUsecase.version)}
                            </Badge>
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
                        <Button
                          type="button"
                          variant="outline"
                          className="w-full sm:w-auto fluent:sm:col-start-2 fluent:sm:row-start-1"
                          onClick={() => setUsecasePickerOpen(true)}
                          ref={usecaseButton}
                          data-testid="submit-usecase-picker-open"
                        >
                          <SlidersHorizontal />
                          {selectedUsecase
                            ? t("jobs.usecase.changeUsecase", {
                                defaultValue: "Change usecase",
                              })
                            : t("jobs.usecase.chooseUsecase", {
                                defaultValue: "Choose usecase",
                              })}
                        </Button>
                      </div>
                    </div>
                    {selectedUsecase?.description ? (
                      <p className="kq-prose mt-2 text-sm text-muted-foreground">
                        {selectedUsecase.description}
                      </p>
                    ) : null}
                    {selectedUsecase && inputsReady ? (
                      <div className="mt-4 grid gap-3 border-t border-border pt-4 fluent:sm:grid-cols-2">
                        {referencedFiles.length > 0 && !filesVerified ? (
                          <div
                            role="status"
                            className="flex flex-wrap items-center gap-2 text-sm fluent:col-span-full"
                          >
                            {fileAccess.isFetching
                              ? t("jobs.checkingFiles")
                              : t("jobs.invalidFiles", {
                                  fields: [...invalidFileSlots].join(", "),
                                })}
                            {!fileAccess.isFetching ? (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => void fileAccess.refetch()}
                              >
                                {t("common.retry")}
                              </Button>
                            ) : null}
                          </div>
                        ) : null}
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
                        {hasUnboundInputs(selectedUsecase) ? (
                          <p className="text-sm text-status-failed" role="alert">
                            {t("jobs.usecase.unboundInputs")}
                          </p>
                        ) : null}
                        {datasetInputs(selectedUsecase).map((input) => (
                          <div className="space-y-1 fluent:col-span-full" key={input.descriptor}>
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
                              onChange={(next) =>
                                setUsecaseDataInputs((current) => {
                                  if (next) return { ...current, [input.descriptor]: next };
                                  const updated = { ...current };
                                  delete updated[input.descriptor];
                                  return updated;
                                })
                              }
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
              <TabsContent value="command" className="space-y-3 pt-1 sm:space-y-4 sm:pt-3">
                <div className="block space-y-1">
                  <label
                    htmlFor="submit-job-command-input"
                    className="text-xs font-medium uppercase text-muted-foreground"
                  >
                    {t("jobs.commandLabel")}
                  </label>
                  <Textarea
                    id="submit-job-command-input"
                    rows={3}
                    value={command}
                    onChange={(e) => setCommand(e.target.value)}
                    className="font-mono text-xs fluent:min-h-20 fluent:bg-background fluent:p-2 fluent:text-sm fluent:sm:min-h-28 fluent:sm:p-3"
                    data-testid="submit-job-command"
                  />
                </div>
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
                      data-testid="submit-command-workdir-open"
                    >
                      <FilePlus2 />
                      {t("jobs.commandWorkdir.manageFiles", {
                        defaultValue: "Manage files",
                      })}
                    </Button>
                  </div>
                  {commandWorkdirEntries.length > 0 || commandWorkdirFolders.length > 0 ? (
                    <CommandWorkdirPreviewTree
                      entries={commandWorkdirEntries}
                      folders={commandWorkdirFolders}
                      t={t}
                    />
                  ) : null}
                </div>
              </TabsContent>
            </Tabs>
            <div className="block space-y-1">
              <label
                htmlFor="submit-job-name-input"
                className="text-xs font-medium uppercase text-muted-foreground"
              >
                {t("jobs.nameLabel")}
              </label>
              <Input
                id="submit-job-name-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("jobs.namePlaceholder")}
                data-testid="submit-job-name"
                required
              />
            </div>
            <div className="grid grid-cols-2 gap-2 sm:gap-3 fluent:border-t fluent:border-border fluent:pt-2 fluent:sm:pt-4">
              <h3 className="hidden fluent:flex items-center gap-2 col-span-2 font-semibold">
                <Cpu className="size-5 text-brand" aria-hidden="true" />
                {t("jobs.importJson.resources")}
              </h3>
              <div className="block space-y-1">
                <label
                  htmlFor="submit-job-cpus-input"
                  className="text-xs font-medium uppercase text-muted-foreground"
                >
                  {t("jobs.cpusLabel")}
                </label>
                <Input
                  id="submit-job-cpus-input"
                  type="number"
                  min={1}
                  required
                  value={cpuInput}
                  onChange={(event) => setCpuInput(event.target.value)}
                  data-testid="submit-job-cpus"
                />
              </div>
              <div className="block space-y-1">
                <label
                  htmlFor="submit-job-memory-input"
                  className="text-xs font-medium uppercase text-muted-foreground"
                >
                  {t("jobs.memoryLabel")}
                </label>
                <Input
                  id="submit-job-memory-input"
                  type="number"
                  presets={[256, 512, 1024, 2048, 4096, 8192, 16384]}
                  min={64}
                  required
                  value={memoryInput}
                  onChange={(event) => setMemoryInput(event.target.value)}
                  data-testid="submit-job-memory"
                />
              </div>
            </div>
            {!validResources && (
              <p role="status" className="text-sm text-status-failed">
                {t("jobs.resourceInputHint")}
              </p>
            )}
            <fieldset className="min-w-0 space-y-2" data-testid="submit-job-queue">
              <legend className="text-xs font-medium uppercase text-muted-foreground">
                {t("jobs.queueLabel", { defaultValue: "Queue placement" })}
              </legend>
              <div className="grid gap-1 sm:grid-cols-3 sm:gap-2" role="radiogroup">
                <label className="flex min-h-11 min-w-0 items-center gap-2 border-b border-border px-3 text-sm">
                  <input
                    type="radio"
                    name="submit-job-placement"
                    checked={placementSelection.mode === "auto"}
                    onChange={() => {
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
                  <p className="text-xs text-muted-foreground" data-testid="submit-job-queue-help">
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
                      const labels = queue.federation
                        ? [queueDisplayName(queue)]
                        : [queueDisplayName(queue), queue.agentId, queue.schedulerType];
                      if (targetName && targetName !== queue.name) labels.push(targetName);
                      if (!queue.federation && queue.qos) labels.push(queue.qos);
                      return (
                        <option
                          key={queue.queueId}
                          value={queue.queueId}
                          disabled={eligibility.state === "blocked"}
                        >
                          {labels.join(", ")}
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
                    defaultValue: selectedQueueEligibility.reason ?? selectedQueueEligibility.state,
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
            <div className="border-t border-border pt-3">
              <PlacementPreviewPanel
                key={JSON.stringify([
                  mode,
                  selectedUsecaseId,
                  selectedVersion,
                  filesVerified,
                  placementSelection,
                ])}
                getJobSpec={getJobSpec}
                canPreview={canPreview}
              />
            </div>
          </form>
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
              setCommandWorkdirEntries(entries);
              setCommandWorkdirFolders(folders);
            }}
            onOpenChange={setCommandWorkdirOpen}
            open={commandWorkdirOpen}
            uploadPrefix={`jobs/command-drafts/${commandDraftId}`}
          />
        </SheetBody>
        <SheetFooter className="kq-submit-footer justify-end gap-2 fluent:[&>button:first-child]:mr-auto [&>button]:flex-initial [&>button]:px-3">
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            hidden={!draftStorageKey}
            onClick={() => {
              draftCleared.current = true;
              clearJobSubmitDraft(draftStorageKey);
              resetForm();
              setDraftRestored(false);
              onOpenChange(false);
            }}
          >
            {t("jobs.discardDraft", { defaultValue: "Discard and close" })}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            {t(draftStorageKey ? "common.close" : "common.cancel")}
          </Button>
          <Button
            type="submit"
            form="submit-job-form"
            aria-busy={busy}
            disabled={busy || !canPreview}
            data-testid="submit-job-confirm"
          >
            {busy ? <Loader2 className="animate-spin" /> : null}
            {t(sourceJob ? "jobs.reuse.submit" : "common.submit")}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
