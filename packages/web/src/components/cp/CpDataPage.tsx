import { ApiError, apiErrorReason, DataAssetEntryPathSchema } from "@kuintessence/shared/browser";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Database, HardDriveDownload, Network, ShieldCheck } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useActiveOrganizationId } from "../../lib/active-organization";
import {
  type CpDataImportSource,
  type DataAccessRequest,
  type DataAccessRequestStatus,
  type DataAssetImport,
  type DataAssetSummary,
  type DataAssetVersion,
  dataMarketClient,
} from "../../lib/data-market-client";
import { useCpAgentClusterFileRoots, useCpAgents } from "../../lib/use-cp-agents";
import { useMediaQuery } from "../../lib/use-media-query";
import { useMobileMutationBlocked } from "../../lib/use-mobile-mutation-blocked";
import { useWorkspaceGuard } from "../../lib/use-workspace-guard";
import { toUserFacingError } from "../../lib/user-facing-error";
import { PathPickerField, type PathPickerSelection } from "../files/PathPickerSheet";
import { FunctionMaps } from "../function-maps/FunctionMaps";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { CardContent, CardHeader } from "../ui/card";
import { FormField } from "../ui/form-field";
import { Input, Textarea } from "../ui/input";
import { NativeSelect } from "../ui/native-select";
import { PageHeader } from "../ui/page";
import { PaginationControls } from "../ui/pagination-controls";
import { RefreshButton } from "../ui/refresh-button";
import { ResourceSelectField } from "../ui/resource-select-field";
import { UnsavedChangesDialog } from "../ui/unsaved-changes-dialog";
import { DataDisclosurePolicyPanel } from "./DataDisclosurePolicyPanel";

const pageSize = 10;
const requestStatuses: DataAccessRequestStatus[] = [
  "pending",
  "approved",
  "rejected",
  "canceled",
  "expired",
];

function importErrorKey(message: string | null) {
  if (!message) return "cp.data.importUnknown";
  if (message.includes("must be a managed directory")) return "cp.data.directoryRequired";
  if (message.includes("ENOENT") || message.includes("ENOTDIR")) return "cp.data.directoryMissing";
  if (message.includes("symbolic link") || message.includes("non-regular file"))
    return "cp.data.unsupportedEntry";
  if (message.includes("EACCES") || message.includes("EPERM")) return "cp.data.directoryDenied";
  if (message.includes("managedRootId") || message.includes("authorization was withdrawn"))
    return "cp.data.sourceUnavailable";
  if (message.includes("scan timed out")) return "cp.data.scanTimeout";
  if (message.includes("Managed replicas") || message.includes("Federation media"))
    return "cp.data.reservedDirectory";
  return "cp.data.importUnknown";
}

function pageBounds(page: number) {
  return { limit: pageSize, offset: page * pageSize };
}

function readRequestStatus() {
  const status = new URLSearchParams(window.location.search).get("status");
  return requestStatuses.find((value) => value === status);
}

export function CpDataPage() {
  const cache = useQueryClient();
  const activeOrganizationId = useActiveOrganizationId();
  const previousOrganizationId = useRef(activeOrganizationId);

  useEffect(() => {
    const previous = previousOrganizationId.current;
    previousOrganizationId.current = activeOrganizationId;
    if (previous !== activeOrganizationId) cache.removeQueries({ queryKey: ["cp-data", previous] });
  }, [activeOrganizationId, cache]);

  return <DataWorkspace key={activeOrganizationId} activeOrganizationId={activeOrganizationId} />;
}

