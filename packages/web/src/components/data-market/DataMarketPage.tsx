import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, RefreshCw, Upload } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useActiveOrganizationId } from "../../lib/active-organization";
import { getAuthState } from "../../lib/auth";
import {
  type DataAssetSummary,
  type DataAssetVersion,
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
import { statusFilterClasses, ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";

const PAGE_SIZE = 25;

export function DataMarketPage() {
  const { t, i18n } = useTranslation();
  const cache = useQueryClient();
  const fluent = useFluentAppearance();
  const organizationId = useActiveOrganizationId();
  const revision = getAuthState().revision;
  const searchInput = useRef<HTMLInputElement>(null);
  const catalogStatus = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [scope, setScope] = useState<"catalog" | "private">("catalog");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const isCurrentView = useWorkspaceGuard();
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
  const missingElements = privateKind === "licensed-material" && elements.length === 0;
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
  const catalogAssetIds = useMemo(
    () => (catalog.data?.assets ?? []).map((asset) => asset.id),
    [catalog.data?.assets],
  );
  const myAccessRequests = useQuery({
    enabled: catalogAssetIds.length > 0,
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

  function searchCatalog(value: string) {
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

  async function createPrivate(): Promise<void> {
    if (uploadInFlight.current || !privateName.trim() || !privateFile || !privateVersion.trim())
      return;
    if (missingElements) return;
    const input = {
      name: privateName.trim(),
      kind: privateKind,
      ...(privateKind === "licensed-material"
        ? { accessMode: "entitlement" as const, sensitivity: "restricted" as const, elements }
        : {}),
    };
    // Metadata and file transfer are separate writes. Keep the original asset
    // when the upload needs another file, version or connection.
    const binding = JSON.stringify([revision, organizationId, input]);
    if (uploadAttempt.current?.binding !== binding) {
      uploadAttempt.current = { binding, key: crypto.randomUUID() };
    }
    const attempt = uploadAttempt.current;
    uploadInFlight.current = true;
    setUploading(true);
    setUploadError(null);
    try {
      if (!attempt.assetId) {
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
      setScope("private");
      searchCatalog("");
      setSelectedId(attempt.assetId);
      setLastUpload(uploaded);
      catalogStatus.current?.focus();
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
      setUploadError(
        attempt.assetId
          ? t("dataMarket.uploadRetry", { name: input.name })
          : toUserFacingError(error, t("dataMarket.createFailed")),
      );
    } finally {
      uploadInFlight.current = false;
      if (isCurrentView()) setUploading(false);
    }
  }

  async function requestAccess(asset: DataAssetSummary, reason: string): Promise<void> {
    if (
      requestingAssetId ||
      catalog.isError ||
      !myAccessRequests.isSuccess ||
      myAccessRequests.isFetching
    )
      return;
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

  const selected = assets.find((asset) => asset.id === selectedId);
  const detail = selected ? (
    <DataAssetDetail
      key={`${revision}:${organizationId}:${selected.id}`}
      asset={selected}
      uploadedVersion={lastUpload?.assetId === selected.id ? lastUpload : null}
      activeUse={myAccessRequests.data?.activeUseAssetIds.includes(selected.id) ?? false}
      activeUntil={myAccessRequests.data?.activeUseExpiresAt?.[selected.id]}
      accessStateReady={
        !catalog.isError && myAccessRequests.isSuccess && !myAccessRequests.isFetching
      }
      accessStateError={catalog.isError || myAccessRequests.isError}
      requesting={requestingAssetId !== null}
      request={
        myAccessRequests.data?.requests.find((candidate) => candidate.assetId === selected.id) ??
        null
      }
      onRequest={(reason) => requestAccess(selected, reason)}
    />
  ) : null;

  return (
    <PageShell className="kq-list-page" data-testid="data-market-page">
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
                  setScope(value);
                  resetPage();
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
              placeholder={t("dataMarket.search")}
              aria-label={t("dataMarket.search")}
            />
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
              <CardTitle className="kq-section-title">{t("dataMarket.createPrivate")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <fieldset
                className="kq-field-grid grid-cols-1"
                disabled={uploading}
                aria-busy={uploading}
                onChange={() => setUploadError(null)}
              >
                <p className="text-sm text-muted-foreground">
                  {t(
                    privateKind === "licensed-material"
                      ? "dataMarket.licensedRestriction"
                      : "dataMarket.privateRestriction",
                  )}
                </p>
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
                <FormField id="private-data-version" label={t("dataMarket.version")}>
                  {(field) => (
                    <Input
                      {...field}
                      required
                      maxLength={100}
                      value={privateVersion}
                      onChange={(event) => setPrivateVersion(event.target.value)}
                      placeholder="v1"
                    />
                  )}
                </FormField>
                <FormField label={t("dataMarket.privateKind")}>
                  {(field) => (
                    <NativeSelect
                      {...field}
                      value={privateKind}
                      onChange={(event) =>
                        setPrivateKind(
                          event.target.value as "scientific-dataset" | "licensed-material",
                        )
                      }
                    >
                      <option value="scientific-dataset">{t("dataMarket.kindScientific")}</option>
                      <option value="licensed-material">{t("dataMarket.kindLicensed")}</option>
                    </NativeSelect>
                  )}
                </FormField>
                {privateKind === "licensed-material" && (
                  <FormField
                    label={t("dataMarket.elements")}
                    error={privateElements && missingElements && t("dataMarket.elementsRequired")}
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
                  onChange={(event) => setPrivateFile(event.target.files?.[0] ?? null)}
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
                <Button
                  disabled={
                    !privateVersion.trim() || !privateFile || !privateName.trim() || missingElements
                  }
                  onClick={() => void createPrivate()}
                >
                  <Upload />
                  {t(uploading ? "dataMarket.uploading" : "dataMarket.privateUpload")}
                </Button>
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
  uploadedVersion,
  activeUse,
  activeUntil,
  accessStateReady,
  accessStateError,
  requesting,
  request,
  onRequest,
}: {
  asset: DataAssetSummary;
  uploadedVersion: DataAssetVersion | null;
  activeUse: boolean;
  activeUntil?: string | null;
  accessStateReady: boolean;
  accessStateError: boolean;
  requesting: boolean;
  request: MyDataAccessRequest | null;
  onRequest: (reason: string) => Promise<void>;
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
        {asset.description?.trim() && (
          <p className="kq-prose whitespace-pre-line [overflow-wrap:anywhere]">
            {asset.description}
          </p>
        )}
        <div className="flex flex-wrap gap-2 empty:hidden">
          {asset.visibility === "private" && asset.lifecycle === "draft" ? (
            uploadedVersion?.status === "ready" && (
              <Badge variant="outline">
                {t("dataMarket.versionReady", { version: uploadedVersion.version })}
              </Badge>
            )
          ) : (
            <Badge variant="outline">
              {t("dataMarket.lifecycle", {
                lifecycle: t(`dataMarket.lifecycleLabels.${asset.lifecycle}`, {
                  defaultValue: asset.lifecycle,
                }),
              })}
            </Badge>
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
                  {expiresAt && Number.isFinite(Date.parse(expiresAt))
                    ? t("dataMarket.expiresAt", {
                        time: new Date(expiresAt).toLocaleString(i18n?.language),
                      })
                    : expiresAt === null
                      ? t("dataMarket.noExpiry")
                      : t("dataMarket.unknownExpiry")}
                </p>
                <p>{t("dataMarket.useInJob")}</p>
              </>
            ) : (
              rejected && (
                <p className="whitespace-pre-line [overflow-wrap:anywhere]">
                  {!ownerEntitlement && request.decisionReason?.trim()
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
          </div>
        ) : activeUse || requestPending ? null : privateOwnerAccess ? (
          <p data-testid="data-private-owner-access">{t("dataMarket.privateOwnerAccess")}</p>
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
        ) : (
          <div className="space-y-2">
            <FormField
              label={t(rejected ? "dataMarket.supplementReason" : "dataMarket.accessReason")}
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
                : t("dataMarket.requestAccess", { context: rejected ? "retry" : undefined })}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
