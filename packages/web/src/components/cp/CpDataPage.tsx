import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Database, HardDriveDownload, Network, ShieldCheck } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useActiveOrganizationId } from "../../lib/active-organization";
import {
  type CpDataImportSource,
  type DataAccessRequest,
  type DataAssetSummary,
  type DataAssetVersion,
  dataMarketClient,
} from "../../lib/data-market-client";
import { useCpAgentClusterFileRoots, useCpAgents } from "../../lib/use-cp-agents";
import { useMobileMutationBlocked } from "../../lib/use-mobile-mutation-blocked";
import { useWorkspaceGuard } from "../../lib/use-workspace-guard";
import { toUserFacingError } from "../../lib/user-facing-error";
import { PathPickerField, type PathPickerSelection } from "../files/PathPickerSheet";
import { FunctionMaps } from "../function-maps/FunctionMaps";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { CardContent, CardHeader, CardTitle } from "../ui/card";
import { Input, Textarea } from "../ui/input";
import { NativeSelect } from "../ui/native-select";
import { PageHeader, PageShell } from "../ui/page";
import { RefreshButton } from "../ui/refresh-button";
import { ResourceSelectField } from "../ui/resource-select-field";
import { DataDisclosurePolicyPanel } from "./DataDisclosurePolicyPanel";

