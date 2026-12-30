import {
  type JobDataInputs,
  JobDataInputsSchema,
  type JobUsecaseInputs,
  JobUsecaseInputsSchema,
  StagePathSchema,
} from "@kuintessence/shared/browser";
import type { PlacementSelection } from "./queue-selection";

const DRAFT_VERSION = 2;
const DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DRAFT_KEY_PREFIX = "kq.job-submit-draft";

export type JobSubmitDraftMode = "command" | "usecase";

export interface JobSubmitDraftWorkdirEntry {
  id: string;
  source: "cloud" | "upload";
  fileMetadataId: string;
  fileMetadataName: string;
  cloudPath: string;
  stagePath: string;
  size: number | null;
}

export interface UsecaseDraft {
  id: string;
  version: string;
  inputs: JobUsecaseInputs;
  dataInputs: JobDataInputs;
}

export interface JobSubmitDraft {
  mode: JobSubmitDraftMode;
  name: string;
  command: string;
  cpus: number | string;
  memMb: number | string;
  gpus?: number | string;
  nodeCount?: number | string;
  wallTimeSec?: number | string;
  placementSelection: PlacementSelection;
  legacyQueueId?: string;
  nativeProfileJobId?: string;
  selectedUsecaseId: string | null;
  selectedUsecaseVersion?: string;
  otherUsecases?: UsecaseDraft[];
  usecaseInputs: JobUsecaseInputs;
  usecaseDataInputs: JobDataInputs;
  commandWorkdirEntries: JobSubmitDraftWorkdirEntry[];
  commandWorkdirFolders: string[];
}

interface StoredJobSubmitDraft extends JobSubmitDraft {
  version: number;
  savedAt: number;
}

const SENSITIVE_INPUT_DESCRIPTOR =
  /(token|secret|password|passphrase|credential|authorization|(?:api|private|access|ssh)[_-]?key)/i;
const PRESIGNED_URL_MARKER = /(?:[?&](?:x-amz-|signature=|token=)|[?&]se=)/i;
const SENSITIVE_COMMAND_MARKER =
  /(?:--(?:token|secret|password|credential|api[_-]?key)\b|(?:token|secret|password|credential|api[_-]?key)\s*=)/i;

function containsPersistableSecret(value: string): boolean {
  return (
    PRESIGNED_URL_MARKER.test(value) ||
    SENSITIVE_COMMAND_MARKER.test(value) ||
    /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+\S+/i.test(value)
  );
}

export function sensitiveJobInput(descriptor: string, value: unknown): boolean {
  return (
    SENSITIVE_INPUT_DESCRIPTOR.test(descriptor) ||
    (typeof value === "string" && containsPersistableSecret(value))
  );
}

function hasSensitiveDraftValue(draft: JobSubmitDraft): boolean {
  if (containsPersistableSecret(draft.command)) return true;
  const inputs = [draft.usecaseInputs, ...(draft.otherUsecases ?? []).map((item) => item.inputs)];
  return inputs.some((values) =>
    Object.entries(values).some(([descriptor, value]) => sensitiveJobInput(descriptor, value)),
  );
}

export function jobSubmitDraftStorageKey(input: {
  email: string | null;
  organizationId: string | null;
}): string | null {
  if (!input.email) return null;
  return `${DRAFT_KEY_PREFIX}:${encodeURIComponent(input.email)}:${input.organizationId ?? "personal"}`;
}

export function loadJobSubmitDraft(key: string | null): JobSubmitDraft | null {
  if (!key || typeof sessionStorage === "undefined") return null;
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const stored = parseStoredDraft(JSON.parse(raw) as unknown);
    if (!stored || Date.now() - stored.savedAt > DRAFT_TTL_MS) {
      clearJobSubmitDraft(key);
      return null;
    }
    return {
      mode: stored.mode,
      name: stored.name,
      command: stored.command,
      cpus: stored.cpus,
      memMb: stored.memMb,
      gpus: stored.gpus,
      nodeCount: stored.nodeCount,
      wallTimeSec: stored.wallTimeSec,
      placementSelection: stored.placementSelection,
      ...(stored.nativeProfileJobId ? { nativeProfileJobId: stored.nativeProfileJobId } : {}),
      ...(stored.legacyQueueId ? { legacyQueueId: stored.legacyQueueId } : {}),
      selectedUsecaseId: stored.selectedUsecaseId,
      selectedUsecaseVersion: stored.selectedUsecaseVersion,
      otherUsecases: stored.otherUsecases,
      usecaseInputs: stored.usecaseInputs,
      usecaseDataInputs: stored.usecaseDataInputs,
      commandWorkdirEntries: stored.commandWorkdirEntries,
      commandWorkdirFolders: stored.commandWorkdirFolders,
    };
  } catch {
    clearJobSubmitDraft(key);
    return null;
  }
}

export function saveJobSubmitDraft(key: string | null, draft: JobSubmitDraft): boolean {
  if (!key || typeof sessionStorage === "undefined") return false;
  const parsed = parseDraft(draft);
  if (!parsed || hasSensitiveDraftValue(parsed)) {
    clearJobSubmitDraft(key);
    return false;
  }
  const stored: StoredJobSubmitDraft = {
    ...parsed,
    version: DRAFT_VERSION,
    savedAt: Date.now(),
  };
  try {
    sessionStorage.setItem(key, JSON.stringify(stored));
    return true;
  } catch {
    return false;
  }
}

export function clearJobSubmitDraft(key: string | null): void {
  if (!key || typeof sessionStorage === "undefined") return;
  sessionStorage.removeItem(key);
  sessionStorage.removeItem(`${key}:submission`);
}

