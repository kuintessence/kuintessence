import {
  apiErrorReason,
  type ClusterEntry,
  type NetDriveListItem,
  NetDrivePathSchema,
  type StorageQuotaSummary,
  type Transfer,
  type TransferDirection,
} from "@kuintessence/shared/browser";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftFromLine,
  ArrowRightFromLine,
  ChevronDown,
  ChevronUp,
  DatabaseZap,
  ListChecks,
  Plus,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useActiveOrganizationId } from "../../lib/active-organization";
import { ApiError, api, downloadAuthedFile, uploadFileToNetDrive } from "../../lib/api-client";
import { type CloudLocation, savedCloudLocation } from "../../lib/cloud-browser-history";
import { listAllNetDriveFiles, netDriveFilesKey } from "../../lib/netdrive-client";
import { useReloadSnapshot } from "../../lib/use-list-history";
import { useWorkspaceGuard } from "../../lib/use-workspace-guard";
import { toUserFacingError } from "../../lib/user-facing-error";
import type { AgentRow } from "../agents/AgentCard";
import { ListPageHeader } from "../ListPageHeader";
import { Button } from "../ui/button";
import { PageShell } from "../ui/page";
import { CloudPane, type CloudPaneEntry } from "./CloudPane";
import { ClusterPane } from "./ClusterPane";
import { DeleteCloudFileDialog } from "./DeleteCloudFileDialog";
import { MoveCloudFileDialog } from "./MoveCloudFileDialog";
import { NewTransferSheet } from "./NewTransferSheet";
import {
  canNavigateClusterUp,
  findClusterRoot,
  fmtBytes,
  formatQuota,
  isClusterPathWithinRoots,
  parentCloudPrefix,
} from "./path-picker-utils";
import { StorageQuotaRequestDialog } from "./StorageQuotaRequestDialog";
import { TransfersTray } from "./TransfersTray";
import { uploadFailure } from "./transfer-errors";

interface ClusterResp {
  entries: ClusterEntry[];
  siteId: string;
  path: string | null;
  roots?: string[];
}
interface TransfersResp {
  transfers: Transfer[];
}
interface NetDriveDownloadUrlResp {
  success: true;
  data: {
    downloadUrl: string;
    expiresAt: string;
  };
}

const TERMINAL_TRANSFER_STATES = new Set(["succeeded", "failed", "cancelled"]);

