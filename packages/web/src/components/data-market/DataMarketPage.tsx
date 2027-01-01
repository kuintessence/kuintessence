import { ApiError, apiErrorReason, chemicalElementSymbol } from "@kuintessence/shared/browser";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, RefreshCw, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useActiveOrganizationId } from "../../lib/active-organization";
import { getAuthState } from "../../lib/auth";
import { cloudHistoryScope, type DatasetLookup } from "../../lib/cloud-browser-history";
import {
  type DataAssetVersion,
  type DataCatalogAsset,
  dataMarketClient,
  type MyDataAccessRequest,
} from "../../lib/data-market-client";
import { useWorkspaceGuard } from "../../lib/use-workspace-guard";
import { toUserFacingError } from "../../lib/user-facing-error";
import { ListPageHeader } from "../ListPageHeader";
import { useFluentAppearance } from "../ThemeProvider";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { FormField } from "../ui/form-field";
import { Input, Textarea } from "../ui/input";
import { NativeSelect } from "../ui/native-select";
import { PageShell } from "../ui/page";
import { PaginationControls } from "../ui/pagination-controls";
import { RefreshButton } from "../ui/refresh-button";
import { ResourceSelectField } from "../ui/resource-select-field";
import { statusFilterClasses, ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { UnsavedChangesDialog } from "../ui/unsaved-changes-dialog";

const PAGE_SIZE = 25;

// The visible catalog page can be filtered, public, or several pages away
// from a matching private item. A name is a hint, never the upload target.
async function privateNameMatches(
  name: string,
  kind: DataCatalogAsset["kind"],
  current: () => boolean,
) {
  const matches: DataCatalogAsset[] = [];
  let offset = 0;
  do {
    const result = await dataMarketClient.catalog({
      scope: "private",
      query: name.slice(0, 200),
      limit: 100,
      offset,
    });
    if (!current()) return [];
    matches.push(
      ...result.assets.filter(
        (asset) =>
          asset.visibility === "private" && asset.kind === kind && asset.name.trim() === name,
      ),
    );
    offset += result.assets.length;
    if (!result.assets.length || offset >= result.total) break;
  } while (current());
  return matches;
}

export function DataMarketPage({
  initialSearch = "",
  location,
  onLookupCloud,
}: {
  initialSearch?: string;
  location?: DatasetLookup;
  onLookupCloud?: (query: string) => void;
} = {}) {
  const { t, i18n } = useTranslation();
  const cache = useQueryClient();
  const fluent = useFluentAppearance();
  const organizationId = useActiveOrganizationId();
  const revision = getAuthState().revision;
  const searchInput = useRef<HTMLInputElement>(null);
  const catalogStatus = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState(initialSearch.slice(0, 200));
  const [page, setPage] = useState(location?.page ?? 0);
  const [flowHint, setFlowHint] = useState<string | null>(null);
  useEffect(() => {
    const input = searchInput.current;
    if (!input) return;
    function revealCatalog(event: Event) {
      const step = (event as CustomEvent<string>).detail;
      if (!["g04.n1", "g04.n2", "g04.n3", "g09.n5"].includes(step)) return;
      setScope("catalog");
      setPage(0);
      setSelectedId(null);
      setQuery("");
      setFlowHint(
        step === "g04.n2"
          ? "dataMarket.flowRequest"
          : step === "g04.n3"
            ? "dataMarket.flowStatus"
            : null,
      );
    }
    input.addEventListener("kq:flow-target", revealCatalog);
    return () => input.removeEventListener("kq:flow-target", revealCatalog);
  }, []);
  const [scope, setScope] = useState<"catalog" | "private">(() =>
    window.location.hash === "#private" ? "private" : (location?.catalog ?? "catalog"),
  );
  useEffect(() => {
    if (scope === "catalog" && window.location.hash === "#private") {
      window.history.replaceState(
        window.history.state,
        "",
        window.location.pathname + window.location.search,
      );
    }
  }, [scope]);
  const [selectedId, setSelectedId] = useState<string | null>(location?.selectedId ?? null);
  useEffect(() => {
    if (window.location.pathname !== "/data-market") return;
    const datasetLookup: DatasetLookup = {
      scope: cloudHistoryScope(),
      query,
      catalog: scope,
      page,
      selectedId,
    };
    window.history.replaceState({ ...window.history.state, datasetLookup }, "");
  }, [query, scope, page, selectedId]);
  const isCurrentView = useWorkspaceGuard();
  const [versionTarget, setVersionTarget] = useState<DataCatalogAsset | null>(null);
  const [sameName, setSameName] = useState<DataCatalogAsset[]>([]);
  const conflictHeading = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const heading = conflictHeading.current;
    if (sameName.length === 0 || !heading) return;
    // Leave room for the matching asset and both choices below the warning.
    heading.focus({ preventScroll: true });
    heading.scrollIntoView?.({ block: "center", inline: "nearest" });
  }, [sameName]);
  const versionInput = useRef<HTMLInputElement>(null);
  const [privateName, setPrivateName] = useState("");
  const [lastUpload, setLastUpload] = useState<DataAssetVersion | null>(null);
  const [uploading, setUploading] = useState(false);
  const uploadInFlight = useRef(false);
  const uploadAttempt = useRef<{ binding: string; key: string; assetId?: string } | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const uploadFeedback = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (uploadError && document.activeElement === document.body) uploadFeedback.current?.focus();
  }, [uploadError]);
  const fileInput = useRef<HTMLInputElement>(null);
  const [privateFile, setPrivateFile] = useState<File | null>(null);
  const [privateVersion, setPrivateVersion] = useState("v1");
  const [privateKind, setPrivateKind] = useState<"scientific-dataset" | "licensed-material">(
    "scientific-dataset",
  );
  const [privateElements, setPrivateElements] = useState("");
  const elements = privateElements.split(/[，,\s]+/).filter(Boolean);
  const invalidElements =
    !versionTarget &&
    privateKind === "licensed-material" &&
    elements.some((value) => !chemicalElementSymbol(value));
  const missingElements =
    !versionTarget && privateKind === "licensed-material" && elements.length === 0;
  const [requestingAssetId, setRequestingAssetId] = useState<string | null>(null);
  const search = query.trim();
  const catalog = useQuery({
    queryKey: ["data-market", "catalog", revision, organizationId, scope, search, page],
    queryFn: () =>
      dataMarketClient.catalog({
        scope,
        query: search || undefined,
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
      }),
    retry: false,
  });
  const assets = catalog.data?.assets ?? [];
  const selected = assets.find((asset) => asset.id === selectedId);
  const inspected = selected ?? (search && catalog.data?.total === 1 ? assets[0] : undefined);
  const catalogAssetIds = selected ? [selected.id] : [];
  const myAccessRequests = useQuery({
    enabled: catalogAssetIds.length > 0,
    gcTime: 0,
    refetchInterval: ({ state }) => {
      const expiry = selected && state.data?.activeUseExpiresAt?.[selected.id];
      const remaining = expiry ? Date.parse(expiry) - Date.now() : 0;
      return remaining > 0 ? Math.min(remaining, 15_000) : 15_000;
    },
    retry: false,
    queryKey: ["data-market", "access-requests", "mine", revision, organizationId, catalogAssetIds],
    queryFn: () => dataMarketClient.myAccessRequests(catalogAssetIds),
  });

  function showPage(next: number) {
    catalogStatus.current?.focus();
    setSelectedId(null);
    setPage(next);
  }

  function resetPage() {
    setSelectedId(null);
    setPage(0);
  }

  function switchScope(next: "private" | "catalog") {
    setFlowHint(null);
    setScope(next);
    setLastUpload(null);
    resetPage();
  }

  function searchCatalog(value: string) {
    setLastUpload(null);
    setQuery(value);
    resetPage();
  }

  async function refresh() {
    catalogStatus.current?.focus();
    const result = await catalog.refetch();
    if (result.isSuccess) {
      await cache.invalidateQueries({
        queryKey: ["data-market", "access-requests", "mine", revision, organizationId],
      });
    }
  }

  function changeTarget(target: DataCatalogAsset | null, keepFile = false) {
    if (uploadInFlight.current) return;
    setVersionTarget(target);
    setSameName([]);
    if (!keepFile) {
      setPrivateVersion(target ? "" : "v1");
      setPrivateFile(null);
      if (fileInput.current) fileInput.current.value = "";
    } else if (target?.privateVersions?.includes(privateVersion.trim())) {
      setPrivateVersion("");
    }
    setUploadError(null);
    requestAnimationFrame(() => versionInput.current?.focus());
  }

  async function createPrivate(createSeparate = false): Promise<void> {
    if (
      uploadInFlight.current ||
      (!versionTarget && !privateName.trim()) ||
      !privateFile ||
      !privateVersion.trim()
    )
      return;
    if (privateFile.size === 0 || missingElements || invalidElements) return;
    const input = {
      name: versionTarget?.name ?? privateName.trim(),
      kind: privateKind,
      ...(privateKind === "licensed-material"
        ? { accessMode: "entitlement" as const, sensitivity: "restricted" as const, elements }
        : {}),
    };
    // Metadata and file transfer are separate writes. Keep the original asset
    // when the upload needs another file, version or connection.
    const binding = JSON.stringify([revision, organizationId, versionTarget?.id, input]);
    if (uploadAttempt.current?.binding !== binding) {
      uploadAttempt.current = { binding, key: crypto.randomUUID(), assetId: versionTarget?.id };
    }
    const attempt = uploadAttempt.current;
    uploadInFlight.current = true;
    setUploading(true);
    setUploadError(null);
    try {
      if (!attempt.assetId) {
        if (!createSeparate) {
          const matches = await privateNameMatches(input.name, input.kind, isCurrentView);
          if (!isCurrentView()) return;
          if (matches.length) {
            setSameName(matches);
            return;
          }
        }
        const asset = await dataMarketClient.createPrivateAsset(input, attempt.key);
        if (!isCurrentView()) return;
        attempt.assetId = asset.id;
      }
      const uploaded = await dataMarketClient.uploadAssetFile(
        attempt.assetId,
        privateVersion.trim(),
        privateFile,
      );
      if (!isCurrentView()) return;
      uploadAttempt.current = null;
      setSameName([]);
      setScope("private");
      searchCatalog("");
      setSelectedId(attempt.assetId);
      setLastUpload(uploaded);
      catalogStatus.current?.focus();
      setVersionTarget(null);
      setPrivateName("");
      setPrivateVersion("v1");
      setPrivateFile(null);
      if (fileInput.current) fileInput.current.value = "";
      setPrivateElements("");
      void cache.invalidateQueries({ queryKey: ["data-market", "catalog"] });
      void cache.invalidateQueries({ queryKey: ["usecase-dataset-options", organizationId] });
      toast.success(t("dataMarket.privateUploaded", { name: input.name }));
    } catch (error) {
      if (!isCurrentView()) return;
      if (error instanceof ApiError && apiErrorReason(error) === "DATA_VERSION_EXISTS") {
        setUploadError(t("dataMarket.versionConflict"));
        requestAnimationFrame(() => versionInput.current?.focus());
        return;
      }
      setUploadError(
        attempt.assetId
          ? t(versionTarget ? "dataMarket.versionRetry" : "dataMarket.uploadRetry", {
              name: input.name,
            })
          : toUserFacingError(error, t("dataMarket.createFailed")),
      );
    } finally {
      uploadInFlight.current = false;
      if (isCurrentView()) setUploading(false);
    }
  }

  async function requestAccess(asset: DataCatalogAsset, reason: string): Promise<void> {
    if (requestingAssetId || catalog.isError || !myAccessRequests.isSuccess) return;
    setRequestingAssetId(asset.id);
    try {
      if (asset.visibility === "private" && asset.kind === "licensed-material") {
        await dataMarketClient.requestOwnerEntitlement(asset.id, reason);
      } else {
        await dataMarketClient.requestAccess(asset.id, reason || null);
      }
      if (!isCurrentView()) return;
      await cache.invalidateQueries({
        queryKey: ["data-market", "access-requests", "mine", revision, organizationId],
      });
    } finally {
      if (isCurrentView()) setRequestingAssetId(null);
    }
  }

  const detail = selected ? (
    <DataAssetDetail
      key={`${revision}:${organizationId}:${selected.id}`}
      asset={selected}
      onOpenPrivate={
        scope === "catalog" &&
        selected.visibility === "private" &&
        selected.ownerKind === "user" &&
        !selected.ownerOrgId &&
        !selected.providerOrgId
          ? () => {
              setFlowHint(null);
              setLastUpload(null);
              setScope("private");
              setPage(0);
              setQuery(selected.id);
              setSelectedId(selected.id);
              catalogStatus.current?.focus();
            }
          : undefined
      }
      onAddVersion={
        scope === "private" &&
        selected.kind === "scientific-dataset" &&
        selected.visibility === "private" &&
        !uploading &&
        !privateFile &&
        !privateName.trim() &&
        !privateElements.trim() &&
        !versionTarget
          ? () => changeTarget(selected)
          : undefined
      }
      uploadedVersion={lastUpload?.assetId === selected.id ? lastUpload : null}
      activeUse={
        myAccessRequests.isSuccess && myAccessRequests.data.activeUseAssetIds.includes(selected.id)
      }
      readyVersions={myAccessRequests.data?.readyVersions?.[selected.id]}
      directUse={myAccessRequests.data?.directUseAssetIds?.includes(selected.id) ?? false}
      activeUntil={myAccessRequests.data?.activeUseExpiresAt?.[selected.id]}
      accessStateReady={!catalog.isError && myAccessRequests.isSuccess}
      accessStateError={catalog.isError || myAccessRequests.isError}
      retryAccess={() => void (catalog.isError ? catalog.refetch() : myAccessRequests.refetch())}
      requesting={requestingAssetId !== null}
      request={
        myAccessRequests.data?.requests.find((candidate) => candidate.assetId === selected.id) ??
        null
      }
      onRequest={(reason) => requestAccess(selected, reason)}
      onWithdraw={async (id) => {
        if (requestingAssetId) return;
        setRequestingAssetId(selected.id);
        try {
          await dataMarketClient.cancelAccessRequest(id);
        } finally {
          if (isCurrentView()) {
            await myAccessRequests.refetch();
            setRequestingAssetId(null);
          }
        }
      }}
    />
  ) : null;

  return (
    <PageShell className="kq-list-page" data-testid="data-market-page">
      <UnsavedChangesDialog
        title={t("dataMarket.privateUpload")}
        changed={() =>
          uploading ||
          !!privateFile ||
          !!privateName.trim() ||
          !!privateElements.trim() ||
          privateVersion !== (versionTarget ? "" : "v1")
        }
        saving={uploading}
      />
      <ListPageHeader
        mapId="G04"
        title={t("dataMarket.title")}
        actions={
          <RefreshButton
            variant="outline"
            onClick={() => void refresh()}
            disabled={catalog.isFetching}
            label={t("common.refresh")}
          >
            <RefreshCw />
          </RefreshButton>
        }
      />
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        <section className="kq-list-surface min-w-0">
          <CardHeader className="gap-3 fluent:pt-0">
            <ToggleGroup
              type="single"
              role="radiogroup"
              aria-label={t("dataMarket.catalog")}
              value={scope}
              onValueChange={(value) => {
                if (value === "catalog" || value === "private") {
                  switchScope(value);
                }
              }}
            >
              <ToggleGroupItem value="catalog" className={statusFilterClasses}>
                {t("dataMarket.catalog")}
              </ToggleGroupItem>
              <ToggleGroupItem value="private" className={statusFilterClasses}>
                {t("dataMarket.myPrivate")}
              </ToggleGroupItem>
            </ToggleGroup>
            <Input
              ref={searchInput}
              data-flow-target="g04.n1 g09.n5"
              data-flow-fallback="g04.n2 g04.n3"
              type="search"
              maxLength={200}
              value={query}
              onChange={(event) => searchCatalog(event.target.value)}
              placeholder={t(
                scope === "private" ? "dataMarket.searchPrivate" : "dataMarket.search",
              )}
              aria-label={t("dataMarket.search")}
              aria-describedby={flowHint && !selected ? "data-market-flow-hint" : undefined}
            />
            {flowHint && !selected && (
              <p role="status" id="data-market-flow-hint" className="text-sm text-muted-foreground">
                {t(flowHint)}
              </p>
            )}
          </CardHeader>
          <CardContent className="space-y-2">
            <div
              ref={catalogStatus}
              tabIndex={-1}
              role="status"
              className="text-sm text-muted-foreground tabular-nums focus-visible:outline-ring"
            >
              {catalog.isFetching
                ? t("common.loading")
                : catalog.isSuccess
                  ? t("dataMarket.total", { count: catalog.data.total })
                  : null}
            </div>
            {catalog.isError && (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-3 border-l-2 border-status-failed py-2 pl-3 text-sm"
              >
                <div>
                  <p className="font-medium text-status-failed">{t("dataMarket.catalogFailed")}</p>
                  {catalog.data && (
                    <p className="mt-1 text-muted-foreground">
                      {t("dataMarket.staleCatalog", {
                        time: new Date(catalog.dataUpdatedAt).toLocaleString(i18n?.language),
                      })}
                    </p>
                  )}
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={catalog.isFetching}
                  onClick={() => void refresh()}
                >
                  <RefreshCw /> {t("common.retry")}
                </Button>
              </div>
            )}
            {assets.map((asset) => {
              const expanded = fluent && asset.id === selectedId;
              const label = t(`dataMarket.visibility.${asset.visibility}`, {
                defaultValue: asset.visibility,
              });
              return (
                <div key={asset.id} className="kq-asset">
                  <button
                    type="button"
                    data-testid={`data-asset-${asset.id}`}
                    aria-expanded={fluent ? expanded : undefined}
                    aria-controls={expanded ? "asset-details" : undefined}
                    className="w-full border-border p-3 text-left fluent:rounded-md fluent:hover:bg-background"
                    onClick={() => setSelectedId(expanded ? null : asset.id)}
                  >
                    <span className="flex items-center justify-between gap-3">
                      <span className="min-w-0 font-medium fluent:text-base fluent:font-semibold [overflow-wrap:anywhere]">
                        {asset.name}
                      </span>
                      <span className="flex shrink-0 items-center gap-2">
                        <Badge variant="outline">{label}</Badge>
                        {fluent && (
                          <ChevronDown
                            size={16}
                            aria-hidden
                            className={expanded ? "rotate-180" : undefined}
                          />
                        )}
                      </span>
                    </span>
                    {!asset.privateVersions && (
                      <span
                        className="mt-1 block font-mono text-xs text-muted-foreground"
                        title={asset.id}
                      >
                        {asset.id.slice(-8)}
                      </span>
                    )}
                    {asset.privateVersions && (
                      <span className="mt-1 block text-xs text-muted-foreground [overflow-wrap:anywhere]">
                        {asset.privateVersions.length
                          ? asset.privateVersions.slice(0, expanded ? undefined : 3).join(" · ")
                          : t("dataMarket.noVersion")}
                        {!expanded && asset.privateVersions.length > 3 ? " …" : ""} ·{" "}
                        {asset.updatedAt &&
                          new Date(asset.updatedAt).toLocaleString(i18n?.language)}{" "}
                        · {asset.id.slice(-8)}
                      </span>
                    )}
                    {!expanded && asset.description?.trim() && (
                      <span className="kq-prose mt-1 line-clamp-2 text-sm text-muted-foreground">
                        {asset.description}
                      </span>
                    )}
                    {asset.tags?.length > 0 && (
                      <span className="mt-2 flex flex-wrap gap-1.5">
                        {asset.tags.map((tag) => (
                          <span
                            key={tag}
                            className="max-w-full rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]"
                          >
                            {tag}
                          </span>
                        ))}
                      </span>
                    )}
                  </button>
                  {expanded && detail}
                </div>
              );
            })}
            {catalog.isSuccess && !catalog.isFetching && assets.length === 0 && (
              <div className="space-y-3 py-8 text-center text-sm text-muted-foreground">
                <p>
                  {page > 0
                    ? t("dataMarket.emptyPage")
                    : search
                      ? t("dataMarket.noMatches")
                      : scope === "private"
                        ? t("dataMarket.emptyPrivate")
                        : t("dataMarket.empty")}
                </p>
                {page === 0 && search && scope === "private" && onLookupCloud && (
                  <Button variant="link" size="sm" onClick={() => onLookupCloud(search)}>
                    {t("dataMarket.findCloudFile")}
                  </Button>
                )}
                {page === 0 && search && scope === "catalog" && (
                  <Button
                    variant="link"
                    size="sm"
                    onClick={() => {
                      switchScope("private");
                      searchInput.current?.focus();
                    }}
                  >
                    {t("dataMarket.findPrivateFile")}
                  </Button>
                )}
                {page > 0 ? (
                  <Button variant="outline" size="sm" onClick={() => showPage(0)}>
                    {t("dataMarket.firstPage")}
                  </Button>
                ) : search ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      searchCatalog("");
                      searchInput.current?.focus();
                    }}
                  >
                    {t("dataMarket.clearSearch")}
                  </Button>
                ) : null}
              </div>
            )}
            {catalog.data && (page > 0 || catalog.data.total > PAGE_SIZE) && (
              <PaginationControls
                className="mt-4 border-t border-border pt-4"
                previous={{
                  disabled: !page || catalog.isFetching,
                  onClick: () => showPage(page - 1),
                }}
                next={{
                  disabled: (page + 1) * PAGE_SIZE >= catalog.data.total || catalog.isFetching,
                  onClick: () => showPage(page + 1),
                }}
              >
                {t("dataMarket.page", {
                  page: page + 1,
                  pages: Math.ceil(catalog.data.total / PAGE_SIZE),
                })}
              </PaginationControls>
            )}
          </CardContent>
        </section>
        <div className="kq-list-surface min-w-0 space-y-5">
          <section>
            <CardHeader className="fluent:pt-1.5">
              <CardTitle className="kq-section-title">
                {versionTarget
                  ? t("dataMarket.newVersionFor", { name: versionTarget.name })
                  : t("dataMarket.createPrivate")}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <fieldset
                className="kq-field-grid grid-cols-1"
                disabled={uploading}
                aria-busy={uploading}
                onChange={() => {
                  setUploadError(null);
                  setSameName([]);
                }}
              >
                <p className="text-sm text-muted-foreground">
                  {t(
                    privateKind === "licensed-material"
                      ? "dataMarket.licensedRestriction"
                      : "dataMarket.privateRestriction",
                  )}
                </p>
                {versionTarget ? (
                  <div className="space-y-1 text-sm [overflow-wrap:anywhere]">
                    <p title={versionTarget.id}>
                      {versionTarget.name} · {versionTarget.id.slice(-8)}
                    </p>
                    {versionTarget.privateVersions?.length ? (
                      <p className="text-muted-foreground">
                        {versionTarget.privateVersions.join(" · ")}
                      </p>
                    ) : null}
                    <Button variant="outline" type="button" onClick={() => changeTarget(null)}>
                      {t("common.cancel")}
                    </Button>
                  </div>
                ) : (
                  <FormField id="private-data-name" label={t("dataMarket.name")}>
                    {(field) => (
                      <Input
                        {...field}
                        required
                        maxLength={255}
                        value={privateName}
                        onChange={(event) => setPrivateName(event.target.value)}
                      />
                    )}
                  </FormField>
                )}
                <FormField id="private-data-version" label={t("dataMarket.version")}>
                  {(field) => (
                    <Input
                      {...field}
                      required
                      ref={versionInput}
                      maxLength={100}
                      value={privateVersion}
                      onChange={(event) => setPrivateVersion(event.target.value)}
                      placeholder={versionTarget ? t("dataMarket.enterNewVersion") : "v1"}
                    />
                  )}
                </FormField>
                {!versionTarget && (
                  <FormField label={t("dataMarket.privateKind")}>
                    {(field) => (
                      <NativeSelect
                        {...field}
                        value={privateKind}
                        onChange={(event) => {
                          if (privateFile) {
                            setPrivateFile(null);
                            if (fileInput.current) fileInput.current.value = "";
                            toast.info(t("dataMarket.reselectFile"));
                          }
                          setUploadError(null);
                          setPrivateKind(
                            event.target.value as "scientific-dataset" | "licensed-material",
                          );
                        }}
                      >
                        <option value="scientific-dataset">{t("dataMarket.kindScientific")}</option>
                        <option value="licensed-material">{t("dataMarket.kindLicensed")}</option>
                      </NativeSelect>
                    )}
                  </FormField>
                )}
                {!versionTarget && privateKind === "licensed-material" && (
                  <FormField
                    label={t("dataMarket.elements")}
                    error={
                      invalidElements
                        ? t("dataMarket.invalidElements")
                        : privateElements && missingElements && t("dataMarket.elementsRequired")
                    }
                  >
                    {(field) => (
                      <Input
                        {...field}
                        required
                        value={privateElements}
                        onChange={(event) => setPrivateElements(event.target.value)}
                      />
                    )}
                  </FormField>
                )}
                <input
                  ref={fileInput}
                  hidden
                  type="file"
                  aria-label={t("dataMarket.privateFile")}
                  aria-invalid={privateFile?.size === 0}
                  onChange={(event) => {
                    setUploadError(null);
                    setPrivateFile(event.target.files?.[0] ?? null);
                  }}
                />
                <div className="flex min-w-0 items-center gap-3">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => fileInput.current?.click()}
                  >
                    {t("jobs.usecase.chooseFile")}
                  </Button>
                  <span
                    className="min-w-0 text-sm text-muted-foreground [overflow-wrap:anywhere]"
                    aria-live="polite"
                    title={privateFile?.name}
                  >
                    {privateFile?.name ?? t("jobs.usecase.noFile")}
                  </span>
                </div>
                {versionTarget && inspected && inspected.id !== versionTarget.id ? (
                  <div className="space-y-2 text-sm [overflow-wrap:anywhere]" role="status">
                    <p>
                      {t("dataMarket.differentTarget", {
                        viewed: `${inspected.name} · ${inspected.id.slice(-8)}`,
                        target: `${versionTarget.name} · ${versionTarget.id.slice(-8)}`,
                      })}
                    </p>
                    {scope === "private" &&
                      inspected.kind === "scientific-dataset" &&
                      inspected.visibility === "private" && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => changeTarget(inspected, true)}
                        >
                          {t("dataMarket.useViewedTarget", { id: inspected.id.slice(-8) })}
                        </Button>
                      )}
                  </div>
                ) : versionTarget && !inspected && (search || page > 0) ? (
                  <p role="status" className="text-sm [overflow-wrap:anywhere]">
                    {t("dataMarket.filteredTarget", {
                      target: `${versionTarget.name} · ${versionTarget.id.slice(-8)}`,
                    })}
                  </p>
                ) : null}
                {privateFile?.size === 0 && (
                  <p role="alert" className="text-sm text-status-failed">
                    {t("dataMarket.emptyUpload")}
                  </p>
                )}
                {sameName.length ? (
                  <div className="space-y-2 text-sm [overflow-wrap:anywhere]">
                    <p ref={conflictHeading} tabIndex={-1} role="alert">
                      {t("dataMarket.samePrivateName", { name: privateName.trim() })}
                    </p>
                    {sameName.map((asset) => (
                      <div key={asset.id} className="space-y-1 py-1">
                        <p>
                          {asset.name} · {asset.id.slice(-8)} ·{" "}
                          {asset.updatedAt &&
                            new Date(asset.updatedAt).toLocaleString(i18n?.language)}
                        </p>
                        <p>{asset.privateVersions?.join(" · ") || t("dataMarket.noVersion")}</p>
                        {asset.kind === "scientific-dataset" && (
                          <Button type="button" size="sm" onClick={() => changeTarget(asset, true)}>
                            {t("dataMarket.addVersion")}
                          </Button>
                        )}
                      </div>
                    ))}
                    <Button
                      variant="outline"
                      type="button"
                      disabled={!privateFile || privateFile.size === 0}
                      onClick={() => void createPrivate(true)}
                    >
                      {t("dataMarket.createSeparate")}
                    </Button>
                  </div>
                ) : (
                  <Button
                    disabled={
                      !privateVersion.trim() ||
                      !privateFile ||
                      privateFile.size === 0 ||
                      (!versionTarget && !privateName.trim()) ||
                      invalidElements ||
                      missingElements
                    }
                    onClick={() => void createPrivate()}
                  >
                    <Upload />
                    {t(
                      uploading
                        ? "dataMarket.uploading"
                        : versionTarget
                          ? "dataMarket.addVersion"
                          : "dataMarket.privateUpload",
                    )}
                    {versionTarget && !uploading ? ` · ${versionTarget.id.slice(-8)}` : ""}
                  </Button>
                )}
              </fieldset>
              {uploadError && (
                <p
                  role="alert"
                  ref={uploadFeedback}
                  tabIndex={-1}
                  className="text-sm text-status-failed [overflow-wrap:anywhere]"
                >
                  {uploadError}
                </p>
              )}
            </CardContent>
          </section>
          {!fluent && detail}
        </div>
      </div>
    </PageShell>
  );
}