function parseStoredDraft(value: unknown): StoredJobSubmitDraft | null {
  if (!isRecord(value) || !isFiniteNumber(value.savedAt)) {
    return null;
  }
  if (value.version === DRAFT_VERSION) {
    const draft = parseDraft(value);
    return draft ? { ...draft, version: DRAFT_VERSION, savedAt: value.savedAt } : null;
  }
  if (value.version !== 1) return null;
  const legacy = parseLegacyDraft(value);
  return legacy ? { ...legacy, version: DRAFT_VERSION, savedAt: value.savedAt } : null;
}

function parseDraft(value: unknown): JobSubmitDraft | null {
  if (!isRecord(value)) return null;
  if (
    (value.mode !== "command" && value.mode !== "usecase") ||
    !isStringWithin(value.name, 255) ||
    !isStringWithin(value.command, 100_000) ||
    !isResourceInput(value.cpus) ||
    !isResourceInput(value.memMb) ||
    (value.gpus !== undefined && !isResourceInput(value.gpus)) ||
    (value.nodeCount !== undefined && !isResourceInput(value.nodeCount)) ||
    (value.wallTimeSec !== undefined && !isResourceInput(value.wallTimeSec)) ||
    !isPlacementSelection(value.placementSelection) ||
    !(value.selectedUsecaseId === null || isStringWithin(value.selectedUsecaseId, 255)) ||
    !Array.isArray(value.commandWorkdirEntries) ||
    !value.commandWorkdirEntries.every(isWorkdirEntry) ||
    !Array.isArray(value.commandWorkdirFolders) ||
    !value.commandWorkdirFolders.every(isStagePath)
  ) {
    return null;
  }
  const usecaseInputs = JobUsecaseInputsSchema.safeParse(value.usecaseInputs);
  const usecaseDataInputs = JobDataInputsSchema.safeParse(value.usecaseDataInputs);
  if (!usecaseInputs.success || !usecaseDataInputs.success) return null;
  return {
    mode: value.mode,
    name: value.name,
    command: value.command,
    cpus: value.cpus,
    memMb: value.memMb,
    gpus: value.gpus,
    nodeCount: value.nodeCount,
    wallTimeSec: value.wallTimeSec,
    placementSelection: value.placementSelection,
    ...(typeof value.nativeProfileJobId === "string" &&
    /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value.nativeProfileJobId) &&
    value.placementSelection.mode !== "auto"
      ? { nativeProfileJobId: value.nativeProfileJobId }
      : {}),
    ...(isStringWithin(value.legacyQueueId, 255) && value.legacyQueueId
      ? { legacyQueueId: value.legacyQueueId }
      : {}),
    selectedUsecaseId: value.selectedUsecaseId,
    selectedUsecaseVersion: isStringWithin(value.selectedUsecaseVersion, 255)
      ? value.selectedUsecaseVersion
      : undefined,
    otherUsecases: Array.isArray(value.otherUsecases)
      ? value.otherUsecases.flatMap(parseUsecaseDraft)
      : undefined,
    usecaseInputs: usecaseInputs.data,
    usecaseDataInputs: usecaseDataInputs.data,
    commandWorkdirEntries: value.commandWorkdirEntries,
    commandWorkdirFolders: value.commandWorkdirFolders,
  };
}

function parseUsecaseDraft(value: unknown): UsecaseDraft[] {
  if (!isRecord(value) || !isStringWithin(value.id, 255) || !isStringWithin(value.version, 255)) {
    return [];
  }
  const inputs = JobUsecaseInputsSchema.safeParse(value.inputs);
  const dataInputs = JobDataInputsSchema.safeParse(value.dataInputs);
  if (!inputs.success || !dataInputs.success) return [];
  if (Object.entries(inputs.data).some(([key, input]) => sensitiveJobInput(key, input))) return [];
  return [
    { id: value.id, version: value.version, inputs: inputs.data, dataInputs: dataInputs.data },
  ];
}

function parseLegacyDraft(value: Record<string, unknown>): JobSubmitDraft | null {
  const queueId = value.queueId;
  if (!isStringWithin(queueId, 255)) return null;
  const parsed = parseDraft({
    ...value,
    placementSelection: queueId ? { mode: "named", queueId } : { mode: "auto" },
    ...(queueId ? { legacyQueueId: queueId } : {}),
  });
  return parsed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

// Keep partially edited numeric fields in drafts. Submission validates the actual limits.
function isResourceInput(value: unknown): value is number | string {
  return isFiniteNumber(value) || (typeof value === "string" && /^[0-9eE.+-]{0,64}$/.test(value));
}

function isStringWithin(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max;
}

function isPlacementSelection(value: unknown): value is PlacementSelection {
  if (!isRecord(value)) return false;
  if (value.mode === "auto") return true;
  return (value.mode === "default" || value.mode === "named") && isStringWithin(value.queueId, 255);
}

function isStagePath(value: unknown): value is string {
  return StagePathSchema.safeParse(value).success;
}

function isWorkdirEntry(value: unknown): value is JobSubmitDraftWorkdirEntry {
  if (!isRecord(value)) return false;
  return (
    isStringWithin(value.id, 255) &&
    (value.source === "cloud" || value.source === "upload") &&
    isStringWithin(value.fileMetadataId, 255) &&
    isStringWithin(value.fileMetadataName, 255) &&
    isStringWithin(value.cloudPath, 2_048) &&
    isStagePath(value.stagePath) &&
    (value.size === null || (isFiniteNumber(value.size) && value.size >= 0))
  );
}