function DataWorkspace({ activeOrganizationId }: { activeOrganizationId: string | null }) {
  const [name, setName] = useState("");
  const [visibility, setVisibility] = useState<"organization" | "public">("organization");
  const [description, setDescription] = useState("");
  const createAttempt = useRef<{ binding: string; key: string } | null>(null);
  const { t } = useTranslation();
  const cache = useQueryClient();
  const isCurrentView = useWorkspaceGuard();
  const mobileReadOnly = useMobileMutationBlocked("/cp/data/assets");
  const selectedAssetIdRef = useRef<string | null>(null);
  const [assetId, setAssetId] = useState<string | null>(null);
  const [versionId, setVersionId] = useState<string | null>(null);
  const [assetSearch, setAssetSearch] = useState("");
  const [assetQuery, setAssetQuery] = useState("");
  const [assetPage, setAssetPage] = useState(0);
  const [versionPage, setVersionPage] = useState(0);
  const [replicaPage, setReplicaPage] = useState(0);
  const [importPage, setImportPage] = useState(0);
  const [requestPage, setRequestPage] = useState(0);
  const [requestStatus, setRequestStatus] = useState(readRequestStatus);
  const requestsTitle = useRef<HTMLHeadingElement>(null);
  const [openedForReview] = useState(() => window.location.hash === "#data-requests");
  const focusReview = useRef(openedForReview);
  const singleColumn = useMediaQuery("(max-width: 1279px)");
  const uploadInput = useRef<HTMLInputElement>(null);
  const [serverConflict, setVersionConflict] = useState(false);
  const [correcting, setCorrecting] = useState(false);
  const importEdited = useRef(false);
  const policyEdited = useRef(false);
  const [enteredVersion, setVersion] = useState<string | null>(null);
  const [managedRootId, setManagedRootId] = useState("");
  const [sourceKind, setSourceKind] = useState<"cp-local" | "platform-object" | "netdrive">(
    "cp-local",
  );
  const [sourceFile, setSourceFile] = useState<PathPickerSelection | null>(null);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadSessionId, setUploadSessionId] = useState("");
  const [relativePath, setRelativePath] = useState("");
  const [agentId, setAgentId] = useState("");
  const [isCreatingAsset, setIsCreatingAsset] = useState(false);
  const importAttempt = useRef<{ binding: string; key: string } | null>(null);
  const [cancelingId, setCancelingId] = useState<string | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [reviewingRequestId, setReviewingRequestId] = useState<string | null>(null);
  const agents = useCpAgents();
  const roots = useCpAgentClusterFileRoots(agentId || null);
  const registeredRootIds =
    agents.data?.find((agent) => agent.id === agentId)?.managedDatasetRootIds ?? [];
  const enabledRoots = (roots.data ?? []).filter(
    (root) => root.enabled && root.agentId === agentId && registeredRootIds.includes(root.id),
  );
  useEffect(() => {
    if (assetSearch.trim() === assetQuery) return;
    const timer = window.setTimeout(() => {
      setAssetPage(0);
      setAssetQuery(assetSearch.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [assetSearch, assetQuery]);

  useEffect(() => {
    const syncStatus = () => {
      setRequestStatus(readRequestStatus());
      setRequestPage(0);
    };
    window.addEventListener("popstate", syncStatus);
    return () => window.removeEventListener("popstate", syncStatus);
  }, []);

  const assets = useQuery({
    enabled: Boolean(activeOrganizationId),
    queryKey: ["cp-data", activeOrganizationId, "assets", assetQuery, assetPage],
    queryFn: () =>
      dataMarketClient.cpAssets({ ...pageBounds(assetPage), query: assetQuery || undefined }),
    refetchInterval: ({ state }) =>
      state.data?.assets.some((item) => item.lifecycle === "reviewing") ? 15_000 : false,
  });
  const asset = assets.isSuccess
    ? assets.data.assets.find((item) => item.id === assetId)
    : undefined;
  const versions = useQuery({
    enabled: Boolean(activeOrganizationId && asset),
    queryKey: ["cp-data", activeOrganizationId, "versions", asset?.id, versionPage],
    queryFn: () => dataMarketClient.cpVersions(asset?.id ?? "", pageBounds(versionPage)),
  });
  // Only suggest a first version for an asset known to be empty. Refetches preserve edits.
  const firstVersion =
    versions.isSuccess &&
    versionPage === 0 &&
    !versions.data.total &&
    !versions.data.versions.length;
  const version = enteredVersion ?? (firstVersion ? "v1" : "");
  // A committed upload already owns its version. Let the server replay an
  // uncertain submission with the same key even if a refetch found its row.
  const versionConflict =
    serverConflict ||
    (!importAttempt.current &&
      !(sourceKind === "platform-object" && uploadSessionId.trim()) &&
      versions.data?.versions.some((item) => item.version === version.trim()) === true);
  const selectedVersion = versions.isSuccess
    ? versions.data.versions.find((item) => item.id === versionId)
    : undefined;
  const replicas = useQuery({
    enabled: Boolean(activeOrganizationId && selectedVersion),
    queryKey: ["cp-data", activeOrganizationId, "replicas", selectedVersion?.id, replicaPage],
    queryFn: () => dataMarketClient.cpReplicas(selectedVersion?.id ?? "", pageBounds(replicaPage)),
    refetchInterval: (q) =>
      q.state.data?.replicas.some(
        (replica) => replica.cleanupPending || ["pending", "syncing"].includes(replica.status),
      )
        ? 5000
        : q.state.data?.replicas.some((replica) => replica.status === "available")
          ? 30000
          : false,
  });
  const imports = useQuery({
    enabled: Boolean(activeOrganizationId),
    queryKey: ["cp-data", activeOrganizationId, "imports", importPage],
    queryFn: () => dataMarketClient.cpImports(pageBounds(importPage)),
    refetchInterval: (query) =>
      query.state.data?.imports.some(
        (dataImport) => dataImport.status === "pending" || dataImport.status === "running",
      )
        ? 5_000
        : false,
  });
  useEffect(() => {
    if (
      !activeOrganizationId ||
      !imports.data?.imports.some((dataImport) =>
        ["completed", "failed", "canceled"].includes(dataImport.status),
      )
    )
      return;
    void cache.invalidateQueries({ queryKey: ["cp-data", activeOrganizationId, "assets"] });
    void cache.invalidateQueries({ queryKey: ["cp-data", activeOrganizationId, "versions"] });
    void cache.invalidateQueries({ queryKey: ["cp-data", activeOrganizationId, "replicas"] });
  }, [activeOrganizationId, cache, imports.data]);
  const accessRequests = useQuery({
    enabled: Boolean(activeOrganizationId),
    queryKey: ["cp-data", activeOrganizationId, "access-requests", requestStatus, requestPage],
    queryFn: () =>
      dataMarketClient.cpAccessRequests({ ...pageBounds(requestPage), status: requestStatus }),
  });

  useEffect(() => {
    if (!focusReview.current || accessRequests.isPending) return;
    focusReview.current = false;
    if (document.activeElement === document.body) requestsTitle.current?.focus();
  }, [accessRequests.isPending]);

  useLayoutEffect(() => {
    selectedAssetIdRef.current = asset?.id ?? null;
  }, [asset]);

  useEffect(() => {
    if (serverConflict && !isImporting) document.getElementById("cp-data-version")?.focus();
  }, [serverConflict, isImporting]);

  function confirmAssetChange() {
    return (
      (!importEdited.current && !policyEdited.current) || window.confirm(t("cp.data.replaceDraft"))
    );
  }

  function selectAsset(id: string | null) {
    if (id === assetId && !importEdited.current) return;
    importEdited.current = false;
    importAttempt.current = null;
    resetUpload();
    setSourceFile(null);
    setRelativePath("");
    setAgentId("");
    setManagedRootId("");
    setSourceKind("cp-local");
    setVersion(null);
    setCorrecting(false);
    setVersionConflict(false);
    setAssetId(id);
    setVersionPage(0);
    setVersionId(null);
    setReplicaPage(0);
  }

  function filterRequests(value: string) {
    const status = requestStatuses.find((option) => option === value);
    const url = new URL(window.location.href);
    if (status) url.searchParams.set("status", status);
    else url.searchParams.delete("status");
    window.history.replaceState(window.history.state, "", url);
    setRequestStatus(status);
    setRequestPage(0);
  }

  async function cancelImport(assetId: string, importId: string) {
    const organization = activeOrganizationId;
    if (!organization || cancelingId || mobileReadOnly) return;
    setCancelingId(importId);
    try {
      await dataMarketClient.cancelCpImport(assetId, importId);
    } catch (err) {
      if (isCurrentView()) toast.error(toUserFacingError(err, t("cp.data.cancelFailed")));
    } finally {
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["cp-data", organization, "imports"] }),
        cache.invalidateQueries({ queryKey: ["cp-data", organization, "versions", assetId] }),
      ]);
      setCancelingId(null);
    }
  }

  function resetUpload() {
    if (uploadInput.current) uploadInput.current.value = "";
    setUploadFile(null);
    setUploadSessionId("");
  }

  async function createAsset(): Promise<void> {
    if (
      !name.trim() ||
      !activeOrganizationId ||
      assets.isError ||
      isCreatingAsset ||
      isImporting ||
      mobileReadOnly ||
      !isCurrentView()
    )
      return;
    if (!confirmAssetChange()) return;
    const operationOrganizationId = activeOrganizationId;
    setIsCreatingAsset(true);
    try {
      const input = {
        name: name.trim(),
        visibility,
        providerOrgId: operationOrganizationId,
        accessMode: "request" as const,
        ...(visibility === "public" && {
          lifecycle: "reviewing" as const,
          description: description.trim() || null,
        }),
      };
      const binding = JSON.stringify(input);
      if (createAttempt.current?.binding !== binding) {
        createAttempt.current = { binding, key: crypto.randomUUID() };
      }
      const created = await dataMarketClient.createCpAsset(input, createAttempt.current.key);
      createAttempt.current = null;
      void cache.invalidateQueries({ queryKey: ["data-market", "catalog"] });
      if (created.lifecycle === "reviewing") {
        void cache.invalidateQueries({ queryKey: ["data-market", "review-publications"] });
        void cache.invalidateQueries({ queryKey: ["platform-operations-attention"] });
      }
      await cache.invalidateQueries({ queryKey: ["cp-data", operationOrganizationId, "assets"] });
      if (!isCurrentView()) return;
      setAssetSearch("");
      setAssetQuery("");
      setAssetPage(0);
      selectAsset(created.id);
      setName("");
      setVisibility("organization");
      setDescription("");
      toast.success(
        t(created.lifecycle === "reviewing" ? "cp.data.reviewSubmitted" : "cp.data.created"),
      );
    } catch (error) {
      if (isCurrentView()) {
        toast.error(toUserFacingError(error, t("cp.data.failed")));
      }
    } finally {
      setIsCreatingAsset(false);
    }
  }

  const directory = relativePath.trim();
  const invalidDirectory =
    directory !== "" &&
    directory !== "." &&
    (!DataAssetEntryPathSchema.safeParse(directory).success ||
      directory.split("/").some((part) => part === ".kq-replicas" || part === ".federation-media"));

  function correctImport(item: DataAssetImport) {
    if (
      !activeOrganizationId ||
      !isCurrentView() ||
      mobileReadOnly ||
      isImporting ||
      isCreatingAsset
    )
      return;
    const changesAsset = item.assetId !== assetId;
    if (
      (importEdited.current || (changesAsset && policyEdited.current)) &&
      !window.confirm(t("cp.data.replaceDraft"))
    )
      return;
    if (!assets.data?.assets.some((candidate) => candidate.id === item.assetId)) {
      setAssetSearch(item.assetId);
      setAssetQuery(item.assetId);
      setAssetPage(0);
    }
    selectAsset(item.assetId);
    setSourceKind(item.sourceKind);
    setSourceFile(null);
    resetUpload();
    const agent = agents.data?.find((candidate) => candidate.id === item.agentId);
    setAgentId(agent?.id ?? "");
    setManagedRootId(
      item.managedRootId && agent?.managedDatasetRootIds?.includes(item.managedRootId)
        ? item.managedRootId
        : "",
    );
    setRelativePath(item.relativePath ?? "");
    setVersion("");
    setVersionConflict(false);
    importAttempt.current = null;
    importEdited.current = false;
    setCorrecting(true);
    document.getElementById("cp-data-version")?.focus();
  }

  const validRoot = roots.isSuccess && enabledRoots.some((root) => root.id === managedRootId);

  async function importVersion(): Promise<void> {
    if (
      !asset ||
      !activeOrganizationId ||
      !version.trim() ||
      versionConflict ||
      versions.isError ||
      isImporting ||
      isCreatingAsset ||
      mobileReadOnly
    )
      return;
    if (
      sourceKind === "cp-local" &&
      (!agentId.trim() || !validRoot || !directory || invalidDirectory)
    ) {
      toast.error(t("cp.data.managedRootRequired"));
      return;
    }
    if (sourceKind === "platform-object" && !uploadSessionId.trim() && uploadFile?.size === 0)
      return;
    const operationOrganizationId = activeOrganizationId;
    if (policyEdited.current && !window.confirm(t("cp.data.discardPolicy"))) return;
    setIsImporting(true);
    try {
      let sessionId = uploadSessionId.trim();
      if (sourceKind === "platform-object" && !sessionId && uploadFile) {
        const uploaded = await dataMarketClient.uploadAssetFileWithSession(
          asset.id,
          version.trim(),
          uploadFile,
        );
        if (!isCurrentView() || selectedAssetIdRef.current !== asset.id) return;
        sessionId = uploaded.session.id;
        setUploadSessionId(sessionId);
      }
      const source: CpDataImportSource =
        sourceKind === "platform-object"
          ? { kind: "platform-object", uploadSessionId: sessionId }
          : sourceKind === "netdrive"
            ? { kind: "netdrive", netdriveFileId: sourceFile?.id ?? "" }
            : {
                agentId: agentId.trim(),
                kind: "cp-local",
                managedRootId: managedRootId.trim(),
                relativePath: relativePath.trim(),
              };
      const binding = JSON.stringify([operationOrganizationId, asset.id, version.trim(), source]);
      if (importAttempt.current?.binding !== binding)
        importAttempt.current = { binding, key: crypto.randomUUID() };
      const result = await dataMarketClient.startCpImport(
        asset.id,
        version.trim(),
        source,
        importAttempt.current.key,
      );
      importAttempt.current = null;
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["cp-data", operationOrganizationId, "imports"] }),
        cache.invalidateQueries({
          queryKey: ["cp-data", operationOrganizationId, "versions", asset.id],
        }),
      ]);
      if (!isCurrentView()) return;
      if (selectedAssetIdRef.current !== result.version.assetId) return;
      setImportPage(0);
      setVersionPage(0);
      setVersionId(result.version.id);
      importEdited.current = false;
      setCorrecting(false);
      setReplicaPage(0);
      // A short scan can finish before the first refresh returns. Prefer the
      // matching terminal receipt over the initial dispatch acknowledgement.
      const refreshed = cache
        .getQueryData<{ imports: DataAssetImport[] }>([
          "cp-data",
          operationOrganizationId,
          "imports",
          importPage,
        ])
        ?.imports.find((item) => item.id === result.dataImport.id && item.assetId === asset.id);
      const receipt =
        refreshed && ["failed", "canceled", "completed"].includes(refreshed.status)
          ? refreshed
          : result.dataImport;
      if (receipt.status === "failed" || receipt.status === "canceled") {
        setVersionConflict(true);
        toast.error(
          t(receipt.status === "failed" ? "cp.data.importFailed" : "cp.data.importCanceled"),
        );
        return;
      }
      resetUpload();
      setVersion("");
      setVersionConflict(false);
      void cache.invalidateQueries({ queryKey: ["cp-data", operationOrganizationId, "assets"] });
      void cache.invalidateQueries({ queryKey: ["data-market", "catalog"] });
      if (receipt.status === "completed") {
        toast.success(t(result.replayed ? "cp.data.alreadyImported" : "cp.data.importAvailable"));
        return;
      }
      toast.success(
        t(
          result.dispatchState === "dispatched"
            ? "cp.data.importDispatched"
            : "cp.data.importQueued",
        ),
      );
    } catch (error) {
      if (!isCurrentView() || selectedAssetIdRef.current !== asset.id) return;
      if (error instanceof ApiError && apiErrorReason(error) === "DATA_VERSION_EXISTS") {
        importAttempt.current = null;
        setVersionConflict(true);
        return;
      }
      if (error instanceof ApiError && error.message.startsWith("DATA_IMPORT_UNAVAILABLE")) {
        toast.error(t("cp.data.importUnavailable"));
        return;
      }
      toast.error(toUserFacingError(error, t("cp.data.failed")));
    } finally {
      setIsImporting(false);
    }
  }

  async function review(request: DataAccessRequest, decision: AccessDecision): Promise<void> {
    if (!activeOrganizationId || accessRequests.isError || reviewingRequestId) return;
    const operationOrganizationId = activeOrganizationId;
    setReviewingRequestId(request.id);
    try {
      if (decision.decision === "revoke") {
        if (mobileReadOnly) return;
        await dataMarketClient.revokeCpAccess(request.id, decision.reason);
      } else {
        await dataMarketClient.reviewCpAccessRequest(request.id, decision);
      }
      await Promise.all([
        cache.invalidateQueries({
          queryKey: ["cp-data", operationOrganizationId, "access-requests"],
        }),
        cache.invalidateQueries({
          queryKey: ["cp-data", operationOrganizationId, "access-request", request.id],
          refetchType: requestStatus === "pending" ? "none" : "active",
        }),
      ]);
      if (decision.decision === "revoke" && isCurrentView()) {
        toast.success(t("cp.data.grantRevoked"));
      }
      if (requestStatus === "pending" && isCurrentView()) {
        if (document.activeElement === document.body) requestsTitle.current?.focus();
        toast.success(t("cp.data.reviewed"));
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 409 && isCurrentView()) {
        toast.error(t("cp.data.reviewChanged"));
        await Promise.all([
          accessRequests.refetch(),
          cache.invalidateQueries({
            queryKey: ["cp-data", operationOrganizationId, "access-request", request.id],
          }),
        ]);
      }
      throw error;
    } finally {
      setReviewingRequestId(null);
    }
  }

  const assetNames = new Map<string, string>();
  for (const [, page] of cache.getQueriesData<{ assets: DataAssetSummary[] }>({
    queryKey: ["cp-data", activeOrganizationId, "assets"],
  })) {
    for (const item of page?.assets ?? []) assetNames.set(item.id, item.name);
  }

  const assetPanel = (
    <div key="assets" className="min-w-0 space-y-5">
      <section>
        <CardHeader className="flex-row items-center justify-between pt-0">
          <h2
            tabIndex={-1}
            id="data-assets"
            data-flow-target="g09.n2 g09.n4"
            data-flow-fallback="g09.n1 g09.n3"
            className="kq-section-title flex min-h-9 items-center gap-2 text-base font-semibold [&_svg]:size-5"
          >
            <Database /> {t("cp.data.assets")}
          </h2>
          {assets.isSuccess && (
            <RefreshButton
              label={t("cp.data.refreshAssets")}
              disabled={assets.isFetching || isCreatingAsset || isImporting}
              onClick={() => void assets.refetch()}
            />
          )}
        </CardHeader>
        <CardContent className="space-y-3">
          {!mobileReadOnly && (
            <fieldset className="min-w-0 space-y-3" disabled={isCreatingAsset || isImporting}>
              <div className="kq-field-grid sm:grid-cols-2">
                <FormField label={t("dataMarket.name")}>
                  {(field) => (
                    <Input
                      {...field}
                      value={name}
                      maxLength={255}
                      onChange={(event) => setName(event.target.value)}
                      placeholder={t("dataMarket.name")}
                    />
                  )}
                </FormField>
                <FormField label={t("cp.data.newVisibility")}>
                  {(field) => (
                    <NativeSelect
                      {...field}
                      value={visibility}
                      onChange={(event) =>
                        setVisibility(event.target.value === "public" ? "public" : "organization")
                      }
                    >
                      <option value="organization">
                        {t("dataMarket.visibility.organization")}
                      </option>
                      <option value="public">{t("cp.data.publicRequest")}</option>
                    </NativeSelect>
                  )}
                </FormField>
              </div>
              {visibility === "public" && (
                <FormField
                  label={t("cp.data.catalogDescription")}
                  description={t("cp.data.publicHint")}
                >
                  {(field) => (
                    <Textarea
                      {...field}
                      value={description}
                      rows={2}
                      maxLength={10000}
                      onChange={(event) => setDescription(event.target.value)}
                    />
                  )}
                </FormField>
              )}
              <Button
                disabled={
                  !name.trim() ||
                  !activeOrganizationId ||
                  assets.isError ||
                  isCreatingAsset ||
                  isImporting
                }
                onClick={() => void createAsset()}
              >
                {t(visibility === "public" ? "cp.data.submitPublication" : "cp.data.create")}
              </Button>
            </fieldset>
          )}
          {Boolean(assets.data?.total || assetSearch || assetQuery) && (
            <Input
              type="search"
              aria-label={t("cp.data.assetSearch")}
              placeholder={t("cp.data.assetSearch")}
              value={assetSearch}
              maxLength={200}
              disabled={isImporting || isCreatingAsset}
              onChange={(event) => {
                if (!confirmAssetChange()) return;
                selectAsset(null);
                setAssetSearch(event.target.value);
              }}
            />
          )}
          <DataPagination
            label={t("cp.data.assets")}
            page={assetPage}
            total={assets.data?.total}
            disabled={isImporting || isCreatingAsset}
            onChange={(page) => {
              if (!confirmAssetChange()) return;
              selectAsset(null);
              setAssetPage(page);
            }}
          />
          {activeOrganizationId && assets.isSuccess && !assets.data.total && (
            <p className="text-sm text-muted-foreground">
              {t(assetQuery ? "dataMarket.noMatches" : "common.empty")}
            </p>
          )}
          <QueryFeedback query={assets} onRetry={() => void assets.refetch()} />
          {!assets.isError ? (
            <AssetList
              assets={assets.data?.assets ?? []}
              selected={asset?.id ?? null}
              disabled={isImporting || isCreatingAsset || assetSearch.trim() !== assetQuery}
              onSelect={(next) => {
                if (next.id !== assetId && confirmAssetChange()) selectAsset(next.id);
              }}
            />
          ) : null}
          {asset && <PublicationStatus asset={asset} />}
        </CardContent>
      </section>
      {!mobileReadOnly && (
        <section>
          <CardHeader className="pt-0">
            <h2
              tabIndex={-1}
              data-flow-target={asset ? "g09.n1" : undefined}
              className="kq-section-title flex items-center gap-2 text-base font-semibold [&_svg]:size-5"
            >
              <HardDriveDownload /> {t("cp.data.import")}
              {asset && (
                <span className="min-w-0 text-sm font-normal text-muted-foreground [overflow-wrap:anywhere]">
                  {asset.name} ·{" "}
                  <span className="font-mono" title={asset.id}>
                    {asset.id.slice(-8)}
                  </span>
                </span>
              )}
            </h2>
          </CardHeader>
          <fieldset
            className="min-w-0 space-y-3"
            disabled={isImporting || isCreatingAsset}
            onChangeCapture={() => {
              importEdited.current = true;
            }}
          >
            <div className="kq-field-grid sm:grid-cols-2">
              <label className="kq-form-field">
                <span className="kq-field-label">{t("dataMarket.version")}</span>
                <Input
                  id="cp-data-version"
                  maxLength={100}
                  className="scroll-mt-24"
                  value={version}
                  aria-invalid={versionConflict}
                  aria-describedby={
                    versionConflict
                      ? "cp-version-error"
                      : correcting && !version.trim()
                        ? "cp-version-help"
                        : undefined
                  }
                  onChange={(event) => {
                    setVersionConflict(false);
                    setUploadSessionId("");
                    setVersion(event.target.value);
                  }}
                  disabled={isImporting}
                  placeholder={t("dataMarket.enterNewVersion")}
                />
                {correcting && !version.trim() && (
                  <span id="cp-version-help" className="text-xs text-muted-foreground">
                    {t("cp.data.retryNewVersion")}
                  </span>
                )}
                {versionConflict && (
                  <span role="alert" id="cp-version-error" className="text-sm text-status-failed">
                    {t("cp.data.versionConflict")}
                  </span>
                )}
              </label>
              <label className="kq-form-field">
                <span className="kq-field-label">{t("cp.data.importSource")}</span>
                <NativeSelect
                  value={sourceKind}
                  disabled={isImporting}
                  onChange={(event) => {
                    resetUpload();
                    setSourceKind(
                      event.target.value === "netdrive"
                        ? "netdrive"
                        : event.target.value === "platform-object"
                          ? "platform-object"
                          : "cp-local",
                    );
                  }}
                >
                  <option value="cp-local">{t("cp.data.localSource")}</option>
                  <option value="platform-object">{t("cp.data.uploadSource")}</option>
                  <option value="netdrive">NetDrive</option>
                </NativeSelect>
              </label>
            </div>
            {sourceKind === "netdrive" ? (
              <PathPickerField
                mode="file"
                locations={["cloud"]}
                title={t("cp.data.netdriveFile")}
                description={t("cp.data.netdriveHint")}
                value={sourceFile?.path ?? ""}
                testId="cp-data-netdrive-file"
                onSelect={(file) => {
                  importEdited.current = true;
                  setSourceFile(file);
                }}
              />
            ) : sourceKind === "platform-object" ? (
              <>
                <label className="kq-form-field">
                  {t("cp.data.platformFile")}
                  <Input
                    type="file"
                    ref={uploadInput}
                    disabled={isImporting}
                    onChange={(e) => {
                      setUploadFile(e.target.files?.[0] ?? null);
                      setUploadSessionId("");
                    }}
                  />
                </label>
                {!uploadSessionId.trim() && uploadFile?.size === 0 && (
                  <p role="alert" className="text-sm text-status-failed">
                    {t("dataMarket.emptyUpload")}
                  </p>
                )}
                <label className="kq-form-field">
                  {t("cp.data.committedSession")}
                  <Input
                    value={uploadSessionId}
                    disabled={isImporting}
                    onChange={(event) => setUploadSessionId(event.target.value)}
                  />
                </label>
              </>
            ) : (
              <>
                <label className="kq-form-field">
                  <span className="font-medium">{t("cp.data.agent")}</span>
                  <ResourceSelectField
                    resourceType="organizations"
                    className="h-10 w-full"
                    value={agentId}
                    onChange={(event) => {
                      setAgentId(event.target.value);
                      setManagedRootId("");
                    }}
                    disabled={!activeOrganizationId || agents.isLoading || agents.isError}
                    data-testid="cp-data-agent-select"
                  >
                    <option value="">{t("cp.data.agentPlaceholder")}</option>
                    {(agents.data ?? []).map((agent) => (
                      <option key={agent.id} value={agent.id}>
                        {agent.hostname} ({agent.siteId})
                      </option>
                    ))}
                  </ResourceSelectField>
                </label>
                <QueryFeedback query={agents} onRetry={() => void agents.refetch()} />
                {!agents.isLoading && !agents.isError && (agents.data?.length ?? 0) === 0 ? (
                  <p className="text-xs text-muted-foreground">{t("cp.data.agentEmpty")}</p>
                ) : null}
                <label className="kq-form-field">
                  <span className="font-medium">{t("cp.data.managedRoot")}</span>
                  <ResourceSelectField
                    resourceType="cluster-file-roots"
                    className="h-10 w-full"
                    value={validRoot ? managedRootId : ""}
                    onChange={(event) => setManagedRootId(event.target.value)}
                    disabled={
                      !agentId || roots.isLoading || roots.isError || enabledRoots.length === 0
                    }
                    data-testid="cp-data-root-select"
                  >
                    <option value="">{t("cp.data.managedRootPlaceholder")}</option>
                    {enabledRoots.map((root) => (
                      <option key={root.id} value={root.id}>
                        {root.label} - {root.path}
                      </option>
                    ))}
                  </ResourceSelectField>
                </label>
                {agentId ? (
                  <QueryFeedback query={roots} onRetry={() => void roots.refetch()} />
                ) : null}
                {agentId && !roots.isLoading && !roots.isError && enabledRoots.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{t("cp.data.managedRootEmpty")}</p>
                ) : null}
                <label className="kq-form-field">
                  {t("cp.data.relativePath")}
                  <Input
                    value={relativePath}
                    onChange={(event) => setRelativePath(event.target.value)}
                    placeholder={t("cp.data.relativePath")}
                    aria-invalid={invalidDirectory}
                    aria-describedby={
                      invalidDirectory
                        ? "cp-data-directory-error cp-data-directory-help"
                        : "cp-data-directory-help"
                    }
                  />
                  {invalidDirectory && (
                    <span
                      id="cp-data-directory-error"
                      role="alert"
                      className="text-sm text-status-failed"
                    >
                      {t("cp.data.invalidDirectory")}
                    </span>
                  )}
                  <span id="cp-data-directory-help" className="text-xs text-muted-foreground">
                    {t("cp.data.cpLocalHint")}
                  </span>
                </label>
              </>
            )}
            {asset && (
              <p className="text-sm text-muted-foreground">
                {t("cp.data.publishScope", {
                  scope: t(`dataMarket.visibility.${asset.visibility}`),
                  status: t(`dataMarket.lifecycleLabels.${asset.lifecycle}`),
                })}
              </p>
            )}
            <Button
              disabled={
                !activeOrganizationId ||
                !asset ||
                !version.trim() ||
                versionConflict ||
                (sourceKind === "cp-local"
                  ? !agentId || !validRoot || !directory || invalidDirectory
                  : sourceKind === "netdrive"
                    ? !sourceFile?.id
                    : !uploadSessionId.trim() && (!uploadFile || uploadFile.size === 0)) ||
                isImporting ||
                versions.isError
              }
              onClick={() => void importVersion()}
            >
              {t("cp.data.import")}
            </Button>
          </fieldset>
        </section>
      )}
      <section>
        <CardHeader className="pt-0">
          <h2
            tabIndex={-1}
            data-flow-target={asset ? "g09.n3" : undefined}
            className="kq-section-title flex items-center gap-2 text-base font-semibold [&_svg]:size-5"
          >
            <Network /> {t("cp.data.replica")}
          </h2>
        </CardHeader>
        <CardContent className="space-y-3">
          {!asset ? (
            <p className="text-sm text-muted-foreground">{t("cp.data.selectAssetForVersions")}</p>
          ) : null}
          <DataPagination
            label={t("dataMarket.version")}
            page={versionPage}
            total={versions.data?.total}
            disabled={isImporting}
            onChange={(page) => {
              if (policyEdited.current && !window.confirm(t("cp.data.discardPolicy"))) return;
              setVersionPage(page);
              setVersionId(null);
              setReplicaPage(0);
            }}
          />
          {asset && versions.isSuccess ? (
            <VersionList
              versions={versions.data?.versions ?? []}
              selected={selectedVersion?.id ?? null}
              onSelect={(next) => {
                if (versionId === next.id) return;
                if (policyEdited.current && !window.confirm(t("cp.data.discardPolicy"))) return;
                setVersionId(next.id);
                setReplicaPage(0);
              }}
            />
          ) : null}
          <QueryFeedback query={versions} onRetry={() => void versions.refetch()} />
          <QueryFeedback query={replicas} onRetry={() => void replicas.refetch()} />
          {asset && !selectedVersion && (versions.data?.versions.length ?? 0) > 0 ? (
            <p className="text-sm text-muted-foreground">{t("cp.data.selectVersionForReplicas")}</p>
          ) : null}
          <DataPagination
            label={t("cp.data.replica")}
            page={replicaPage}
            total={replicas.data?.total}
            onChange={setReplicaPage}
          />
          {selectedVersion && replicas.isSuccess ? (
            <ReplicaList
              readOnly={mobileReadOnly}
              key={`${activeOrganizationId}/${selectedVersion.id}`}
              version={selectedVersion}
              replicas={replicas.data?.replicas ?? []}
              refresh={() =>
                cache.invalidateQueries({
                  queryKey: ["cp-data", activeOrganizationId, "replicas", selectedVersion.id],
                })
              }
            />
          ) : null}
          {activeOrganizationId && selectedVersion ? (
            <DataDisclosurePolicyPanel
              organizationId={activeOrganizationId}
              versionId={selectedVersion.id}
              draftEdited={policyEdited}
            />
          ) : null}
        </CardContent>
      </section>
    </div>
  );

  const requestPanel = (
    <section key="requests" className="min-w-0">
      <CardHeader className="gap-3 pt-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2
            id="data-requests"
            data-flow-target="g04.n3 g09.n6"
            tabIndex={-1}
            ref={requestsTitle}
            className="kq-section-title flex min-h-9 scroll-mt-20 items-center gap-2 text-base font-semibold [&_svg]:size-5"
          >
            <ShieldCheck /> {t("cp.data.permissions")}
          </h2>
          <div className="flex min-w-0 items-center gap-2">
            <NativeSelect
              aria-label={t("cp.data.reviewStatus")}
              value={requestStatus ?? ""}
              onChange={(event) => filterRequests(event.target.value)}
              disabled={Boolean(reviewingRequestId)}
            >
              <option value="">{t("common.all")}</option>
              {requestStatuses.map((status) => (
                <option value={status} key={status}>
                  {t(`cp.data.status.${status}`)}
                </option>
              ))}
            </NativeSelect>
            {accessRequests.isSuccess && (
              <RefreshButton
                label={t("cp.data.refreshRequests")}
                disabled={accessRequests.isFetching || !!reviewingRequestId}
                onClick={() => void accessRequests.refetch()}
              />
            )}
          </div>
        </div>
        <DataPagination
          label={t("cp.data.permissions")}
          page={requestPage}
          total={accessRequests.data?.total}
          disabled={Boolean(reviewingRequestId)}
          onChange={setRequestPage}
        />
      </CardHeader>
      <CardContent className="divide-y divide-border">
        <QueryFeedback query={accessRequests} onRetry={() => void accessRequests.refetch()} />
        {activeOrganizationId &&
          accessRequests.isSuccess &&
          (accessRequests.data.requests.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("cp.data.noRequests")}</p>
          ) : (
            accessRequests.data.requests.map((request) => (
              <AccessRequestRow
                key={`${activeOrganizationId}:${request.id}`}
                organizationId={activeOrganizationId}
                assetName={request.assetName || assetNames.get(request.assetId)}
                request={request}
                onReview={review}
                canRevoke={!mobileReadOnly}
                disabled={reviewingRequestId !== null}
              />
            ))
          ))}
      </CardContent>
    </section>
  );

  const saving = isCreatingAsset || isImporting || !!reviewingRequestId;
  return (
    <div className="min-w-0 space-y-5" data-testid="cp-data-page">
      <UnsavedChangesDialog
        title={t("cp.data.title")}
        changed={() =>
          saving ||
          !!name.trim() ||
          !!description.trim() ||
          importEdited.current ||
          policyEdited.current
        }
        saving={saving}
      />
      <PageHeader mapAction={<FunctionMaps ids={["G09"]} />} title={t("cp.data.title")} />
      {!activeOrganizationId ? (
        <p className="text-sm text-muted-foreground">{t("cp.data.organizationRequired")}</p>
      ) : null}
      {mobileReadOnly && (
        <p className="text-sm text-muted-foreground">{t("cp.data.desktopOnly")}</p>
      )}
      <div className="grid min-w-0 grid-cols-1 items-start gap-5 xl:grid-cols-2">
        {mobileReadOnly || (openedForReview && singleColumn)
          ? [requestPanel, assetPanel]
          : [assetPanel, requestPanel]}
      </div>
      <section>
        <CardHeader className="pt-0">
          <h2 className="kq-section-title text-base font-semibold">{t("cp.data.imports")}</h2>
        </CardHeader>
        <CardContent className="space-y-3">
          <DataPagination
            label={t("cp.data.imports")}
            page={importPage}
            total={imports.data?.total}
            disabled={Boolean(cancelingId)}
            onChange={setImportPage}
          />
          <QueryFeedback query={imports} onRetry={() => void imports.refetch()} />
          {!imports.isError ? (
            <ImportList
              imports={imports.data?.imports ?? []}
              assetNames={assetNames}
              onCorrect={
                mobileReadOnly ||
                isImporting ||
                isCreatingAsset ||
                agents.isLoading ||
                assetSearch.trim() !== assetQuery
                  ? undefined
                  : correctImport
              }
              onCancel={mobileReadOnly ? undefined : cancelImport}
              canceling={Boolean(cancelingId)}
            />
          ) : null}
        </CardContent>
      </section>
    </div>
  );
}

