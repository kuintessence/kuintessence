import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Database, LockKeyhole, RefreshCw, Upload } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  type DataAccessRequest,
  type DataAssetSummary,
  dataMarketClient,
} from "../../lib/data-market-client";
import { toUserFacingError } from "../../lib/user-facing-error";
import { ListPageHeader } from "../ListPageHeader";
import { useFluentAppearance } from "../ThemeProvider";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { Input } from "../ui/input";
import { NativeSelect } from "../ui/native-select";
import { PageShell } from "../ui/page";
import { RefreshButton } from "../ui/refresh-button";
import { statusFilterClasses, ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";

export function DataMarketPage() {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const fluent = useFluentAppearance();
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<"catalog" | "private">("catalog");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [privateName, setPrivateName] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const [privateFile, setPrivateFile] = useState<File | null>(null);
  const [privateVersion, setPrivateVersion] = useState("v1");
  const [privateKind, setPrivateKind] = useState<"scientific-dataset" | "licensed-material">(
    "scientific-dataset",
  );
  const [privateElements, setPrivateElements] = useState("");
  const [requestingAssetId, setRequestingAssetId] = useState<string | null>(null);
  const catalog = useQuery({
    queryKey: ["data-market", "catalog", query],
    queryFn: () => dataMarketClient.catalog({ query: query || undefined }),
  });
  const assets = useMemo(
    () =>
      (catalog.data?.assets ?? []).filter(
        (asset) => scope === "catalog" || asset.visibility === "private",
      ),
    [catalog.data?.assets, scope],
  );
  const catalogAssetIds = useMemo(
    () => (catalog.data?.assets ?? []).map((asset) => asset.id),
    [catalog.data?.assets],
  );
  const myAccessRequests = useQuery({
    enabled: catalogAssetIds.length > 0,
    queryKey: ["data-market", "access-requests", "mine", catalogAssetIds],
    queryFn: () => dataMarketClient.myAccessRequests(catalogAssetIds),
  });

  async function createPrivate(): Promise<void> {
    if (!privateName.trim() || !privateFile || !privateVersion.trim()) return;
    const elements = privateElements
      .split(/[，,\s]+/)
      .map((element) => element.trim())
      .filter(Boolean);
    if (privateKind === "licensed-material" && elements.length === 0) {
      toast.error(t("dataMarket.elementsRequired"));
      return;
    }
    try {
      const asset = await dataMarketClient.createPrivateAsset({
        name: privateName.trim(),
        kind: privateKind,
        ...(privateKind === "licensed-material"
          ? { accessMode: "entitlement", sensitivity: "restricted", elements }
          : {}),
      });
      await dataMarketClient.uploadAssetFile(asset.id, privateVersion.trim(), privateFile);
      setPrivateName("");
      setPrivateFile(null);
      if (fileInput.current) fileInput.current.value = "";
      setPrivateElements("");
      await cache.invalidateQueries({ queryKey: ["data-market", "catalog"] });
      toast.success(t("dataMarket.privateUploaded"));
    } catch (error) {
      toast.error(toUserFacingError(error, t("dataMarket.failed")));
    }
  }

  async function requestAccess(asset: DataAssetSummary, reason?: string): Promise<void> {
    setRequestingAssetId(asset.id);
    try {
      if (asset.visibility === "private" && asset.kind === "licensed-material") {
        await dataMarketClient.requestOwnerEntitlement(asset.id, reason ?? "");
      } else {
        await dataMarketClient.requestAccess(asset.id, null);
      }
      const refreshed = await myAccessRequests.refetch();
      if (refreshed.error) throw refreshed.error;
      toast.success(t("dataMarket.requestCreated"));
    } catch (error) {
      toast.error(toUserFacingError(error, t("dataMarket.failed")));
    } finally {
      setRequestingAssetId(null);
    }
  }

  const selected = assets.find((asset) => asset.id === selectedId);
  const detail = selected ? (
    <DataAssetDetail
      key={selected.id}
      asset={selected}
      activeUse={myAccessRequests.data?.activeUseAssetIds.includes(selected.id) ?? false}
      accessStateReady={myAccessRequests.isSuccess && !myAccessRequests.isFetching}
      accessStateError={myAccessRequests.isError}
      requesting={requestingAssetId === selected.id}
      request={
        myAccessRequests.data?.requests.find((candidate) => candidate.assetId === selected.id) ??
        null
      }
      onRequest={(reason) => void requestAccess(selected, reason)}
    />
  ) : null;

  return (
    <PageShell className="kq-list-page" data-testid="data-market-page">
      <ListPageHeader
        className="fluent:[&>div]:flex-nowrap fluent:[&>div]:items-start fluent:[&_.kq-fill-row]:flex-none"
        mapId="G04"
        title={t("dataMarket.title")}
        subtitle={t("dataMarket.subtitle")}
        actions={
          <RefreshButton
            variant="outline"
            onClick={() => void Promise.all([catalog.refetch(), myAccessRequests.refetch()])}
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
                if (value === "catalog" || value === "private") setScope(value);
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
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("dataMarket.search")}
              aria-label={t("dataMarket.search")}
            />
          </CardHeader>
          <CardContent className="space-y-2">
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
                    {!expanded && (
                      <span className="kq-prose mt-1 line-clamp-2 text-sm text-muted-foreground">
                        {asset.description ?? t("dataMarket.noDescription")}
                      </span>
                    )}
                  </button>
                  {expanded && detail}
                </div>
              );
            })}
            {!catalog.isLoading && assets.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                {t("dataMarket.empty")}
              </p>
            ) : null}
          </CardContent>
        </section>
        <div className="kq-list-surface min-w-0 space-y-5">
          <section>
            <CardHeader>
              <CardTitle className="kq-section-title">{t("dataMarket.createPrivate")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <p className="kq-prose text-xs text-muted-foreground">
                {t("dataMarket.privateRestriction")}
              </p>
              <label htmlFor="private-data-name" className="grid gap-1 text-sm font-medium">
                {t("dataMarket.name")}
                <Input
                  id="private-data-name"
                  value={privateName}
                  onChange={(event) => setPrivateName(event.target.value)}
                  placeholder={t("dataMarket.name")}
                />
              </label>
              <label htmlFor="private-data-version" className="grid gap-1 text-sm font-medium">
                {t("dataMarket.version")}
                <Input
                  id="private-data-version"
                  value={privateVersion}
                  onChange={(event) => setPrivateVersion(event.target.value)}
                  placeholder={t("dataMarket.version")}
                />
              </label>
              <label className="grid gap-1 text-sm font-medium">
                {t("dataMarket.privateKind")}
                <NativeSelect
                  value={privateKind}
                  onChange={(event) =>
                    setPrivateKind(event.target.value as "scientific-dataset" | "licensed-material")
                  }
                >
                  <option value="scientific-dataset">{t("dataMarket.kindScientific")}</option>
                  <option value="licensed-material">{t("dataMarket.kindLicensed")}</option>
                </NativeSelect>
              </label>
              {privateKind === "licensed-material" ? (
                <div className="space-y-2 p-3 text-sm text-amber-950 dark:text-amber-100">
                  <p>{t("dataMarket.licensedRestriction")}</p>
                  <Input
                    value={privateElements}
                    onChange={(event) => setPrivateElements(event.target.value)}
                    placeholder={t("dataMarket.elements")}
                    aria-label={t("dataMarket.elements")}
                  />
                </div>
              ) : null}
              <input
                ref={fileInput}
                hidden
                type="file"
                aria-label={t("dataMarket.privateFile")}
                onChange={(event) => setPrivateFile(event.target.files?.[0] ?? null)}
              />
              <div className="flex min-w-0 items-center gap-3">
                <Button type="button" variant="outline" onClick={() => fileInput.current?.click()}>
                  {t("jobs.usecase.chooseFile")}
                </Button>
                <span
                  className="truncate text-sm text-muted-foreground"
                  aria-live="polite"
                  title={privateFile?.name}
                >
                  {privateFile?.name ?? t("jobs.usecase.noFile")}
                </span>
              </div>
              <Button
                disabled={
                  !privateVersion.trim() ||
                  !privateFile ||
                  !privateName.trim() ||
                  (privateKind === "licensed-material" && !privateElements.trim())
                }
                onClick={() => void createPrivate()}
              >
                <Upload />
                {t("dataMarket.privateUpload")}
              </Button>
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
  activeUse,
  accessStateReady,
  accessStateError,
  requesting,
  request,
  onRequest,
}: {
  asset: DataAssetSummary;
  activeUse: boolean;
  accessStateReady: boolean;
  accessStateError: boolean;
  requesting: boolean;
  request: DataAccessRequest | null;
  onRequest: (reason?: string) => void;
}) {
  const { t } = useTranslation();
  const fluent = useFluentAppearance();
  const [entitlementReason, setEntitlementReason] = useState("");
  const privateOwnerAccess = asset.visibility === "private" && asset.kind !== "licensed-material";
  const ownerEntitlement = asset.visibility === "private" && asset.kind === "licensed-material";
  const requestPending = request?.status === "pending";
  const entitlementStatus = activeUse
    ? "active"
    : request?.status === "approved"
      ? "inactive"
      : request?.status;
  return (
    <Card data-testid="data-asset-detail" id="asset-details" className="fluent:px-3">
      {!fluent && (
        <CardHeader>
          <CardTitle>{asset.name}</CardTitle>
        </CardHeader>
      )}
      <CardContent className="space-y-3 text-sm">
        <p className="kq-prose fluent:whitespace-pre-line">
          {asset.description ?? t("dataMarket.noDescription")}
        </p>
        <div className="flex flex-wrap gap-2">
          <Badge variant="outline">
            {t("dataMarket.lifecycle", {
              lifecycle: t(`dataMarket.lifecycleLabels.${asset.lifecycle}`, {
                defaultValue: asset.lifecycle,
              }),
            })}
          </Badge>
          <Badge variant="outline">
            {t("dataMarket.accessMode", {
              mode: t(`dataMarket.accessLabels.${asset.accessMode}`, {
                defaultValue: asset.accessMode,
              }),
            })}
          </Badge>
        </div>
        <div className="flex flex-wrap gap-2">
          <Badge>
            <Database className="fluent:size-4" />
            {t("dataMarket.permission.view")}
          </Badge>
          <Badge variant="outline">
            <LockKeyhole className="fluent:size-4" />
            {t("dataMarket.permission.useDownloadRequest")}
          </Badge>
        </div>
        <p className="text-xs text-muted-foreground">
          {asset.lifecycle === "reviewing"
            ? t("dataMarket.reviewingRestriction")
            : t("dataMarket.centerRestriction")}
        </p>
        {entitlementStatus ? (
          <p data-testid="data-access-request-status">
            {t("dataMarket.requestStatus", { status: entitlementStatus })}
          </p>
        ) : null}
        {!accessStateReady ? (
          <p className="text-xs text-status-failed" data-testid="data-access-state-unavailable">
            {accessStateError
              ? t("dataMarket.accessStateUnavailable")
              : t("dataMarket.accessStateLoading")}
          </p>
        ) : activeUse || requestPending ? null : privateOwnerAccess ? (
          <p data-testid="data-private-owner-access">{t("dataMarket.privateOwnerAccess")}</p>
        ) : ownerEntitlement ? (
          <div className="space-y-2">
            <Input
              value={entitlementReason}
              onChange={(event) => setEntitlementReason(event.target.value)}
              placeholder={t("dataMarket.ownerEntitlementReason")}
              aria-label={t("dataMarket.ownerEntitlementReason")}
            />
            <Button
              size="sm"
              disabled={!entitlementReason.trim() || requesting}
              onClick={() => onRequest(entitlementReason.trim())}
            >
              {requesting
                ? t("dataMarket.requestSubmitting")
                : t("dataMarket.requestOwnerEntitlement")}
            </Button>
          </div>
        ) : (
          <Button size="sm" disabled={requesting} onClick={() => onRequest()}>
            {requesting ? t("dataMarket.requestSubmitting") : t("dataMarket.requestAccess")}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