function DataAssetDetail({
  asset,
  onOpenPrivate,
  onAddVersion,
  uploadedVersion,
  activeUse,
  readyVersions,
  directUse,
  activeUntil,
  accessStateReady,
  accessStateError,
  retryAccess,
  requesting,
  request,
  onRequest,
  onWithdraw,
}: {
  asset: DataCatalogAsset;
  onOpenPrivate?: () => void;
  onAddVersion?: () => void;
  uploadedVersion: DataAssetVersion | null;
  activeUse: boolean;
  readyVersions?: { total: number; latest: string[] };
  directUse: boolean;
  activeUntil?: string | null;
  accessStateReady: boolean;
  accessStateError: boolean;
  retryAccess: () => void;
  requesting: boolean;
  request: MyDataAccessRequest | null;
  onRequest: (reason: string) => Promise<void>;
  onWithdraw: (id: string) => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const fluent = useFluentAppearance();
  const [reason, setReason] = useState("");
  const requestFeedback = useRef<HTMLDivElement>(null);
  const submittedHere = useRef(false);

  const [requestError, setRequestError] = useState<string | null>(null);

  async function submitRequest() {
    submittedHere.current = true;
    setRequestError(null);
    try {
      await onRequest(reason.trim());
      setReason("");
    } catch (error) {
      setRequestError(toUserFacingError(error, t("dataMarket.requestFailed")));
    }
  }

  useEffect(() => {
    if (!submittedHere.current || requesting) return;
    submittedHere.current = false;
    // Do not steal focus if the applicant moved on while the request was in flight.
    if (document.activeElement === document.body) requestFeedback.current?.focus();
  }, [requesting]);

  const privateOwnerAccess = asset.visibility === "private" && asset.kind !== "licensed-material";
  const ownerEntitlement = asset.visibility === "private" && asset.kind === "licensed-material";
  const requestPending = request?.status === "pending";
  const rejected = request?.status === "rejected";
  const expiresAt =
    activeUntil === undefined && request?.status === "approved" ? request.expiresAt : activeUntil;
  const entitlementStatus = activeUse
    ? "active"
    : request?.status === "approved"
      ? "inactive"
      : request?.status;
  return (
    <Card
      data-testid="data-asset-detail"
      data-flow-target="g04.n2 g04.n3"
      tabIndex={-1}
      id="asset-details"
      className="fluent:px-3"
    >
      {!fluent && (
        <CardHeader>
          <CardTitle className="[overflow-wrap:anywhere]">{asset.name}</CardTitle>
        </CardHeader>
      )}
      <CardContent className="space-y-3 text-sm">
        {onOpenPrivate && (
          <Button size="sm" variant="outline" type="button" onClick={onOpenPrivate}>
            {t("dataMarket.openPrivateVersions")}
          </Button>
        )}
        {privateOwnerAccess && !!asset.privateVersions?.length && (
          <PrivateVersionFiles
            key={uploadedVersion?.id ?? asset.id}
            asset={asset}
            uploadedVersion={uploadedVersion}
          />
        )}
        {(!privateOwnerAccess || !asset.privateVersions?.length) &&
          uploadedVersion?.status === "ready" && (
            <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]" role="status">
              {t("dataMarket.versionReady", { version: uploadedVersion.version })}
            </p>
          )}
        {asset.description?.trim() && (
          <p className="kq-prose whitespace-pre-line [overflow-wrap:anywhere]">
            {asset.description}
          </p>
        )}
        <div className="flex flex-wrap gap-2 empty:hidden">
          {!(asset.visibility === "private" && asset.lifecycle === "draft") && (
            <Badge variant="outline">
              {t("dataMarket.lifecycle", {
                lifecycle: t(`dataMarket.lifecycleLabels.${asset.lifecycle}`, {
                  defaultValue: asset.lifecycle,
                }),
              })}
            </Badge>
          )}
          {asset.visibility === "public" && asset.sensitivity && (
            <Badge variant="outline">{t(`dataMarket.sensitivity.${asset.sensitivity}`)}</Badge>
          )}
          {!privateOwnerAccess && !activeUse && !requestPending && (
            <Badge variant="outline">
              {t("dataMarket.accessMode", {
                mode: t(`dataMarket.accessLabels.${asset.accessMode}`, {
                  defaultValue: asset.accessMode,
                }),
              })}
            </Badge>
          )}
        </div>
        {asset.lifecycle === "reviewing" && (
          <p className="text-sm text-muted-foreground">{t("dataMarket.reviewingRestriction")}</p>
        )}
        {requestError && !requesting && (
          <div role="alert" tabIndex={-1} ref={requestFeedback} className="text-status-failed">
            {requestError}
          </div>
        )}
        {accessStateReady && entitlementStatus && (
          <div
            ref={requestError ? undefined : requestFeedback}
            tabIndex={-1}
            role="status"
            className="space-y-1 border-l-2 border-brand py-1 pl-3 focus-visible:outline-ring"
          >
            <p className="font-semibold" data-testid="data-access-request-status">
              {t("dataMarket.requestStatus", {
                context: entitlementStatus,
                status: entitlementStatus,
              })}
            </p>
            {activeUse ? (
              <>
                <p>
                  {directUse
                    ? t("dataMarket.directUse")
                    : expiresAt && Number.isFinite(Date.parse(expiresAt))
                      ? t("dataMarket.expiresAt", {
                          time: new Date(expiresAt).toLocaleString(i18n?.language),
                        })
                      : expiresAt === null
                        ? t("dataMarket.noExpiry")
                        : t("dataMarket.unknownExpiry")}
                </p>
                {readyVersions?.total === 0 ? (
                  <p>{t("dataMarket.waitForVersion")}</p>
                ) : (
                  <>
                    {readyVersions && (
                      <div>
                        <p>
                          {t("dataMarket.readyVersions", {
                            total: readyVersions.total,
                            shown: readyVersions.latest.length,
                          })}
                        </p>
                        <ul className="flex list-disc flex-wrap gap-x-6 gap-y-1 pl-5">
                          {readyVersions.latest.map((version) => (
                            <li key={version} className="min-w-0 text-xs [overflow-wrap:anywhere]">
                              {version}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    <p>{t("dataMarket.useInJob")}</p>
                  </>
                )}
              </>
            ) : (
              rejected && (
                <p className="whitespace-pre-line [overflow-wrap:anywhere]">
                  {request.decisionReason?.trim()
                    ? t("dataMarket.returnReason", { reason: request.decisionReason.trim() })
                    : t("dataMarket.noReturnReason")}
                </p>
              )
            )}
          </div>
        )}
        {!accessStateReady ? (
          <div
            ref={requestFeedback}
            tabIndex={-1}
            role="status"
            className={
              accessStateError ? "text-sm text-status-failed" : "text-sm text-muted-foreground"
            }
            data-testid="data-access-state-unavailable"
          >
            {accessStateError
              ? t("dataMarket.accessStateUnavailable")
              : t("dataMarket.accessStateLoading")}
            {accessStateError && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="ml-2"
                onClick={retryAccess}
              >
                {t("common.retry")}
              </Button>
            )}
          </div>
        ) : activeUse ? null : requestPending ? (
          <div className="space-y-2">
            <p>
              {t(ownerEntitlement ? "dataMarket.pendingPlatform" : "dataMarket.pendingProvider")}
            </p>
            <Button
              size="sm"
              variant="outline"
              type="button"
              disabled={requesting}
              onClick={async () => {
                if (!window.confirm(t("dataMarket.confirmWithdraw", { name: asset.name }))) return;
                submittedHere.current = true;
                setRequestError(null);
                try {
                  await onWithdraw(request.id);
                } catch (error) {
                  setRequestError(toUserFacingError(error, t("dataMarket.requestFailed")));
                }
              }}
            >
              {t("dataMarket.withdraw")}
            </Button>
          </div>
        ) : privateOwnerAccess ? (
          <>
            <p data-testid="data-private-owner-access">{t("dataMarket.privateOwnerAccess")}</p>
            {onAddVersion && (
              <Button size="sm" type="button" variant="outline" onClick={onAddVersion}>
                {t("dataMarket.addVersion")}
              </Button>
            )}
          </>
        ) : ownerEntitlement ? (
          <div className="space-y-2">
            <FormField label={t("dataMarket.ownerEntitlementReason")}>
              {(field) => (
                <Textarea
                  {...field}
                  required
                  disabled={requesting}
                  value={reason}
                  maxLength={2000}
                  onChange={(event) => setReason(event.target.value)}
                />
              )}
            </FormField>
            <Button size="sm" disabled={!reason.trim() || requesting} onClick={submitRequest}>
              {requesting
                ? t("dataMarket.requestSubmitting")
                : t("dataMarket.requestOwnerEntitlement")}
            </Button>
          </div>
        ) : asset.lifecycle !== "published" || asset.accessMode === "open" ? null : (
          <div className="space-y-2">
            <FormField
              label={t(rejected ? "dataMarket.supplementReason" : "dataMarket.accessReason")}
              description={
                asset.visibility === "public" ? t("dataMarket.personalAccess") : undefined
              }
            >
              {(field) => (
                <Textarea
                  {...field}
                  required={rejected}
                  value={reason}
                  maxLength={2000}
                  disabled={requesting}
                  onChange={(event) => setReason(event.target.value)}
                  placeholder={t("dataMarket.reasonHint")}
                />
              )}
            </FormField>
            <Button
              size="sm"
              disabled={requesting || (rejected && !reason.trim())}
              onClick={submitRequest}
            >
              {requesting
                ? t("dataMarket.requestSubmitting")
                : t("dataMarket.requestAccess", { context: request ? "retry" : undefined })}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function PrivateVersionFiles({
  asset,
  uploadedVersion,
}: {
  asset: DataCatalogAsset;
  uploadedVersion: DataAssetVersion | null;
}) {
  const { t, i18n } = useTranslation();
  const matches = asset.matchingPrivateVersions ?? [];
  const [selectedVersion, setSelectedVersion] = useState(
    matches.length === 1 ? (matches[0] ?? "") : (uploadedVersion?.version ?? ""),
  );
  const version = asset.privateVersions?.includes(selectedVersion) ? selectedVersion : "";
  const versionReady =
    asset.privateReadyVersions?.includes(version) ??
    (uploadedVersion?.version === version ? uploadedVersion.status === "ready" : undefined);
  const organizationId = useActiveOrganizationId();
  const files = useQuery({
    queryKey: ["data-market", "files", getAuthState().revision, organizationId, asset.id, version],
    queryFn: () => dataMarketClient.files(asset.id, version),
    enabled: !!version,
    retry: false,
  });
  return (
    <div className="min-w-0 space-y-2 [overflow-wrap:anywhere]">
      <FormField label={t("dataMarket.inspectFiles")}>
        {(field) => (
          <ResourceSelectField
            wrapLabel
            searchable={false}
            {...field}
            value={version}
            onChange={(event) => setSelectedVersion(event.target.value)}
          >
            <option value="">{t("dataMarket.pickFileVersion")}</option>
            {asset.privateVersions?.map((label) => (
              <option key={label} value={label}>
                {label}
                {matches.length > 1 && matches.includes(label)
                  ? ` · ${t("dataMarket.versionMatch")}`
                  : ""}
              </option>
            ))}
          </ResourceSelectField>
        )}
      </FormField>
      {version && versionReady !== undefined && (
        <p className="text-xs text-muted-foreground" role="status">
          {t(versionReady ? "dataMarket.versionReady" : "dataMarket.versionNotReady", { version })}
        </p>
      )}
      {version &&
        (files.isError ? (
          <div role="alert">
            {t("dataMarket.filesFailed")}
            <Button type="button" variant="outline" size="sm" onClick={() => void files.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : files.isPending ? (
          <p role="status">{t("common.loading")}</p>
        ) : files.data.length ? (
          <ul className="divide-y">
            {files.data.map((file) => (
              <li key={file.id} className="py-1">
                <p>
                  {file.path} ·{" "}
                  {t("dataMarket.fileBytes", {
                    size: file.sizeBytes.toLocaleString(i18n?.language),
                  })}
                </p>
                <p className="font-mono text-xs text-muted-foreground">{file.checksum}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p>{t("dataMarket.filesEmpty")}</p>
        ))}
    </div>
  );
}