function DataPagination({
  label,
  page,
  total,
  onChange,
  disabled,
}: {
  label: string;
  page: number;
  total?: number;
  onChange: (page: number) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const offset = page * pageSize;
  const range = useRef<HTMLSpanElement>(null);
  const requestedPage = useRef<number | null>(null);

  function changePage(next: number) {
    requestedPage.current = next;
    onChange(next);
  }

  useEffect(() => {
    if (requestedPage.current !== page || total === undefined) return;
    requestedPage.current = null;
    if (document.activeElement === document.body) range.current?.focus();
  }, [page, total]);

  useEffect(() => {
    if (total !== undefined && page > 0 && offset >= total) {
      onChange(Math.max(0, Math.ceil(total / pageSize) - 1));
    }
  }, [offset, onChange, page, total]);

  if (!total || total <= pageSize || offset >= total) return null;
  return (
    <PaginationControls
      role="group"
      aria-label={label}
      previous={{ disabled: disabled || page === 0, onClick: () => changePage(page - 1) }}
      next={{
        disabled: disabled || offset + pageSize >= total,
        onClick: () => changePage(page + 1),
      }}
    >
      <span ref={range} tabIndex={-1} className="tabular-nums" aria-live="polite">
        {t("common.pagination.range", {
          start: offset + 1,
          end: Math.min(offset + pageSize, total),
          total,
        })}
      </span>
    </PaginationControls>
  );
}

function QueryFeedback({
  query,
  onRetry,
}: {
  query: { error: unknown; isError: boolean; isLoading: boolean };
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  if (query.isLoading) {
    return <p className="text-xs text-muted-foreground">{t("common.loading")}</p>;
  }
  if (!query.isError) return null;
  return (
    <div className="flex flex-wrap items-start gap-2 text-xs text-status-failed" role="alert">
      <span className="min-w-0 break-words">
        {toUserFacingError(query.error, t("cp.data.failed"))}
      </span>
      <RefreshButton
        onClick={onRetry}
        type="button"
        variant="outline"
        label={t("common.refresh")}
      ></RefreshButton>
    </div>
  );
}

function PublicationStatus({ asset }: { asset: DataAssetSummary }) {
  const { t } = useTranslation();
  return (
    <div
      role="status"
      className="space-y-1 border-l-2 border-brand pl-3 text-sm [overflow-wrap:anywhere]"
    >
      <p className="font-medium">{asset.name}</p>
      <p className="select-all font-mono text-xs text-muted-foreground">{asset.id}</p>
      {asset.visibility === "organization" && <p>{t("cp.data.organizationHint")}</p>}
      {asset.visibility === "public" && asset.description && (
        <p className="whitespace-pre-line">{asset.description}</p>
      )}
      {asset.visibility === "public" && asset.lifecycle === "reviewing" && (
        <p>{t("cp.data.publicPending")}</p>
      )}
      {asset.publicationReturn && (
        <>
          <p className="whitespace-pre-line">
            {asset.publicationReturn.feedback
              ? t("dataMarket.returnReason", { reason: asset.publicationReturn.feedback })
              : t("dataMarket.noReturnReason")}
          </p>
          <p>{t("cp.data.returnedHint")}</p>
        </>
      )}
      {asset.visibility === "public" &&
        asset.lifecycle === "published" &&
        asset.accessMode === "request" && <p>{t("cp.data.publicPublished")}</p>}
    </div>
  );
}

function AssetList({
  assets,
  selected,
  onSelect,
  disabled,
}: {
  assets: DataAssetSummary[];
  disabled: boolean;
  selected: string | null;
  onSelect: (asset: DataAssetSummary) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-1">
      {assets.map((asset) => (
        <button
          className="flex w-full items-center justify-between gap-2 border-b p-2 text-left text-xs"
          data-testid={`cp-data-asset-${asset.id}`}
          key={asset.id}
          disabled={disabled}
          aria-pressed={selected === asset.id}
          onClick={() => onSelect(asset)}
          type="button"
        >
          <span className="min-w-0 [overflow-wrap:anywhere]">
            <span>{asset.name}</span>
            <span className="block text-muted-foreground">
              <span className="font-mono" title={asset.id}>
                {asset.id.slice(-8)}
              </span>
              {" · "}
              {t(`dataMarket.visibility.${asset.visibility}`)}
              {asset.visibility === "public" && (
                <> · {t(`dataMarket.accessLabels.${asset.accessMode}`)}</>
              )}
            </span>
          </span>
          <span className="max-w-[48%] shrink-0 text-right">
            {selected === asset.id && <>{t("cp.data.selected")} · </>}
            {asset.publicationReturn
              ? t("cp.data.publicReturned")
              : t(`dataMarket.lifecycleLabels.${asset.lifecycle}`, {
                  defaultValue: asset.lifecycle,
                })}
            {asset.lifecycle === "published" && asset.readyVersionCount === 0 && (
              <span className="block text-muted-foreground">{t("cp.data.awaitingVersion")}</span>
            )}
          </span>
        </button>
      ))}
    </div>
  );
}

function VersionList({
  versions,
  selected,
  onSelect,
}: {
  versions: DataAssetVersion[];
  selected: string | null;
  onSelect: (version: DataAssetVersion) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-1">
      {versions.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("cp.data.versionEmpty")}</p>
      ) : null}
      {versions.map((version) => (
        <button
          className={`flex w-full items-center justify-between gap-2 border-b p-2 text-left text-xs ${
            selected === version.id ? "border-brand text-brand font-semibold" : ""
          }`}
          data-testid={`cp-data-version-${version.id}`}
          key={version.id}
          aria-pressed={selected === version.id}
          onClick={() => onSelect(version)}
          type="button"
        >
          <span className="min-w-0 truncate" title={version.version}>
            {version.version}
          </span>
          <span className="flex shrink-0 items-center gap-2">
            {selected === version.id ? (
              <span className="text-brand">{t("cp.data.selected")}</span>
            ) : null}
            <Badge variant="outline">
              {t(`cp.data.availability.${version.status}`, { defaultValue: version.status })}
            </Badge>
          </span>
        </button>
      ))}
    </div>
  );
}

