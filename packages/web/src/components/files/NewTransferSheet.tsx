import {
  type NetDriveListItem,
  PERSONAL_CLOUD_ROOT,
  type Transfer,
  type TransferDirection,
} from "@kuintessence/shared/browser";
import { ArrowLeftFromLine, ArrowRightFromLine, Check, Loader2 } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { api } from "../../lib/api-client";
import { cn } from "../../lib/utils";
import type { AgentRow } from "../agents/AgentCard";
import { Button } from "../ui/button";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "../ui/sheet";
import { PathPickerField, type PathPickerSelection } from "./PathPickerSheet";
import { basenameFromPath } from "./path-picker-utils";
import { formatTransferStartError } from "./transfer-errors";

const DIRECTIONS: ReadonlyArray<{
  value: TransferDirection;
  icon: typeof ArrowRightFromLine;
  labelKey: string;
}> = [
  {
    value: "cloud_to_cluster",
    icon: ArrowRightFromLine,
    labelKey: "files.transfer.cloudToCluster.label",
  },
  {
    value: "cluster_to_cloud",
    icon: ArrowLeftFromLine,
    labelKey: "files.transfer.clusterToCloud.label",
  },
];

function appendBasename(directory: string, basename: string): string {
  if (!directory.trim()) return basename;
  const normalized = directory.trim();
  return `${normalized.replace(/\/$/, "")}/${basename}`;
}

function buildTargetPath(
  target: string,
  targetSelection: PathPickerSelection | null,
  basename: string,
): string {
  const normalized = target.trim();
  if (!basename) return normalized;
  if (targetSelection?.mode === "directory") return appendBasename(targetSelection.path, basename);
  if (normalized.endsWith("/")) return `${normalized}${basename}`;
  return normalized;
}

export interface NewTransferSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialDirection: TransferDirection;
  cloudObjects: NetDriveListItem[];
  cloudPrefix?: string;
  cloudListVerified: boolean;
  cloudSelected: string | null;
  clusterAgent: AgentRow | null;
  clusterAgents: AgentRow[];
  agentListError?: boolean;
  clusterPath: string;
  clusterPathVerified: boolean;
  clusterSelected: string | null;
  onCreated: (t: Transfer) => void;
}