export function CpDataPage() {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const activeOrganizationId = useActiveOrganizationId();
  const previousOrganizationId = useRef(activeOrganizationId);
  const isCurrentView = useWorkspaceGuard();
  const mobileReadOnly = useMobileMutationBlocked("/cp/data/assets");
  const selectedAssetIdRef = useRef<string | null>(null);
  const [asset, setAsset] = useState<DataAssetSummary | null>(null);
  const [selectedVersion, setSelectedVersion] = useState<DataAssetVersion | null>(null);
  const [name, setName] = useState("");
  const [version, setVersion] = useState("v1");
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
  const assets = useQuery({
    enabled: Boolean(activeOrganizationId),
    queryKey: ["cp-data", activeOrganizationId, "assets"],
    queryFn: () => dataMarketClient.cpAssets(),
  });
  const versions = useQuery({
    enabled: Boolean(activeOrganizationId && asset),
    queryKey: ["cp-data", activeOrganizationId, "versions", asset?.id],
    queryFn: () => dataMarketClient.cpVersions(asset?.id ?? ""),
  });
  const replicas = useQuery({
    enabled: Boolean(activeOrganizationId && selectedVersion),
    queryKey: ["cp-data", activeOrganizationId, "replicas", selectedVersion?.id],
    queryFn: () => dataMarketClient.cpReplicas(selectedVersion?.id ?? ""),
    refetchInterval: (q) =>
      q.state.data?.replicas.some((r) => ["pending", "syncing"].includes(r.status)) ? 5000 : false,
  });
  const imports = useQuery({
    enabled: Boolean(activeOrganizationId),
    queryKey: ["cp-data", activeOrganizationId, "imports"],
    queryFn: () => dataMarketClient.cpImports(),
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
    void cache.invalidateQueries({ queryKey: ["cp-data", activeOrganizationId, "versions"] });
    void cache.invalidateQueries({ queryKey: ["cp-data", activeOrganizationId, "replicas"] });
  }, [activeOrganizationId, cache, imports.data]);
  const accessRequests = useQuery({
    enabled: Boolean(activeOrganizationId),
    queryKey: ["cp-data", activeOrganizationId, "access-requests"],
    queryFn: () => dataMarketClient.cpAccessRequests(),
  });

  useLayoutEffect(() => {
    selectedAssetIdRef.current = asset?.id ?? null;
  }, [asset]);

  useEffect(() => {
    const previous = previousOrganizationId.current;
    previousOrganizationId.current = activeOrganizationId;
    if (previous === activeOrganizationId) return;
    setAsset(null);
    setSelectedVersion(null);
    setAgentId("");
    setManagedRootId("");
    setRelativePath("");
    setSourceFile(null);
    setUploadFile(null);
    setUploadSessionId("");
    setSourceKind("cp-local");
    cache.removeQueries({ queryKey: ["cp-data", previous] });
  }, [activeOrganizationId, cache]);

  async function cancelImport(assetId: string, importId: string) {
    const organization = activeOrganizationId;
    if (!organization || cancelingId) return;
    setCancelingId(importId);
    try {
      await dataMarketClient.cancelCpImport(assetId, importId);
    } catch (err) {
      if (isCurrentView()) toast.error(toUserFacingError(err, t("cp.data.cancelFailed")));
    } finally {
      setCancelingId(null);
      await refreshOrganization(organization);
    }
  }

  function resetUpload() {
    setUploadFile(null);
    setUploadSessionId("");
  }

  async function refreshOrganization(organizationId: string): Promise<void> {
    await Promise.all([
      cache.invalidateQueries({ queryKey: ["cp-data", organizationId, "assets"] }),
      cache.invalidateQueries({ queryKey: ["cp-data", organizationId, "versions"] }),
      cache.invalidateQueries({ queryKey: ["cp-data", organizationId, "replicas"] }),
      cache.invalidateQueries({ queryKey: ["cp-data", organizationId, "imports"] }),
      cache.invalidateQueries({ queryKey: ["cp-data", organizationId, "access-requests"] }),
    ]);
  }

  async function createAsset(): Promise<void> {
    if (!name.trim() || !activeOrganizationId || assets.isError || isCreatingAsset) return;
    const operationOrganizationId = activeOrganizationId;
    setIsCreatingAsset(true);
    try {
      const created = await dataMarketClient.createCpAsset({
        name: name.trim(),
        visibility: "organization",
      });
      await refreshOrganization(operationOrganizationId);
      if (!isCurrentView()) return;
      resetUpload();
      setAsset(created);
      setSelectedVersion(null);
      setName("");
      toast.success(t("cp.data.created"));
    } catch (error) {
      if (isCurrentView()) {
        toast.error(toUserFacingError(error, t("cp.data.failed")));
      }
    } finally {
      setIsCreatingAsset(false);
    }
  }

  async function importVersion(): Promise<void> {
    if (!asset || !activeOrganizationId || !version.trim() || versions.isError || isImporting)
      return;
    if (
      sourceKind === "cp-local" &&
      (!agentId.trim() || !managedRootId.trim() || !relativePath.trim())
    ) {
      toast.error(t("cp.data.managedRootRequired"));
      return;
    }
    const operationOrganizationId = activeOrganizationId;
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
      await refreshOrganization(operationOrganizationId);
      if (!isCurrentView()) return;
      if (selectedAssetIdRef.current !== result.version.assetId) return;
      setSelectedVersion(result.version);
      if (result.replayed && result.dataImport.status === "failed") {
        toast.error(toUserFacingError(result.dataImport.errorMessage, t("cp.data.importFailed")));
        return;
      }
      if (result.dataImport.status === "completed") {
        toast.success(t("cp.data.importAvailable"));
        return;
      }
      if (result.replayed && result.dataImport.status === "canceled") {
        toast.error(t("cp.data.importCanceled"));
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
      if (!isCurrentView()) return;
      const message = toUserFacingError(error, t("cp.data.failed"));
      toast.error(
        message.includes("DATA_IMPORT_UNAVAILABLE") ? t("cp.data.importUnavailable") : message,
      );
    } finally {
      setIsImporting(false);
    }
  }

  async function review(request: DataAccessRequest, decision: AccessDecision): Promise<void> {
    if (!activeOrganizationId || accessRequests.isError || reviewingRequestId) return;
    const operationOrganizationId = activeOrganizationId;
    setReviewingRequestId(request.id);
    try {
      await dataMarketClient.reviewCpAccessRequest(request.id, decision);
      await refreshOrganization(operationOrganizationId);
      if (!isCurrentView()) return;
      await cache.invalidateQueries({
        queryKey: ["cp-data", operationOrganizationId, "access-request", request.id],
      });
    } finally {
      setReviewingRequestId(null);
    }
  }

  const assetPanel = (
    <div key="assets" className="min-w-0 space-y-5">
      <section>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 [&_svg]:size-5">
            <Database /> {t(mobileReadOnly ? "cp.data.assets" : "cp.data.createAsset")}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {!mobileReadOnly && (
            <>
              <Input
                aria-label={t("dataMarket.name")}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={t("dataMarket.name")}
              />
              <Button
                disabled={
                  !name.trim() || !activeOrganizationId || assets.isError || isCreatingAsset
                }
                onClick={() => void createAsset()}
              >
                {t("cp.data.create")}
              </Button>
            </>
          )}
          <QueryFeedback query={assets} onRetry={() => void assets.refetch()} />
          {!assets.isError ? (
            <AssetList
              assets={assets.data?.assets ?? []}
              selected={asset?.id ?? null}
              onSelect={(next) => {
                if (next.id !== asset?.id) resetUpload();
                setAsset(next);
                setSelectedVersion(null);
              }}
            />
          ) : null}
        </CardContent>
      </section>
      {!mobileReadOnly && (
        <section>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 [&_svg]:size-5">
              <HardDriveDownload /> {t("cp.data.import")}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <label className="grid gap-1 text-sm">
              {t("dataMarket.version")}
              <Input
                value={version}
                onChange={(event) => {
                  resetUpload();
                  setVersion(event.target.value);
                }}
                disabled={isImporting}
                placeholder="v1"
              />
            </label>
            <label className="grid gap-1 text-sm">
              {t("cp.data.importSource")}
              <NativeSelect
                value={sourceKind}
                disabled={isImporting}
                onChange={(event) =>
                  setSourceKind(
                    event.target.value === "netdrive"
                      ? "netdrive"
                      : event.target.value === "platform-object"
                        ? "platform-object"
                        : "cp-local",
                  )
                }
              >
                <option value="cp-local">{t("cp.data.localSource")}</option>
                <option value="platform-object">{t("cp.data.uploadSource")}</option>
                <option value="netdrive">NetDrive</option>
              </NativeSelect>
            </label>
            {sourceKind === "netdrive" ? (
              <PathPickerField
                mode="file"
                locations={["cloud"]}
                title={t("cp.data.netdriveFile")}
                description={t("cp.data.netdriveHint")}
                value={sourceFile?.path ?? ""}
                testId="cp-data-netdrive-file"
                onSelect={setSourceFile}
              />
            ) : sourceKind === "platform-object" ? (
              <>
                <label className="grid gap-1 text-sm">
                  {t("cp.data.platformFile")}
                  <Input
                    type="file"
                    key={`${asset?.id}-${version}`}
                    disabled={isImporting}
                    onChange={(e) => {
                      setUploadFile(e.target.files?.[0] ?? null);
                      setUploadSessionId("");
                    }}
                  />
                </label>
                <label className="grid gap-1 text-sm">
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
                <label className="grid gap-1 text-sm">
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
                <label className="grid gap-1 text-sm">
                  <span className="font-medium">{t("cp.data.managedRoot")}</span>
                  <ResourceSelectField
                    resourceType="cluster-file-roots"
                    className="h-10 w-full"
                    value={managedRootId}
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
                <label className="grid gap-1 text-sm">
                  {t("cp.data.relativePath")}
                  <Input
                    value={relativePath}
                    onChange={(event) => setRelativePath(event.target.value)}
                    placeholder={t("cp.data.relativePath")}
                  />
                  <span className="text-xs text-muted-foreground">{t("cp.data.cpLocalHint")}</span>
                </label>
              </>
            )}
            <Button
              disabled={
                !activeOrganizationId ||
                !asset ||
                !version.trim() ||
                (sourceKind === "cp-local"
                  ? !agentId || !managedRootId || !relativePath.trim()
                  : sourceKind === "netdrive"
                    ? !sourceFile?.id
                    : !uploadSessionId.trim() && !uploadFile) ||
                isImporting ||
                versions.isError
              }
              onClick={() => void importVersion()}
            >
              {t("cp.data.import")}
            </Button>
          </CardContent>
        </section>
      )}
      <section>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 [&_svg]:size-5">
            <Network /> {t("cp.data.replica")}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {!asset ? (
            <p className="text-sm text-muted-foreground">{t("cp.data.selectAssetForVersions")}</p>
          ) : null}
          {asset && !versions.isError ? (
            <VersionList
              versions={versions.data?.versions ?? []}
              selected={selectedVersion?.id ?? null}
              onSelect={setSelectedVersion}
            />
          ) : null}
          <QueryFeedback query={versions} onRetry={() => void versions.refetch()} />
          <QueryFeedback query={replicas} onRetry={() => void replicas.refetch()} />
          {asset && !selectedVersion && (versions.data?.versions.length ?? 0) > 0 ? (
            <p className="text-sm text-muted-foreground">{t("cp.data.selectVersionForReplicas")}</p>
          ) : null}
          {selectedVersion && replicas.isSuccess ? (
            <ReplicaList
              readOnly={mobileReadOnly}
              key={`${activeOrganizationId}/${selectedVersion.id}`}
              version={
                versions.data?.versions.find((v) => v.id === selectedVersion.id) ?? selectedVersion
              }
              replicas={replicas.data?.replicas ?? []}
              refresh={() => replicas.refetch()}
            />
          ) : null}
          {activeOrganizationId && selectedVersion ? (
            <DataDisclosurePolicyPanel
              organizationId={activeOrganizationId}
              versionId={selectedVersion.id}
            />
          ) : null}
        </CardContent>
      </section>
    </div>
  );

  const requestPanel = (
    <section key="requests" className="min-w-0">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 [&_svg]:size-5">
          <ShieldCheck /> {t("cp.data.permissions")}
        </CardTitle>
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
                assetName={assets.data?.assets.find((item) => item.id === request.assetId)?.name}
                request={request}
                onReview={review}
                disabled={reviewingRequestId !== null}
              />
            ))
          ))}
      </CardContent>
    </section>
  );

  return (
    <PageShell data-testid="cp-data-page">
      <PageHeader title={t("cp.data.title")} />
      <FunctionMaps ids={["G09"]} />
      {!activeOrganizationId ? (
        <p className="text-sm text-muted-foreground">{t("cp.data.organizationRequired")}</p>
      ) : null}
      {mobileReadOnly && (
        <p className="text-sm text-muted-foreground">{t("cp.data.desktopOnly")}</p>
      )}
      <div className="grid min-w-0 grid-cols-1 items-start gap-5 xl:grid-cols-2">
        {mobileReadOnly ? [requestPanel, assetPanel] : [assetPanel, requestPanel]}
      </div>
      <section>
        <CardHeader>
          <CardTitle>{t("cp.data.imports")}</CardTitle>
        </CardHeader>
        <CardContent>
          <QueryFeedback query={imports} onRetry={() => void imports.refetch()} />
          {!imports.isError ? (
            <ImportList
              imports={imports.data?.imports ?? []}
              onCancel={mobileReadOnly ? undefined : cancelImport}
              canceling={Boolean(cancelingId)}
            />
          ) : null}
        </CardContent>
      </section>
    </PageShell>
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

function AssetList({
  assets,
  selected,
  onSelect,
}: {
  assets: DataAssetSummary[];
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
          onClick={() => onSelect(asset)}
          type="button"
        >
          <span className="min-w-0 truncate" title={asset.name}>
            {asset.name}
          </span>
          <span className="shrink-0">
            {selected === asset.id
              ? t("cp.data.selected")
              : t(`dataMarket.lifecycleLabels.${asset.lifecycle}`, {
                  defaultValue: asset.lifecycle,
                })}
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
            <Badge variant="outline">{version.status}</Badge>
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
      toast.error(toUserFacingError(err, t("cp.data.failed")));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2">
      {!readOnly && version.status === "ready" && (
        <>
          <NativeSelect
            aria-label={t("cp.data.replicaAgent")}
            value={agentId}
            disabled={busy}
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
          <NativeSelect
            aria-label={t("cp.data.replicaRoot")}
            value={rootId}
            disabled={!agentId || busy}
            onChange={(event) => setRoot(event.target.value)}
          >
            <option value="">{t("cp.data.replicaRoot")}</option>
            {targets.map((root) => (
              <option key={root.id} value={root.id}>
                {root.label}
              </option>
            ))}
          </NativeSelect>
          <Button
            disabled={busy || !targets.some((root) => root.id === rootId)}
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
        <div className="flex items-center gap-2 text-xs" key={replica.id}>
          {t("cp.data.runnableCenter", {
            center: `${replica.siteId}/${replica.clusterId}`,
            status: replica.status,
          })}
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
  onCancel,
  canceling,
}: {
  onCancel?: (assetId: string, importId: string) => Promise<void>;
  canceling: boolean;
  imports: Awaited<ReturnType<typeof dataMarketClient.cpImports>>["imports"];
}) {
  const { t } = useTranslation();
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
          <div className=" p-2 text-xs" key={item.id}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                {item.version}, {item.sourceKind}
              </span>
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
            {item.errorMessage ? (
              <p className="mt-1 break-words text-status-failed">
                {toUserFacingError(item.errorMessage, t("cp.data.importFailed"))}
              </p>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

type AccessDecision = Parameters<typeof dataMarketClient.reviewCpAccessRequest>[1];

function AccessRequestRow({
  organizationId,
  assetName,
  request,
  onReview,
  disabled,
}: {
  organizationId: string;
  assetName?: string;
  request: DataAccessRequest;
  onReview: (request: DataAccessRequest, decision: AccessDecision) => Promise<void>;
  disabled: boolean;
}) {
  const { t, i18n } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [decision, setDecision] = useState<"approve" | "reject" | null>(null);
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
  });
  const capability = t(`cp.data.capability.${request.capability}`);
  const subject = t(`cp.data.subject.${request.subjectKind}`, { id: request.subjectId });
  const pending = request.status === "pending";

  useEffect(() => {
    if (decision === "reject") note.current?.focus();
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
    summary.current?.focus();
  }

  async function confirm() {
    if (!decision || disabled || !pending) return;
    const end = expiry ? new Date(expiry) : null;
    if (decision === "approve" && end && !(end.getTime() > Date.now())) {
      setError(t("cp.data.invalidExpiry"));
      return;
    }
    setError(null);
    try {
      await onReview(request, {
        decision,
        ...(decision === "approve" && end ? { expiresAt: end.toISOString() } : {}),
        ...(decision === "reject" && reason.trim() ? { reason: reason.trim() } : {}),
      });
      finish();
    } catch (cause) {
      setError(toUserFacingError(cause, t("cp.data.reviewFailed")));
    }
  }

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
          {details.data && (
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
              {details.data.status === "approved" && (
                <p>
                  {details.data.expiresAt
                    ? t("dataMarket.expiresAt", {
                        time: new Date(details.data.expiresAt).toLocaleString(i18n?.language),
                      })
                    : t("dataMarket.noExpiry")}
                </p>
              )}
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
      {pending && decision && (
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
              {t("cp.data.applicantReason")}
              <Textarea
                ref={note}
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
          {error && (
            <p role="alert" ref={feedback} tabIndex={-1} className="text-status-failed">
              {error}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={disabled}>
              {t(decision === "approve" ? "cp.data.confirmApprove" : "cp.data.confirmReject")}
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