function ReplicaList({
  replicas,
  version,
  refresh,
  readOnly,
}: {
  readOnly: boolean;
  replicas: Awaited<ReturnType<typeof dataMarketClient.cpReplicas>>["replicas"];
  version: DataAssetVersion;
  refresh: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const isCurrentView = useWorkspaceGuard();
  const cache = useQueryClient();
  const activeOrganizationId = useActiveOrganizationId();
  const [agentId, setAgent] = useState("");
  const [rootId, setRoot] = useState("");
  const [busy, setBusy] = useState(false);
  const attempt = useRef<{ root: string; key: string } | null>(null);
  const agents = useCpAgents();
  const agent = agents.data?.find((a) => a.id === agentId);
  const roots = useCpAgentClusterFileRoots(agentId || null);
  const targets = (roots.data ?? []).filter(
    (r) => r.enabled && r.agentId === agentId && agent?.managedDatasetRootIds?.includes(r.id),
  );
  async function submit(cancelId?: string) {
    if (busy || readOnly || !isCurrentView()) return;
    setBusy(true);
    try {
      if (cancelId) await dataMarketClient.cancelReplica(version.id, cancelId);
      else {
        if (attempt.current?.root !== rootId)
          attempt.current = { root: rootId, key: crypto.randomUUID() };
        await dataMarketClient.createReplica(
          version.id,
          { agentId, managedRootId: rootId, locationKind: "cp-local" },
          attempt.current.key,
        );
        attempt.current = null;
      }
      await refresh();
    } catch (err) {
      if (!isCurrentView()) return;
      if (err instanceof ApiError && apiErrorReason(err) === "DATA_REPLICA_DISCLOSURE_REQUIRED") {
        void cache.invalidateQueries({
          queryKey: ["cp-data", activeOrganizationId, "disclosure-policy", version.id],
        });
        toast.error(t("cp.data.replicaDisclosureRequired"));
        document.getElementById("cp-disclosure-policy")?.focus();
      } else {
        toast.error(toUserFacingError(err, t("cp.data.failed")));
      }
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2">
      {!readOnly && version.status === "ready" && (
        <>
          <p className="text-xs text-muted-foreground">
            {t("cp.data.replicaPolicyHint")}{" "}
            <button
              type="button"
              className="text-brand underline"
              onClick={() => document.getElementById("cp-disclosure-policy")?.focus()}
            >
              {t("cp.data.disclosure.title")}
            </button>
          </p>
          <NativeSelect
            aria-label={t("cp.data.replicaAgent")}
            value={agentId}
            disabled={busy || agents.isLoading || agents.isError}
            onChange={(event) => {
              setAgent(event.target.value);
              setRoot("");
            }}
          >
            <option value="">{t("cp.data.replicaAgent")}</option>
            {(agents.data ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.hostname}
              </option>
            ))}
          </NativeSelect>
          <QueryFeedback query={agents} onRetry={() => void agents.refetch()} />
          {agents.isSuccess && !agents.data.length && (
            <p className="text-xs text-muted-foreground">{t("cp.data.agentEmpty")}</p>
          )}
          <NativeSelect
            aria-label={t("cp.data.replicaRoot")}
            value={rootId}
            disabled={!agentId || busy || !roots.isSuccess || !targets.length}
            onChange={(event) => setRoot(event.target.value)}
          >
            <option value="">{t("cp.data.replicaRoot")}</option>
            {targets.map((root) => (
              <option key={root.id} value={root.id}>
                {root.label}
              </option>
            ))}
          </NativeSelect>
          {agentId && <QueryFeedback query={roots} onRetry={() => void roots.refetch()} />}
          {agentId && agents.isSuccess && roots.isSuccess && !targets.length && (
            <p className="text-xs text-muted-foreground">{t("cp.data.managedRootEmpty")}</p>
          )}
          <Button
            disabled={
              busy ||
              !agents.isSuccess ||
              !roots.isSuccess ||
              !targets.some((root) => root.id === rootId)
            }
            onClick={() => void submit()}
          >
            {t("cp.data.createReplica")}
          </Button>
        </>
      )}
      {replicas.length === 0 && (
        <p className="text-xs text-muted-foreground">{t("cp.data.replicaEmpty")}</p>
      )}
      {replicas.map((replica) => (
        <div
          className="flex flex-wrap items-center gap-2 text-xs [overflow-wrap:anywhere]"
          key={replica.id}
        >
          {t("cp.data.runnableCenter", {
            center: `${replica.siteId}/${replica.clusterId}`,
            status: t(`cp.data.availability.${replica.status}`, { defaultValue: replica.status }),
          })}
          {replica.disclosureRequired && <span>{t("cp.data.replicaDisclosureLost")}</span>}
          {replica.cleanupPending !== undefined &&
            ["failed", "mismatch", "deleted", "expired"].includes(replica.status) && (
              <span>
                {t(
                  replica.cleanupPending
                    ? "cp.data.replicaCleanupPending"
                    : "cp.data.replicaCleanupDone",
                )}
              </span>
            )}
          {!readOnly && ["pending", "syncing"].includes(replica.status) && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void submit(replica.id)}
            >
              {t("cp.data.cancelReplica")}
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}

function ImportList({
  imports,
  assetNames,
  onCorrect,
  onCancel,
  canceling,
}: {
  assetNames: Map<string, string>;
  onCorrect?: (item: DataAssetImport) => void;
  onCancel?: (assetId: string, importId: string) => Promise<void>;
  canceling: boolean;
  imports: Awaited<ReturnType<typeof dataMarketClient.cpImports>>["imports"];
}) {
  const { t, i18n } = useTranslation();
  return (
    <div className="space-y-1">
      {imports.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("cp.data.importEmpty")}</p>
      ) : null}
      {imports.map((item) => {
        const statusKey =
          item.status === "completed"
            ? "cp.data.importAvailable"
            : item.status === "failed"
              ? "cp.data.importFailed"
              : item.status === "running"
                ? "cp.data.importScanning"
                : item.status === "pending"
                  ? "cp.data.importWaiting"
                  : "cp.data.importCanceled";
        return (
          <div className="border-b px-2 py-3 text-sm" key={item.id}>
            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <span className="font-medium" title={item.assetId}>
                  {assetNames.has(item.assetId)
                    ? `${assetNames.get(item.assetId)} · ${item.assetId.slice(-8)}`
                    : item.assetId}
                </span>
                <p className="text-xs text-muted-foreground">
                  {item.version} ·{" "}
                  {t(
                    item.sourceKind === "cp-local"
                      ? "cp.data.cpLocalSource"
                      : item.sourceKind === "platform-object"
                        ? "cp.data.objectSource"
                        : "cp.data.netdriveSource",
                  )}
                  {" · "}
                  <time dateTime={item.createdAt}>
                    {new Date(item.createdAt).toLocaleString(i18n?.language)}
                  </time>
                </p>
              </div>
              <Badge variant={item.status === "failed" ? "failed" : "outline"}>
                {t(statusKey)}
              </Badge>
              {onCancel &&
              item.sourceKind === "cp-local" &&
              (item.status === "pending" || item.status === "running") ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={canceling}
                  onClick={() => void onCancel(item.assetId, item.id)}
                >
                  {t("cp.data.cancelImport")}
                </Button>
              ) : null}
            </div>
            {item.status === "failed" && (
              <p className="mt-1 break-words text-status-failed">
                {t(importErrorKey(item.errorMessage))}
              </p>
            )}
            {onCorrect && (item.status === "failed" || item.status === "canceled") && (
              <Button className="mt-2" size="sm" variant="outline" onClick={() => onCorrect(item)}>
                {t("cp.data.correctImport")}
              </Button>
            )}
          </div>
        );
      })}
    </div>
  );
}

type AccessDecision =
  | Parameters<typeof dataMarketClient.reviewCpAccessRequest>[1]
  | { decision: "revoke"; reason: string };

function AccessRequestRow({
  organizationId,
  assetName,
  request,
  onReview,
  canRevoke,
  disabled,
}: {
  organizationId: string;
  assetName?: string;
  request: DataAccessRequest;
  canRevoke: boolean;
  onReview: (request: DataAccessRequest, decision: AccessDecision) => Promise<void>;
  disabled: boolean;
}) {
  const { t, i18n } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [decision, setDecision] = useState<AccessDecision["decision"] | null>(null);
  const [reason, setReason] = useState("");
  const [expiry, setExpiry] = useState("");
  const [error, setError] = useState<string | null>(null);
  const summary = useRef<HTMLButtonElement>(null);
  const note = useRef<HTMLTextAreaElement>(null);
  const deadline = useRef<HTMLInputElement>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  const details = useQuery({
    enabled: expanded,
    queryKey: ["cp-data", organizationId, "access-request", request.id],
    queryFn: () => dataMarketClient.cpAccessRequest(request.id),
    refetchInterval: ({ state }) => (state.data?.grant?.status === "active" ? 15_000 : false),
    retry: false,
  });
  const capability = t(`cp.data.capability.${request.capability}`);
  const subject = t(`cp.data.subject.${request.subjectKind}`, { id: request.subjectId });
  const pending = request.status === "pending";
  const grant = details.isSuccess ? details.data.grant : undefined;
  const revocable =
    canRevoke && expanded && grant?.status === "active" && request.status === "approved";

  function grantLabel(approval: DataAccessRequest) {
    if (!grant) return t("cp.data.grantInactive");
    if (grant.status === "revoked") return t("cp.data.grantRevoked");
    if (grant.status === "expired") return t("cp.data.grantExpired");
    if (!approval.expiresAt) return t("dataMarket.noExpiry");
    return t("dataMarket.expiresAt", {
      time: new Date(approval.expiresAt).toLocaleString(i18n?.language),
    });
  }

  useEffect(() => {
    if (decision === "reject" || decision === "revoke") note.current?.focus();
    if (decision === "approve") deadline.current?.focus();
  }, [decision]);
  useEffect(() => {
    if (error) feedback.current?.focus();
  }, [error]);

  function finish() {
    setDecision(null);
    setError(null);
    setReason("");
    setExpiry("");
    const active = document.activeElement;
    if (active === document.body || summary.current?.closest("article")?.contains(active)) {
      summary.current?.focus();
    }
  }

  async function confirm() {
    if (!decision || disabled) return;
    if (decision === "revoke" && (!revocable || !reason.trim())) return;
    if (decision !== "revoke" && !pending) return;
    const end = expiry ? new Date(expiry) : null;
    if (decision === "approve" && end && !(end.getTime() > Date.now())) {
      setError(t("cp.data.invalidExpiry"));
      return;
    }
    setError(null);
    try {
      if (decision === "revoke") {
        await onReview(request, { decision, reason: reason.trim() });
      } else {
        await onReview(request, {
          decision,
          ...(decision === "approve" && end ? { expiresAt: end.toISOString() } : {}),
          ...(decision === "reject" && reason.trim() ? { reason: reason.trim() } : {}),
        });
      }
      finish();
    } catch (cause) {
      setError(toUserFacingError(cause, t("cp.data.reviewFailed")));
    }
  }

  const confirmationLabels = {
    approve: "cp.data.confirmApprove",
    reject: "cp.data.confirmReject",
    revoke: "cp.data.confirmRevoke",
  };
  return (
    <article
      className="space-y-2 py-4 text-sm [overflow-wrap:anywhere]"
      aria-labelledby={`request-${request.id}`}
    >
      <button
        className="grid w-full gap-1 text-left"
        type="button"
        ref={summary}
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <span className="flex flex-wrap items-center gap-2">
          <span id={`request-${request.id}`} className="min-w-0 flex-1 font-semibold">
            {assetName || request.assetId}
          </span>
          <Badge variant="outline">{capability}</Badge>
          <Badge variant={pending ? "pending" : "outline"}>
            {t(`cp.data.status.${request.status}`)}
          </Badge>
          <ChevronDown aria-hidden className={expanded ? "size-4 rotate-180" : "size-4"} />
        </span>
        <span>{subject}</span>
        {request.reason && (
          <span className="whitespace-pre-line text-muted-foreground">{request.reason}</span>
        )}
      </button>
      {expanded && (
        <div
          className="space-y-1 border-l-2 border-border pl-3"
          data-testid="cp-data-access-request-detail"
        >
          <QueryFeedback query={details} onRetry={() => void details.refetch()} />
          {details.isSuccess && (
            <>
              <p>{t("cp.data.requestAsset", { id: details.data.assetId })}</p>
              <p>
                {t("cp.data.requestedBy", {
                  id: details.data.requesterUserId,
                  time: new Date(details.data.createdAt).toLocaleString(i18n?.language),
                })}
              </p>
              {details.data.decisionReason && (
                <p>{t("cp.data.requestDecision", { decision: details.data.decisionReason })}</p>
              )}
              {details.data.status === "approved" && <p>{grantLabel(details.data)}</p>}
            </>
          )}
        </div>
      )}
      {pending && !decision && (
        <div className="flex gap-2">
          <Button disabled={disabled} size="sm" onClick={() => setDecision("approve")}>
            {t("cp.data.approve")}
          </Button>
          <Button
            disabled={disabled}
            size="sm"
            variant="outline"
            onClick={() => setDecision("reject")}
          >
            {t("cp.data.reject")}
          </Button>
        </div>
      )}
      {revocable && !decision && (
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          onClick={() => setDecision("revoke")}
        >
          {t("cp.data.revokeGrant")}
        </Button>
      )}
      {decision && (decision === "revoke" ? revocable : pending) && (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void confirm();
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !disabled) finish();
          }}
        >
          {decision === "approve" ? (
            <label className="grid gap-1 font-medium">
              {t("cp.data.expiry")}
              <Input
                ref={deadline}
                type="datetime-local"
                value={expiry}
                disabled={disabled}
                onChange={(event) => {
                  setError(null);
                  setExpiry(event.target.value);
                }}
              />
              {!expiry && (
                <span className="font-normal text-muted-foreground">{t("cp.data.openEnded")}</span>
              )}
            </label>
          ) : (
            <label className="grid gap-1 font-medium">
              {t(decision === "revoke" ? "cp.data.revocationReason" : "cp.data.applicantReason")}
              <Textarea
                ref={note}
                required={decision === "revoke"}
                maxLength={2000}
                value={reason}
                disabled={disabled}
                onChange={(event) => {
                  setError(null);
                  setReason(event.target.value);
                }}
              />
            </label>
          )}
          {decision === "revoke" && (
            <p>{t("cp.data.revocationImpact", { subject, asset: assetName || request.assetId })}</p>
          )}
          {error && (
            <p role="alert" ref={feedback} tabIndex={-1} className="text-status-failed">
              {error}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              size="sm"
              disabled={disabled || (decision === "revoke" && !reason.trim())}
            >
              {t(confirmationLabels[decision])}
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={finish}>
              {t("common.cancel")}
            </Button>
          </div>
        </form>
      )}
    </article>
  );
}