export function NewTransferSheet({
  open,
  onOpenChange,
  initialDirection,
  cloudObjects,
  cloudPrefix = "",
  cloudListVerified,
  cloudSelected,
  clusterAgent,
  clusterAgents,
  agentListError = false,
  clusterPath,
  clusterPathVerified,
  clusterSelected,
  onCreated,
}: NewTransferSheetProps) {
  const { t } = useTranslation();
  const [direction, setDirection] = useState<TransferDirection>(initialDirection);
  const [sourceSelection, setSourceSelection] = useState<PathPickerSelection | null>(null);
  const [target, setTarget] = useState<string>("");
  const [targetSelection, setTargetSelection] = useState<PathPickerSelection | null>(null);
  const [busy, setBusy] = useState(false);
  const [clusterContextInvalidated, setClusterContextInvalidated] = useState(false);
  const [cloudSourceInvalidated, setCloudSourceInvalidated] = useState(false);
  const [fieldError, setFieldError] = useState<{
    field: "source" | "target";
    message: string;
  } | null>(null);
  const pendingRef = useRef(false);
  const initializedDirection = useRef<TransferDirection | null>(null);
  const previousClusterContext = useRef<string | null>(null);
  const hasVerifiedClusterContext = useRef(false);
  const hadCloudSource = useRef(false);

  const cloudObj = cloudObjects.find((o) => o.id === cloudSelected) ?? null;
  const cloudObjKey = cloudObj?.path ?? null;
  const clusterAgentId = clusterAgent?.agentId ?? null;
  const clusterAgentSiteName = clusterAgent?.siteName ?? null;
  const clusterContext = JSON.stringify({
    agentId: clusterAgentId,
    siteId: clusterAgentSiteName,
    path: clusterPath,
    verified: clusterPathVerified,
    selected: clusterSelected,
  });
  const pageClusterSource = clusterSelected
    ? `${clusterPath.replace(/\/$/, "")}/${clusterSelected}`
    : "";
  const sourcePath =
    sourceSelection?.path ??
    (direction === "cloud_to_cluster" ? (cloudObj?.path ?? "") : pageClusterSource);
  const cloudSource =
    sourceSelection?.location === "cloud"
      ? cloudObjects.find(
          (object) => object.id === sourceSelection.id && object.path === sourceSelection.path,
        )
      : cloudObj;
  const cloudSourceUsable = cloudSource?.canUse === true;
  const sourceLabel =
    sourcePath ||
    (direction === "cloud_to_cluster"
      ? t("files.transfer.pickCloudObjectPlaceholder")
      : t("files.transfer.pickClusterFilePlaceholder"));
  const sourceName = basenameFromPath(sourcePath);
  const finalTarget = buildTargetPath(target, targetSelection, sourceName);
  const executionAgentId =
    direction === "cloud_to_cluster"
      ? (targetSelection?.agentId ?? clusterAgent?.agentId)
      : (sourceSelection?.agentId ?? clusterAgent?.agentId);
  const executionSiteId =
    direction === "cloud_to_cluster"
      ? (targetSelection?.siteId ?? clusterAgent?.siteName)
      : (sourceSelection?.siteId ?? clusterAgent?.siteName);
  const executionAgentAvailable = clusterAgents.some(
    (agent) =>
      agent.agentId === executionAgentId &&
      agent.siteName === executionSiteId &&
      agent.status.toLowerCase() === "online",
  );
  const clusterContextBlocked = clusterContextInvalidated || !executionAgentAvailable;
  const executionClusterLabel =
    clusterAgent && clusterAgent.agentId === executionAgentId
      ? `${clusterAgent.siteName} (${clusterAgent.schedulerType} ${clusterAgent.schedulerVersion})`
      : (executionSiteId ?? executionAgentId ?? "—");

  useEffect(() => {
    if (!open) {
      initializedDirection.current = null;
      previousClusterContext.current = null;
      hasVerifiedClusterContext.current = false;
      return;
    }
    setDirection(initialDirection);
    setSourceSelection(null);
    setTargetSelection(null);
    initializedDirection.current = null;
  }, [open, initialDirection]);

  useEffect(() => {
    if (!open || initializedDirection.current === direction) return;
    initializedDirection.current = direction;
    setFieldError(null);
    hasVerifiedClusterContext.current = clusterPathVerified;
    setSourceSelection(null);
    setTargetSelection(null);
    setClusterContextInvalidated(false);
    setCloudSourceInvalidated(false);
    hadCloudSource.current = direction === "cloud_to_cluster" && Boolean(cloudObjKey);
    if (direction === "cloud_to_cluster") {
      if (clusterPathVerified && clusterAgentId && clusterAgentSiteName) {
        setTarget(`${clusterPath.replace(/\/$/, "")}/`);
        setTargetSelection({
          location: "cluster",
          mode: "directory",
          path: clusterPath.replace(/\/$/, "") || "/",
          agentId: clusterAgentId,
          siteId: clusterAgentSiteName,
          name: basenameFromPath(clusterPath) || "/",
        });
      } else {
        setTarget("");
        setClusterContextInvalidated(true);
      }
    } else if (cloudObjKey) {
      setTarget(cloudObjKey.replace(/[^/]+$/, ""));
    } else {
      const useCurrentFolder =
        cloudPrefix.startsWith(PERSONAL_CLOUD_ROOT) || cloudPrefix.startsWith("uploads/");
      setTarget(useCurrentFolder ? cloudPrefix : "uploads/");
    }
  }, [
    open,
    direction,
    clusterPath,
    clusterPathVerified,
    clusterAgentId,
    clusterAgentSiteName,
    cloudPrefix,
    cloudObjKey,
  ]);

  useEffect(() => {
    if (!open) {
      previousClusterContext.current = null;
      return;
    }
    if (previousClusterContext.current === null) {
      previousClusterContext.current = clusterContext;
      return;
    }
    if (previousClusterContext.current === clusterContext) return;
    previousClusterContext.current = clusterContext;
    if (!hasVerifiedClusterContext.current && clusterPathVerified) {
      hasVerifiedClusterContext.current = true;
      if (direction === "cloud_to_cluster" && clusterAgentId && clusterAgentSiteName) {
        setTarget(`${clusterPath.replace(/\/$/, "")}/`);
        setTargetSelection({
          location: "cluster",
          mode: "directory",
          path: clusterPath.replace(/\/$/, "") || "/",
          agentId: clusterAgentId,
          siteId: clusterAgentSiteName,
          name: basenameFromPath(clusterPath) || "/",
        });
        setClusterContextInvalidated(false);
      }
      return;
    }
    if (direction === "cloud_to_cluster") {
      setTargetSelection(null);
      setTarget("");
    } else {
      setSourceSelection(null);
    }
    setClusterContextInvalidated(true);
  }, [
    open,
    direction,
    clusterContext,
    clusterPath,
    clusterPathVerified,
    clusterAgentId,
    clusterAgentSiteName,
  ]);

  const pickSource = (selection: PathPickerSelection) => {
    if (fieldError?.field === "source") setFieldError(null);
    setSourceSelection(selection);
    if (direction === "cloud_to_cluster" && selection.location === "cloud") {
      hadCloudSource.current = true;
      setCloudSourceInvalidated(false);
    }
    if (direction === "cluster_to_cloud" && selection.location === "cluster") {
      setClusterContextInvalidated(false);
    }
  };

  useEffect(() => {
    if (!open || executionAgentAvailable) return;
    setClusterContextInvalidated(true);
    if (direction === "cloud_to_cluster") {
      setTargetSelection(null);
      setTarget("");
    } else {
      setSourceSelection(null);
    }
  }, [open, direction, executionAgentAvailable]);

  const pickTarget = (selection: PathPickerSelection) => {
    if (fieldError?.field === "target") setFieldError(null);
    setTargetSelection(selection);
    setTarget(selection.path);
    if (direction === "cloud_to_cluster" && selection.location === "cluster") {
      setClusterContextInvalidated(false);
    }
  };

  useEffect(() => {
    if (!open || direction !== "cloud_to_cluster") return;
    const pickerSource = sourceSelection?.location === "cloud" ? sourceSelection : null;
    const hasCloudSource = Boolean(pickerSource || cloudObjKey);
    if (hasCloudSource) hadCloudSource.current = true;
    if (!cloudListVerified) {
      if (pickerSource) setSourceSelection(null);
      if (hasCloudSource || hadCloudSource.current) setCloudSourceInvalidated(true);
      return;
    }
    if (hasCloudSource && !cloudSourceUsable) {
      setSourceSelection(null);
      setCloudSourceInvalidated(true);
      return;
    }
    if (hadCloudSource.current && !hasCloudSource) {
      setCloudSourceInvalidated(true);
    }
  }, [open, direction, cloudListVerified, cloudSourceUsable, cloudObjKey, sourceSelection]);

  const cloudContextBlocked =
    !cloudListVerified ||
    (direction === "cloud_to_cluster" &&
      (cloudSourceInvalidated || (Boolean(sourcePath) && !cloudSourceUsable)));

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (pendingRef.current) return;
    if (clusterContextBlocked) {
      toast.error(t("files.transfer.clusterContextChanged"));
      return;
    }
    if (!cloudListVerified) {
      toast.error(t("files.transfer.cloudContextUnavailable"));
      return;
    }
    if (direction === "cloud_to_cluster" && cloudContextBlocked) {
      toast.error(t("files.transfer.cloudSourceChanged"));
      return;
    }
    function invalid(field: "source" | "target", message: string) {
      setFieldError({ field, message });
      e.currentTarget.querySelector<HTMLButtonElement>(`button[name="${field}"]`)?.focus();
    }
    if (!sourcePath) {
      invalid(
        "source",
        direction === "cloud_to_cluster"
          ? t("files.transfer.pickCloudObjectFirst")
          : t("files.transfer.pickClusterFileFirst"),
      );
      return;
    }
    if (direction === "cloud_to_cluster" && !cloudObj && sourceSelection?.location !== "cloud") {
      invalid("source", t("files.transfer.pickCloudObjectOnLeft"));
      return;
    }
    if (
      direction === "cluster_to_cloud" &&
      !clusterSelected &&
      sourceSelection?.location !== "cluster"
    ) {
      invalid("source", t("files.transfer.pickClusterFileOnRight"));
      return;
    }
    if (!target.trim() && targetSelection?.path !== "") {
      invalid("target", t("files.transfer.targetRequired"));
      return;
    }
    if (direction === "cloud_to_cluster" && targetSelection?.location !== "cluster") {
      invalid("target", t("files.transfer.pickClusterTargetDirectory"));
      return;
    }
    pendingRef.current = true;
    setBusy(true);
    try {
      const source = sourcePath;
      const totalBytes = direction === "cloud_to_cluster" ? cloudSource?.size : undefined;
      const sourceFileId = direction === "cloud_to_cluster" ? cloudSource?.id : undefined;
      const normalizedTarget = finalTarget;
      const t = await api.post<Transfer>("/files/transfers", {
        direction,
        source,
        target: normalizedTarget,
        ...(sourceFileId ? { sourceFileId } : {}),
        agentId: executionAgentId,
        siteId: executionSiteId,
        totalBytes,
      });
      onCreated(t);
      onOpenChange(false);
    } catch (err) {
      toast.error(formatTransferStartError(err, t));
    } finally {
      pendingRef.current = false;
      setBusy(false);
    }
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(nextOpen) => (!pendingRef.current ? onOpenChange(nextOpen) : undefined)}
    >
      <SheetContent data-testid="files-new-transfer" dismissible={!busy}>
        <SheetHeader>
          <SheetTitle>{t("files.transfer.newTitle")}</SheetTitle>
          <SheetDescription className="sr-only">
            {t("files.transfer.newDescription")}
          </SheetDescription>
        </SheetHeader>
        <SheetBody>
          <form
            id="files-new-transfer-form"
            onSubmit={onSubmit}
            className="space-y-4"
            data-testid="files-new-transfer-form"
          >
            <fieldset disabled={busy} className="min-w-0 space-y-4 disabled:opacity-70">
              <div className="grid grid-cols-2 gap-2">
                {DIRECTIONS.map((option) => {
                  const Icon = option.icon;
                  const selected = direction === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      data-testid={`files-direction-${option.value}`}
                      aria-pressed={selected}
                      onClick={() => setDirection(option.value)}
                      className={cn(
                        "flex min-h-11 items-center justify-center gap-2 rounded-md border px-2 py-2 text-sm font-medium",
                        selected
                          ? "border-brand bg-brand-soft text-brand"
                          : "border-input hover:bg-muted",
                      )}
                    >
                      <Icon className="hidden size-4 shrink-0 sm:block" aria-hidden />
                      {t(option.labelKey)}
                      {selected && <Check aria-hidden className="size-4 shrink-0" />}
                    </button>
                  );
                })}
              </div>

              <div className="kq-form-field">
                <span className="kq-field-label">{t("files.transfer.source")}</span>
                <PathPickerField
                  name="source"
                  error={fieldError?.field === "source" ? fieldError.message : undefined}
                  value={sourceLabel}
                  testId="files-new-transfer-source"
                  mode="file"
                  locations={[direction === "cloud_to_cluster" ? "cloud" : "cluster"]}
                  initialLocation={direction === "cloud_to_cluster" ? "cloud" : "cluster"}
                  initialCloudPrefix={
                    direction === "cloud_to_cluster" && sourcePath
                      ? sourcePath.replace(/[^/]+$/, "")
                      : ""
                  }
                  initialClusterPath={
                    sourceSelection?.location === "cluster"
                      ? sourceSelection.path.replace(/\/[^/]*$/, "") || "/"
                      : clusterPath
                  }
                  initialAgentId={
                    sourceSelection?.location === "cluster"
                      ? sourceSelection.agentId
                      : clusterAgent?.agentId
                  }
                  title={t("files.transfer.selectSourceTitle")}
                  description={t("files.transfer.selectSourceDescription")}
                  onSelect={pickSource}
                />
                {cloudContextBlocked && direction === "cloud_to_cluster" && (
                  <p
                    className="text-xs text-status-failed"
                    role="alert"
                    data-testid="files-new-transfer-cloud-context-invalid"
                  >
                    {cloudListVerified
                      ? t("files.transfer.cloudSourceChanged")
                      : t("files.transfer.cloudContextUnavailable")}
                  </p>
                )}
              </div>

              <div className="kq-form-field">
                <span className="kq-field-label">{t("files.transfer.executionCluster")}</span>
                {executionAgentId && (
                  <div
                    data-testid="files-new-transfer-execution-cluster"
                    className="[overflow-wrap:anywhere]"
                  >
                    {executionClusterLabel}
                  </div>
                )}
                {clusterContextBlocked && (
                  <p
                    className={cn(
                      "text-sm",
                      agentListError || executionAgentId
                        ? "text-status-failed"
                        : "text-muted-foreground",
                    )}
                    role={agentListError || executionAgentId ? "alert" : "status"}
                    data-testid="files-new-transfer-cluster-context-invalid"
                  >
                    {agentListError
                      ? t("files.clusterAgentsLoadFailed")
                      : !clusterAgents.length
                        ? t("files.clusterNoAgent")
                        : t("files.transfer.clusterContextChanged")}
                  </p>
                )}
              </div>

              <div className="kq-form-field">
                <span className="kq-field-label">{t("files.transfer.targetPath")}</span>
                <PathPickerField
                  name="target"
                  error={fieldError?.field === "target" ? fieldError.message : undefined}
                  value={target}
                  testId="files-new-transfer-target"
                  mode="directory"
                  locations={[direction === "cloud_to_cluster" ? "cluster" : "cloud"]}
                  initialLocation={direction === "cloud_to_cluster" ? "cluster" : "cloud"}
                  initialCloudPrefix={direction === "cluster_to_cloud" ? target : "uploads/"}
                  initialClusterPath={
                    targetSelection?.location === "cluster" ? targetSelection.path : clusterPath
                  }
                  initialAgentId={
                    targetSelection?.location === "cluster"
                      ? targetSelection.agentId
                      : clusterAgent?.agentId
                  }
                  title={t("files.transfer.selectTargetTitle")}
                  description={t("files.transfer.selectTargetDescription")}
                  onSelect={pickTarget}
                />
                {cloudContextBlocked && direction === "cluster_to_cloud" ? (
                  <p
                    className="text-xs text-status-failed"
                    role="alert"
                    data-testid="files-new-transfer-cloud-context-invalid"
                  >
                    {t("files.transfer.cloudContextUnavailable")}
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {direction === "cloud_to_cluster"
                      ? t("files.transfer.clusterTargetPathHelp")
                      : t("files.transfer.targetPathHelp")}
                  </p>
                )}
              </div>

              {!clusterContextBlocked && !cloudContextBlocked && (
                <div
                  className="kq-form-field border-t border-border pt-4"
                  data-testid="files-new-transfer-summary"
                >
                  <h3 className="kq-field-label">{t("files.transfer.summary")}</h3>
                  {!sourcePath ? (
                    <p className="text-muted-foreground">
                      {direction === "cloud_to_cluster"
                        ? t("files.transfer.pickCloudObjectFirst")
                        : t("files.transfer.pickClusterFileFirst")}
                    </p>
                  ) : !finalTarget || (direction === "cloud_to_cluster" && !targetSelection) ? (
                    <p className="text-muted-foreground">{t("files.transfer.targetRequired")}</p>
                  ) : (
                    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-3">
                      <dt className="text-muted-foreground">{t("files.transfer.summaryTarget")}</dt>
                      <dd className="font-mono text-xs leading-5 [overflow-wrap:anywhere]">
                        {finalTarget}
                      </dd>
                    </dl>
                  )}
                </div>
              )}
            </fieldset>
          </form>
        </SheetBody>
        <SheetFooter className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={busy}
          >
            {t("files.transfer.cancel")}
          </Button>
          <Button
            type="submit"
            form="files-new-transfer-form"
            disabled={busy || clusterContextBlocked || cloudContextBlocked}
            data-testid="files-new-transfer-submit"
          >
            {busy ? <Loader2 className="animate-spin" /> : null}
            {busy ? t("files.transfer.starting") : t("files.transfer.start")}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