export function FilesPage({
  historyFolder,
  historyEntry,
  onBrowseFolder,
  onLookupDataset,
  quotaRequest,
  onClearQuotaRequest,
}: {
  historyFolder?: CloudLocation;
  historyEntry?: string;
  onBrowseFolder?: (prefix: string, selected?: string) => void;
  onLookupDataset?: (query: string) => void;
  quotaRequest?: string;
  onClearQuotaRequest?: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const activeOrganizationId = useActiveOrganizationId();
  const initialSearch = useMemo(() => new URLSearchParams(window.location.search), []);
  const reloadedSelection = useReloadSnapshot(
    "cloudSelection",
    "/files",
    (): { selected: string | null; prefix: string } => ({
      selected: cloudSelected,
      prefix: cloudPrefix,
    }),
  );
  // A cleared selection must win over the original job link on reload.
  const [cloudSelected, setCloudSelected] = useState<string | null>(
    reloadedSelection ? reloadedSelection.selected : initialSearch.get("cloudFileId"),
  );
  const [missingCloudFile, setMissingCloudFile] = useState(false);
  const [clusterSelected, setClusterSelected] = useState<string | null>(null);
  const [agentId, setAgentId] = useState<string>("");
  const [requestedClusterPath, setRequestedClusterPath] = useState("");
  const [selectedClusterRoot, setSelectedClusterRoot] = useState("");
  const [knownClusterRoots, setKnownClusterRoots] = useState<string[]>([]);
  const [cloudPrefix, setCloudPrefix] = useState<string>(() =>
    normalizeCloudPrefix(
      reloadedSelection?.prefix ??
        savedCloudLocation()?.prefix ??
        initialSearch.get("cloudPrefix") ??
        "",
    ),
  );
  const previousEntry = useRef(historyEntry ?? historyFolder);
  const [folderRevision, setFolderRevision] = useState(0);
  useEffect(() => {
    const entry = historyEntry ?? historyFolder;
    if (entry === previousEntry.current) return;
    previousEntry.current = entry;
    // Two history entries may show different searches in the very same folder.
    setFolderRevision((current) => current + 1);
    setCloudSelected(historyFolder?.selected ?? null);
    setMissingCloudFile(false);
    setCloudPrefix(normalizeCloudPrefix(historyFolder?.prefix ?? ""));
  }, [historyEntry, historyFolder]);
  const [newTransferOpen, setNewTransferOpen] = useState(false);
  const [transferDirection, setTransferDirection] = useState<TransferDirection>("cloud_to_cluster");
  const [showTransfers, setShowTransfers] = useState(true);
  const [highlightTransferId, setHighlightTransferId] = useState<string | null>(null);
  const [quotaDialogOpen, setQuotaDialogOpen] = useState(false);
  const quotaButtonRef = useRef<HTMLButtonElement>(null);
  const [moveTarget, setMoveTarget] = useState<CloudPaneEntry | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CloudPaneEntry | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deletingCloudId, setDeletingCloudId] = useState<string | null>(null);
  const deletePendingRef = useRef<string | null>(null);
  const uploadPendingRef = useRef(false);
  const [failedUploads, setFailedUploads] = useState<
    Array<{
      file: File;
      prefix: string;
      path: string;
      message: string;
      retryable: boolean;
      toastId: string | number;
      current: () => boolean;
    }>
  >([]);
  function dismissUpload(path: string) {
    const previousError = failedUploads.find((entry) => entry.path === path);
    if (previousError?.toastId !== undefined) toast.dismiss(previousError.toastId);
    setFailedUploads((previous) => previous.filter((entry) => entry.path !== path));
  }
  const [uploadProgress, setUploadProgress] = useState<{
    current: number;
    total: number;
    name: string;
    prefix: string;
  } | null>(null);
  const seenFinishedTransfers = useRef(new Map<string, string | null>());

  const agentsQ = useQuery({
    queryKey: ["agents-list", activeOrganizationId],
    queryFn: () => api.get<{ agents: AgentRow[] }>("/agents"),
    refetchInterval: 30_000,
  });
  const onlineAgents = useMemo(
    () =>
      (agentsQ.isSuccess ? (agentsQ.data?.agents ?? []) : []).filter(
        (a) => a.status.toLowerCase() === "online",
      ),
    [agentsQ.data, agentsQ.isSuccess],
  );
  const selectedAgent = agentId
    ? (onlineAgents.find((a) => a.agentId === agentId) ?? null)
    : (onlineAgents[0] ?? null);

  useEffect(() => {
    if (!agentId && selectedAgent) setAgentId(selectedAgent.agentId);
  }, [agentId, selectedAgent]);

  const cloudQ = useQuery({
    queryKey: netDriveFilesKey(activeOrganizationId),
    staleTime: 0,
    queryFn: listAllNetDriveFiles,
    refetchInterval: 30_000,
  });
  const storageSummaryQ = useQuery({
    queryKey: ["storage-summary", "cloud", "global"],
    queryFn: () => api.get<StorageQuotaSummary>("/storage/summary?scope=cloud&scopeId=global"),
    refetchInterval: 30_000,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  const clusterQ = useQuery({
    queryKey: [
      "files-cluster",
      activeOrganizationId,
      selectedAgent?.agentId,
      selectedAgent?.siteName,
      requestedClusterPath,
    ],
    queryFn: () => {
      const query = new URLSearchParams({
        agentId: selectedAgent?.agentId ?? "",
        siteId: selectedAgent?.siteName ?? "default",
      });
      if (requestedClusterPath) query.set("path", requestedClusterPath);
      return api.get<ClusterResp>(`/files/cluster?${query.toString()}`);
    },
    enabled: !!selectedAgent,
    refetchInterval: 30_000,
  });
  const transfersQ = useQuery({
    queryKey: ["files-transfers", activeOrganizationId],
    queryFn: () => api.get<TransfersResp>("/files/transfers"),
    refetchInterval: 2_000,
  });
  const netdriveError = cloudQ.error instanceof ApiError ? cloudQ.error : null;
  const cloudListError = cloudQ.error instanceof Error ? cloudQ.error : null;
  const agentListError = agentsQ.error instanceof Error ? agentsQ.error : null;
  const clusterListError = clusterQ.error instanceof Error ? clusterQ.error : null;
  const netdriveDisabled =
    netdriveError?.code === "NETDRIVE_DISABLED" || netdriveError?.status === 404;
  const cloudActionsDisabled = cloudQ.isLoading || Boolean(cloudListError);
  const transferActionsDisabled = cloudActionsDisabled || netdriveDisabled;
  const clusterPath = selectedAgent ? requestedClusterPath || clusterQ.data?.path || "" : "";
  const responseClusterRoots = useMemo(
    () => clusterQ.data?.roots ?? (clusterQ.data?.path ? [clusterQ.data.path] : []),
    [clusterQ.data],
  );
  const clusterRoots = selectedAgent
    ? clusterQ.data
      ? responseClusterRoots
      : knownClusterRoots
    : [];
  const activeClusterRoot =
    selectedClusterRoot && clusterRoots.includes(selectedClusterRoot)
      ? selectedClusterRoot
      : findClusterRoot(clusterPath, clusterRoots);
  const clusterActionsDisabled =
    agentsQ.isLoading ||
    Boolean(agentListError) ||
    clusterQ.isLoading ||
    Boolean(clusterListError) ||
    !selectedAgent ||
    !clusterPath;

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["agents-list"] }),
      queryClient.invalidateQueries({ queryKey: ["files-cloud"] }),
      queryClient.invalidateQueries({ queryKey: ["files-cluster"] }),
      queryClient.invalidateQueries({ queryKey: ["files-transfers"] }),
      queryClient.invalidateQueries({ queryKey: ["storage-summary"] }),
    ]);
  };

  const cloudObjects = useMemo(() => cloudQ.data?.data.files ?? [], [cloudQ.data]);
  const isCurrentView = useWorkspaceGuard();
  function browseFolder(next: string) {
    if (onBrowseFolder) return onBrowseFolder(next);
    setMissingCloudFile(false);
    setCloudSelected(null);
    setCloudPrefix(next);
  }
  const handleUpload = async (files: FileList | File[], prefix: string, listing = cloudObjects) => {
    if (uploadPendingRef.current || cloudActionsDisabled) return;
    const batch = Array.from(files);
    if (batch.length === 0) return;
    const destinations = batch.map((file) => {
      const relative = file.webkitRelativePath || file.name;
      const path = `${prefix}/${relative}`;
      return { file, path, folder: path.slice(0, path.lastIndexOf("/")) };
    });
    const invalid = destinations.find(
      ({ file, path }) =>
        !path.endsWith(`/${file.name}`) || !NetDrivePathSchema.safeParse(path).success,
    );
    if (invalid) {
      toast.error(t("files.uploadInvalidPath", { path: invalid.path }), {
        description: t("files.invalidFolder"),
      });
      return;
    }
    uploadPendingRef.current = true;
    const existingPaths = new Map(
      listing.filter((entry) => entry.canDelete).map((entry) => [entry.path, entry.size]),
    );
    let lastUploadedPath: string | undefined;
    try {
      for (const [index, { file, path, folder }] of destinations.entries()) {
        if (!isCurrentView()) return;
        const oldSize = existingPaths.get(path);
        if (oldSize !== undefined) {
          const message =
            file.size === 0 && oldSize > 0 ? "files.confirmEmptyReplace" : "files.confirmReplace";
          if (!window.confirm(t(message, { path }))) continue;
        }
        setUploadProgress({
          current: index + 1,
          total: batch.length,
          name: file.name,
          prefix: folder,
        });
        try {
          const uploaded = await uploadFileToNetDrive(file, folder);
          if (!isCurrentView()) return;
          dismissUpload(path);
          existingPaths.set(uploaded.path, file.size);
          lastUploadedPath = uploaded.path;
          toast.success(t("files.uploadSucceeded", { name: uploaded.path }));
        } catch (err) {
          if (!isCurrentView()) return;
          const failure = uploadFailure(err, file, t);
          dismissUpload(path);
          const toastId = toast.error(failure.message);
          setFailedUploads((previous) => [
            ...previous.filter((entry) => entry.current()),
            { file, prefix, path, ...failure, toastId, current: isCurrentView },
          ]);
        }
      }
      if (!lastUploadedPath) {
        await queryClient.invalidateQueries({ queryKey: ["storage-summary"] });
        return;
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["files-cloud"] }),
        queryClient.invalidateQueries({ queryKey: ["storage-summary"] }),
        queryClient.invalidateQueries({ queryKey: ["data-market", "netdrive"] }),
        queryClient.invalidateQueries({ queryKey: ["job-files-netdrive"] }),
        queryClient.invalidateQueries({ queryKey: ["command-workdir-cloud-files"] }),
      ]);
      // Root uploads land in users/me. Reveal the committed location, unless
      // the user already browsed elsewhere while the transfer was running.
      if (!isCurrentView() || previousEntry.current !== (historyEntry ?? historyFolder)) return;
      const destination = parentCloudPrefix(lastUploadedPath);
      if (onBrowseFolder && destination !== cloudPrefix) {
        browseFolder(destination);
        return;
      }
      setCloudPrefix((current) => (current === cloudPrefix ? destination : current));
      setMissingCloudFile(false);
    } finally {
      uploadPendingRef.current = false;
      setUploadProgress(null);
    }
  };

  async function retryUpload(entry: (typeof failedUploads)[number]) {
    if (!entry.current() || uploadPendingRef.current) return;
    // A lost response may hide a completed upload. Recheck before replacing anything.
    uploadPendingRef.current = true;
    const result = await cloudQ.refetch().finally(() => {
      uploadPendingRef.current = false;
    });
    if (!entry.current()) return;
    if (!result.isSuccess) {
      toast.error(t("files.pathPicker.loadFailed"));
      return;
    }
    await handleUpload([entry.file], entry.prefix, result.data.data.files);
  }

  const clusterEntries = clusterQ.data?.entries ?? [];
  const selectedClusterEntry =
    clusterSelected && clusterQ.data?.path === clusterPath
      ? (clusterEntries.find((entry) => entry.kind === "file" && entry.name === clusterSelected) ??
        null)
      : null;
  const transfers = transfersQ.isSuccess ? (transfersQ.data?.transfers ?? []) : [];
  const transfersLoadError = transfersQ.error
    ? toUserFacingError(transfersQ.error, t("files.transfers.loadFailed"))
    : null;
  const activeTransferCount = transfers.filter(
    (t) => t.state === "queued" || t.state === "running",
  ).length;
  const selectedCloudObject = cloudObjects.find((entry) => entry.id === cloudSelected) ?? null;
  const cloudSelectionVerified =
    cloudQ.isSuccess && !cloudActionsDisabled && Boolean(selectedCloudObject);
  const cloudSelectionUsable = cloudSelectionVerified && selectedCloudObject?.canUse === true;
  const clusterPathVerified =
    !clusterActionsDisabled && clusterQ.isSuccess && clusterQ.data.path === clusterPath;
  const clusterSelectionVerified =
    clusterPathVerified && !clusterActionsDisabled && Boolean(selectedClusterEntry);

  useEffect(() => {
    if (!cloudQ.isSuccess || !cloudSelected || !selectedCloudObject) return;
    const targetPrefix = parentCloudPrefix(selectedCloudObject.path);
    if (targetPrefix !== null && targetPrefix !== cloudPrefix) {
      // History points to a location, even if the selected file has since moved.
      if (historyFolder?.selected === cloudSelected) {
        setCloudSelected(null);
        return;
      }
      setCloudPrefix(targetPrefix);
    }
  }, [cloudQ.isSuccess, cloudSelected, selectedCloudObject, cloudPrefix, historyFolder?.selected]);

  useEffect(() => {
    if (!cloudQ.isSuccess || cloudQ.isFetching || !cloudSelected || selectedCloudObject) return;
    setCloudSelected(null);
    setMissingCloudFile(true);
  }, [cloudQ.isSuccess, cloudQ.isFetching, cloudSelected, selectedCloudObject]);

  useEffect(() => {
    if (!clusterQ.isSuccess || !clusterSelected || selectedClusterEntry) return;
    setClusterSelected(null);
  }, [clusterQ.isSuccess, clusterSelected, selectedClusterEntry]);

  useEffect(() => {
    if (!clusterQ.isSuccess || !clusterPath) return;
    const inferredRoot = findClusterRoot(clusterPath, clusterRoots);
    if (!inferredRoot) return;
    setSelectedClusterRoot((current) =>
      current && clusterRoots.includes(current) && isClusterPathWithinRoots(clusterPath, [current])
        ? current
        : inferredRoot,
    );
  }, [clusterQ.isSuccess, clusterPath, clusterRoots]);

  useEffect(() => {
    if (!clusterQ.isSuccess) return;
    setKnownClusterRoots((current) =>
      current.length === responseClusterRoots.length &&
      current.every((root, index) => root === responseClusterRoots[index])
        ? current
        : responseClusterRoots,
    );
  }, [clusterQ.isSuccess, responseClusterRoots]);

  useEffect(() => {
    if (
      !requestedClusterPath ||
      !(clusterQ.error instanceof ApiError) ||
      clusterQ.error.status !== 403 ||
      apiErrorReason(clusterQ.error) !== "PATH_OUTSIDE_ALLOWED_ROOT"
    ) {
      return;
    }
    setRequestedClusterPath("");
    setSelectedClusterRoot("");
    setKnownClusterRoots([]);
    setClusterSelected(null);
  }, [clusterQ.error, requestedClusterPath]);

  useEffect(() => {
    if (!transfersQ.isSuccess) return;
    let shouldRefreshFiles = false;
    const next = new Map<string, string | null>();
    for (const transfer of transfers) {
      const finishedAt = transfer.finishedAt ?? null;
      next.set(transfer.id, finishedAt);
      if (
        finishedAt &&
        TERMINAL_TRANSFER_STATES.has(transfer.state) &&
        seenFinishedTransfers.current.get(transfer.id) !== finishedAt
      ) {
        shouldRefreshFiles = true;
      }
    }
    seenFinishedTransfers.current = next;
    if (shouldRefreshFiles) {
      queryClient.invalidateQueries({ queryKey: ["files-cloud"] });
      queryClient.invalidateQueries({ queryKey: ["files-cluster"] });
      queryClient.invalidateQueries({ queryKey: ["storage-summary"] });
    }
  }, [transfers, queryClient, transfersQ.isSuccess]);

  const openTransfer = (direction?: TransferDirection) => {
    const inferred =
      direction ??
      (clusterSelectionVerified && !cloudSelectionVerified
        ? "cluster_to_cloud"
        : "cloud_to_cluster");
    setTransferDirection(inferred);
    setNewTransferOpen(true);
  };

  const downloadFromUrl = (url: string, filename: string) => {
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const filenameFromPath = (value: string) => value.split("/").filter(Boolean).pop() ?? "download";

  const handleCloudDownload = async (obj: NetDriveListItem) => {
    try {
      const minted = await api.get<NetDriveDownloadUrlResp>(
        `/netdrive/files/${encodeURIComponent(obj.id)}/download-url`,
      );
      downloadFromUrl(minted.data.downloadUrl, filenameFromPath(obj.path));
    } catch (err) {
      toast.error(toUserFacingError(err, t("files.downloadNetdriveFailed")));
    }
  };

  const deleteTargetVerified = Boolean(
    deleteTarget &&
      !cloudActionsDisabled &&
      cloudObjects.some(
        (file) => file.id === deleteTarget.id && file.path === deleteTarget.path && file.canDelete,
      ),
  );

  const requestCloudDelete = (obj: CloudPaneEntry) => {
    if (!obj.canDelete || deletePendingRef.current) return;
    setDeleteError(null);
    setDeleteTarget(obj);
  };

  const confirmCloudDelete = async () => {
    if (!deleteTarget || !deleteTargetVerified || deletePendingRef.current) return;
    const target = deleteTarget;
    deletePendingRef.current = target.id;
    setDeletingCloudId(target.id);
    setDeleteError(null);
    try {
      await api.delete(
        `/netdrive/files/${encodeURIComponent(target.id)}`,
        undefined,
        `"${encodeURIComponent(target.path)}"`,
      );
      setCloudSelected((current) => (current === target.id ? null : current));
      setDeleteTarget(null);
      toast.success(t("files.deleteDialog.succeeded", { name: target.path }));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["files-cloud"] }),
        queryClient.invalidateQueries({ queryKey: ["storage-summary"] }),
        queryClient.invalidateQueries({ queryKey: ["command-workdir-cloud-files"] }),
        queryClient.invalidateQueries({ queryKey: ["data-market", "netdrive"] }),
        queryClient.invalidateQueries({ queryKey: ["job-files-netdrive"] }),
      ]);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 412 || err.status === 404)) {
        setDeleteError(t("files.deleteDialog.unavailable"));
        await queryClient.invalidateQueries({ queryKey: ["files-cloud"] });
        return;
      }
      const message = toUserFacingError(err, t("files.deleteDialog.failed"));
      setDeleteError(message);
      toast.error(message);
    } finally {
      deletePendingRef.current = null;
      setDeletingCloudId(null);
    }
  };

  const handleClusterDownload = async (entry: ClusterEntry) => {
    if (!selectedAgent || entry.kind !== "file") return;
    const fullPath = `${clusterPath.replace(/\/$/, "")}/${entry.name}`;
    try {
      await downloadAuthedFile(
        `/files/cluster/download?agentId=${encodeURIComponent(selectedAgent.agentId)}&siteId=${encodeURIComponent(selectedAgent.siteName)}&path=${encodeURIComponent(fullPath)}`,
        entry.name,
      );
    } catch (err) {
      toast.error(toUserFacingError(err, t("files.downloadClusterFailed")));
    }
  };

  const storage = storageSummaryQ.isSuccess ? storageSummaryQ.data : null;
  const reservedBytes = storage?.reservedBytes ?? 0;
  const transferSpace =
    storage && reservedBytes > 0
      ? t("files.quota.transferSpace", {
          reserved: fmtBytes(reservedBytes),
          available: fmtBytes(storage.availableBytes),
        })
      : "";
  const storageLabel = storage
    ? t("files.storage", {
        used: fmtBytes(storage.usedBytes),
        total: formatQuota(storage.quotaBytes),
      })
    : t(storageSummaryQ.isLoading ? "files.quota.loadingUsage" : "files.quota.usageUnavailable");

  return (
    <PageShell className="kq-list-page" data-testid="files-page">
      <ListPageHeader
        mapId="G03"
        onOpen={(node) => {
          if (node.id !== "g03.n3") return false;
          setShowTransfers(true);
          return true;
        }}
        title={t("files.title")}
        actions={
          <>
            <div
              className="flex min-w-0 flex-col gap-1 max-sm:basis-full sm:items-end"
              data-testid="files-storage-meter"
              title={t("files.netdriveUsageTitle")}
            >
              <span className="text-xs text-muted-foreground tabular-nums">{storageLabel}</span>
              {transferSpace && <span className="text-xs tabular-nums">{transferSpace}</span>}
              {storage && storage.quotaBytes > 0 ? (
                <meter
                  min={0}
                  max={storage.quotaBytes}
                  value={Math.min(storage.usedBytes + reservedBytes, storage.quotaBytes)}
                  aria-label={t("files.netdriveUsageTitle")}
                  aria-valuetext={[storageLabel, transferSpace].filter(Boolean).join(" · ")}
                  className="kq-storage-meter h-1.5 w-32"
                />
              ) : null}
            </div>
            <Button ref={quotaButtonRef} variant="outline" onClick={() => setQuotaDialogOpen(true)}>
              <DatabaseZap />
              {t("files.quota.requestsAndHistory")}
            </Button>
            <Button
              data-testid="files-new-transfer-button"
              disabled={transferActionsDisabled}
              title={transferActionsDisabled ? t("files.transfer.netdriveUnavailable") : undefined}
              onClick={() => openTransfer()}
            >
              <Plus />
              {t("files.newTransfer")}
            </Button>
          </>
        }
      />

      <div className="kq-list-surface flex flex-col gap-3 border-border py-3 lg:flex-row lg:items-center">
        <div className="min-w-0 flex-1">
          <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {t("files.selectionBar")}
          </div>
          <div className="mt-1 grid gap-x-4 gap-y-1 text-sm [overflow-wrap:anywhere] md:grid-cols-2">
            <span>
              {cloudSelectionVerified
                ? t("files.cloudSelected", { value: selectedCloudObject?.path ?? "" })
                : t("files.globalCloud")}
            </span>
            <span>
              {t("files.clusterSelection", {
                value:
                  clusterSelectionVerified && clusterSelected
                    ? `${clusterPath.replace(/\/$/, "")}/${clusterSelected}`
                    : t("files.selectedNoneShort"),
              })}
            </span>
          </div>
          {cloudSelectionVerified && cloudSelected === initialSearch.get("cloudFileId") && (
            <p className="mt-1 text-xs text-muted-foreground">{t("files.linkSelectionHint")}</p>
          )}
        </div>
        <div className="kq-fill-row" data-testid="files-actions">
          <Button
            variant="outline"
            className="justify-center"
            aria-label={t("files.pushToCluster")}
            title={t("files.pushToCluster")}
            data-testid="files-push"
            disabled={
              transferActionsDisabled ||
              !cloudSelectionUsable ||
              !selectedAgent ||
              !clusterPathVerified
            }
            onClick={() => openTransfer("cloud_to_cluster")}
          >
            <ArrowRightFromLine />
            {t("files.pushToCluster")}
          </Button>
          <Button
            variant="outline"
            className="justify-center"
            aria-label={t("files.pullToCloud")}
            title={t("files.pullToCloud")}
            data-testid="files-pull"
            disabled={transferActionsDisabled || !clusterSelectionVerified}
            onClick={() => openTransfer("cluster_to_cloud")}
          >
            <ArrowLeftFromLine />
            {t("files.pullToCloud")}
          </Button>
        </div>
      </div>

      <StorageQuotaRequestDialog
        open={quotaDialogOpen || quotaRequest !== undefined}
        targetRequestId={quotaRequest}
        onOpenChange={(open) => {
          setQuotaDialogOpen(open);
          if (quotaRequest !== undefined) onClearQuotaRequest?.();
        }}
        onCloseFocus={() => quotaButtonRef.current?.focus({ preventScroll: true })}
        summary={storageSummaryQ.data ?? null}
        summaryLoading={storageSummaryQ.isLoading}
        summaryError={
          storageSummaryQ.error
            ? toUserFacingError(storageSummaryQ.error, t("files.quota.summaryLoadFailed"))
            : null
        }
        onRetrySummary={() => void storageSummaryQ.refetch()}
      />

      {failedUploads
        .filter((entry) => entry.current())
        .map((entry) => (
          <div
            key={entry.path}
            role="alert"
            className="flex flex-wrap items-center gap-2 py-3 text-sm"
          >
            <div className="min-w-0 flex-1 basis-56 [overflow-wrap:anywhere]">
              <strong>{entry.path}</strong>
              <p>{entry.message}</p>
              {entry.retryable && (
                <p className="text-muted-foreground">{t("files.retryUploadHint")}</p>
              )}
            </div>
            {entry.retryable && (
              <Button
                variant="outline"
                disabled={cloudActionsDisabled || uploadProgress !== null || cloudQ.isFetching}
                onClick={() => void retryUpload(entry)}
              >
                {t("common.retry")}
              </Button>
            )}
            <Button variant="ghost" onClick={() => dismissUpload(entry.path)}>
              {t("common.close")}
            </Button>
          </div>
        ))}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2 xl:gap-y-0 fluent:gap-x-4">
        <CloudPane
          key={JSON.stringify([cloudPrefix, folderRevision])}
          missingSelection={missingCloudFile}
          title={t("files.netdriveTitle")}
          emptyMessage={t("files.netdriveEmpty")}
          disabledMessage={
            cloudQ.isLoading
              ? t("common.loading")
              : cloudListError
                ? netdriveDisabled
                  ? t("files.netdriveDisabled")
                  : toUserFacingError(cloudListError, t("files.pathPicker.loadFailed"))
                : undefined
          }
          prefix={cloudPrefix}
          initialQuery={historyFolder?.query}
          onLookupDataset={onLookupDataset}
          entries={cloudActionsDisabled ? [] : cloudObjects}
          selected={cloudSelectionVerified ? cloudSelected : null}
          onSelect={(next) => {
            if (cloudActionsDisabled) return;
            const item = next && cloudObjects.find((entry) => entry.id === next);
            if (item && onBrowseFolder) {
              const parent = parentCloudPrefix(item.path);
              if (parent !== cloudPrefix) {
                onBrowseFolder(parent, item.id);
                return;
              }
            }
            setMissingCloudFile(false);
            setCloudSelected(next);
          }}
          onRefresh={refresh}
          onUpload={cloudActionsDisabled ? undefined : handleUpload}
          uploading={uploadProgress !== null}
          uploadStatus={uploadProgress ? t("files.uploadProgress", uploadProgress) : undefined}
          onDownload={cloudActionsDisabled ? undefined : handleCloudDownload}
          onMove={cloudActionsDisabled ? undefined : setMoveTarget}
          onDelete={cloudActionsDisabled ? undefined : requestCloudDelete}
          deletingId={deletingCloudId}
          onPrefixChange={browseFolder}
        />
        <ClusterPane
          key={`${selectedAgent?.agentId}:${clusterPath}`}
          title={t("files.clusterTitle")}
          emptyMessage={t("files.clusterEmpty")}
          noAgentMessage={t("files.clusterNoAgent")}
          disabledMessage={
            agentsQ.isLoading
              ? t("common.loading")
              : agentListError
                ? t("files.clusterAgentsLoadFailed")
                : clusterQ.isLoading
                  ? t("common.loading")
                  : clusterListError
                    ? toUserFacingError(clusterListError, t("files.pathPicker.loadFailed"))
                    : clusterQ.isSuccess && !clusterPath
                      ? t("files.clusterNoAuthorizedRoot")
                      : undefined
          }
          agent={selectedAgent}
          path={clusterPath}
          roots={clusterRoots}
          activeRoot={activeClusterRoot}
          canNavigateUp={canNavigateClusterUp(clusterPath, [activeClusterRoot])}
          entries={clusterActionsDisabled ? [] : clusterEntries}
          selected={clusterSelectionVerified ? clusterSelected : null}
          onSelect={(next) => {
            if (!clusterActionsDisabled) setClusterSelected(next);
          }}
          onAgentChange={(next) => {
            setAgentId(next);
            setRequestedClusterPath("");
            setSelectedClusterRoot("");
            setKnownClusterRoots([]);
            setClusterSelected(null);
          }}
          onRootChange={(next) => {
            if (!clusterRoots.includes(next)) return;
            setSelectedClusterRoot(next);
            setRequestedClusterPath(next);
            setClusterSelected(null);
          }}
          onRefresh={refresh}
          onPathChange={(next) => {
            if (!isClusterPathWithinRoots(next, [activeClusterRoot])) return;
            setRequestedClusterPath(next);
            setClusterSelected(null);
          }}
          onDownload={clusterActionsDisabled ? undefined : handleClusterDownload}
          agents={onlineAgents}
        />
      </div>

      <section
        className="kq-list-surface overflow-hidden border-border"
        data-testid="files-transfers-section"
      >
        <button
          type="button"
          className="flex w-full items-center justify-between gap-3 border-b border-border px-3 py-2 text-left"
          onClick={() => setShowTransfers((value) => !value)}
          aria-expanded={showTransfers}
          data-testid="files-transfers-toggle"
          data-flow-target="g03.n3"
        >
          <span className="flex items-center gap-2">
            <ListChecks className="h-4 w-4 text-muted-foreground" />
            <span className="text-sm font-semibold">{t("files.transfers.recentTitle")}</span>
            {!showTransfers ? (
              <span className="font-mono text-[11px] text-muted-foreground">
                {transfersQ.isSuccess
                  ? t("files.transfers.totalActive", {
                      total: transfers.length,
                      active: activeTransferCount,
                    })
                  : transfersLoadError
                    ? t("files.transfers.loadFailed")
                    : t("common.loading")}
              </span>
            ) : null}
          </span>
          {showTransfers ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
        </button>
        {showTransfers ? (
          <TransfersTray
            transfers={transfers}
            onChanged={refresh}
            loadError={transfersLoadError}
            isLoading={transfersQ.isLoading}
            onRetryLoad={() => void transfersQ.refetch()}
            isRetryingLoad={transfersQ.isFetching}
            highlightTransferId={highlightTransferId}
            embedded
          />
        ) : null}
      </section>

      <NewTransferSheet
        open={newTransferOpen}
        onOpenChange={setNewTransferOpen}
        initialDirection={transferDirection}
        cloudPrefix={cloudPrefix}
        cloudObjects={cloudActionsDisabled ? [] : cloudObjects}
        cloudListVerified={cloudQ.isSuccess && !cloudActionsDisabled}
        cloudSelected={cloudSelectionUsable ? cloudSelected : null}
        clusterAgent={selectedAgent}
        clusterAgents={onlineAgents}
        agentListError={Boolean(agentListError)}
        clusterPath={clusterPath}
        clusterPathVerified={clusterPathVerified}
        clusterSelected={clusterSelectionVerified ? clusterSelected : null}
        onCreated={(transfer) => {
          setHighlightTransferId(transfer.id);
          setShowTransfers(true);
          queryClient.invalidateQueries({ queryKey: ["files-transfers"] });
        }}
      />
      {moveTarget && (
        <MoveCloudFileDialog
          file={moveTarget}
          entries={cloudActionsDisabled ? [] : cloudObjects}
          onCancel={() => setMoveTarget(null)}
          onMoved={(moved) => {
            setMoveTarget(null);
            setCloudSelected(null);
            setMissingCloudFile(false);
            const destination = parentCloudPrefix(moved.path);
            // A move must branch from the search entry, dropping stale forward history.
            if (destination !== cloudPrefix || savedCloudLocation()?.query) {
              browseFolder(destination);
            }
            toast.success(t("files.move.success", { path: moved.path }));
            void queryClient.invalidateQueries({ queryKey: ["files-cloud"] });
            void queryClient.invalidateQueries({ queryKey: ["command-workdir-cloud-files"] });
            void queryClient.invalidateQueries({ queryKey: ["data-market", "netdrive"] });
            void queryClient.invalidateQueries({ queryKey: ["job-files-netdrive"] });
          }}
        />
      )}
      <DeleteCloudFileDialog
        file={deleteTarget}
        error={
          deleteTarget && !deleteTargetVerified ? t("files.deleteDialog.unavailable") : deleteError
        }
        canConfirm={deleteTargetVerified}
        pending={deletingCloudId !== null}
        onCancel={() => {
          setDeleteTarget(null);
          setDeleteError(null);
        }}
        onConfirm={() => void confirmCloudDelete()}
      />
    </PageShell>
  );
}

function normalizeCloudPrefix(value: string): string {
  const trimmed = value.replace(/^\/+/, "");
  if (!trimmed) return "";
  return trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
}
