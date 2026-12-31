import {
  ApiError,
  type MirrorCacheRecord,
  type SoftwareAccessRequest,
  type SoftwareAssetSummary,
} from "@kuintessence/shared/browser";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  Boxes,
  Check,
  CircleAlert,
  Code2,
  FlaskConical,
  GitBranch,
  PackagePlus,
  RefreshCw,
  ShieldAlert,
  Star,
  Trash2,
  Undo2,
  Workflow,
  X,
} from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useActiveOrganizationId } from "../../lib/active-organization";
import {
  completeDownstreamSoftwareGrants,
  createSoftwareAccessRequest,
  forkOfficialSoftwareAsset,
  getSoftwareReviewDetail,
  listSoftwareAccessRequests,
  listSoftwareMirrorCacheStatus,
  listSoftwareReviewQueue,
  reviewSoftwareAccessRequest,
  reviewSoftwareAsset,
  submitSoftwareAsset,
  updateSoftwareAssetLifecycle,
} from "../../lib/api-client";
import { getAuthState } from "../../lib/auth";
import { formatVersion, statusLabel } from "../../lib/format";
import {
  deleteSpackCatalogPackage,
  listSpackCatalog,
  listUsecasePackagePage,
  listWorkflowTemplatePage,
  SoftwareError,
  type SpackCatalogPackageUpdate,
  type SpackCatalogSourceFilter,
  type UsecasePackage,
  type UsecasePackageUpdate,
  updateSpackCatalogPackage,
  updateUsecasePackage,
  updateWorkflowTemplate,
  type WorkflowTemplate,
  type WorkflowTemplateUpdate,
} from "../../lib/software-client";
import { useSoftwareFavorites } from "../../lib/software-favorites";
import {
  resolveSoftwareSection,
  SOFTWARE_SECTION_HASH,
  type SoftwareSection,
} from "../../lib/software-navigation";
import { useSoftwarePublishingAccess } from "../../lib/software-publishing-access";
import {
  carryListReturn,
  useListHistory,
  useRestoreListPosition,
} from "../../lib/use-list-history";
import { useWorkspaceGuard } from "../../lib/use-workspace-guard";
import { toUserFacingError } from "../../lib/user-facing-error";
import { cn } from "../../lib/utils";
import { FunctionMaps } from "../function-maps/FunctionMaps";
import { RequestReviewQueue } from "../settings/RequestReviewQueue";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ErrorState, LoadingState } from "../ui/content-state";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { Textarea } from "../ui/input";
import { ListToolbar } from "../ui/list-toolbar";
import { PageHeader, PageShell } from "../ui/page";
import { PaginationControls } from "../ui/pagination-controls";
import { RefreshButton } from "../ui/refresh-button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs";
import { UnsavedChangesDialog } from "../ui/unsaved-changes-dialog";
import { LicenseEntitlementPanel } from "./EcosystemGovernancePanels";
import { RecipeRepositoriesPanel } from "./RecipeRepositoriesPanel";
import { SandboxScriptCatalog } from "./SandboxScriptCatalog";
import {
  AssetStatusBadges,
  favoriteKey,
  WORKFLOW_TEMPLATE_PAGE_SIZE,
} from "./SoftwareCatalogControls";
import { SpackMaterialsPanel } from "./SpackMaterialsPanel";
import { SpackSoftwarePanel } from "./SpackSoftwarePanel";
import { sourceLabel } from "./software-fields";
import { SPACK_CATALOG_PAGE_SIZE } from "./spack-catalog";
import { UsecasePackagesPanel } from "./UsecasePackagesPanel";
import { useSoftwareMutation } from "./use-software-mutation";
import { describeTemplate, WorkflowTemplatesPanel } from "./WorkflowTemplatesPanel";

export { WORKFLOW_TEMPLATE_PAGE_SIZE } from "./SoftwareCatalogControls";
export { suggestNextTemplateVersion } from "./software-fields";
export { describeTemplate, type TemplateView } from "./WorkflowTemplatesPanel";

const REVIEW_PAGE_SIZE = 6;

type SoftwareTab = SoftwareSection;

const favoritePrefixes = {
  templates: favoriteKey("template", ""),
  usecases: favoriteKey("usecase", ""),
  spack: favoriteKey("spack", ""),
  scripts: null,
};

function getActiveCreateLink(tab: SoftwareTab): {
  labelKey: string;
  testId: string;
  to:
    | "/software/workflow-templates/new"
    | "/software/usecases/new"
    | "/software/spack/new"
    | "/software/scripts/new";
} {
  if (tab === "scripts") {
    return {
      labelKey: "sandbox.catalog.create",
      testId: "software-create-script-link",
      to: "/software/scripts/new",
    };
  }
  if (tab === "usecases") {
    return {
      labelKey: "software.manage.createUsecasePage",
      testId: "software-create-usecase-link",
      to: "/software/usecases/new",
    };
  }
  if (tab === "spack") {
    return {
      labelKey: "software.manage.createCatalogPackagePage",
      testId: "software-create-spack-package-link",
      to: "/software/spack/new",
    };
  }
  return {
    labelKey: "software.manage.createTemplatePage",
    testId: "software-create-template-link",
    to: "/software/workflow-templates/new",
  };
}

function isSoftwareTab(value: string): value is SoftwareTab {
  return value === "templates" || value === "usecases" || value === "spack" || value === "scripts";
}

export function SoftwarePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const softwarePathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const softwareHash = useRouterState({
    select: (state) => state.location.hash ?? "",
  });
  const queryClient = useQueryClient();
  const isCurrentView = useWorkspaceGuard();
  function reportSuccess(message: string) {
    if (isCurrentView()) toast.success(message);
  }
  function reportFailure(error: unknown, fallback: string) {
    if (isCurrentView()) toast.error(toUserFacingError(error, fallback));
  }
  const role = getAuthState().role;
  const { canPublish, authorized, desktopRequired } = useSoftwarePublishingAccess();
  const canManagePlatform = role === "platform_admin" || role === "super_admin";
  const canManageOrganization = canPublish;
  const [managementOpen, setManagementOpen] = useState(false);
  const management = useRef<HTMLDetailsElement>(null);
  const reviewRequested = softwareHash.replace(/^#/, "") === "access-requests";
  useEffect(() => {
    if (!canManagePlatform || !reviewRequested || !management.current) return;
    management.current.open = true;
    management.current.querySelector("h2")?.focus();
  }, [canManagePlatform, reviewRequested]);
  const [requestedAsset, setRequestedAsset] = useState<SoftwareAssetSummary | null>(null);
  const [requestReason, setRequestReason] = useState("");
  function closeRequest() {
    if (!requestReason.trim() || window.confirm(t("common.discardConfirm")))
      setRequestedAsset(null);
  }
  const activeTab = resolveSoftwareSection(softwarePathname, softwareHash) ?? "templates";
  useEffect(() => {
    if (activeTab === "spack") return;
    setRequestedAsset(null);
    setRequestReason("");
  }, [activeTab]);
  const { filters, setFilters, position } = useListHistory(
    "/software",
    {
      search: "",
      favoritesFor: null as SoftwareTab | null,
      activeTag: null as string | null,
      templatePage: 1,
      usecaseSearch: "",
      usecasePage: 1,
      spackCatalogSearch: "",
      spackCatalogSource: "all" as SpackCatalogSourceFilter,
      spackCatalogPage: 1,
    },
    activeTab !== "scripts",
  );
  const {
    search,
    activeTag,
    templatePage,
    usecaseSearch,
    usecasePage,
    spackCatalogSearch,
    spackCatalogSource,
    spackCatalogPage,
  } = filters;
  const setTemplatePage = (page: number) =>
    setFilters((current) => ({ ...current, templatePage: page }));
  const setUsecasePage = (page: number) =>
    setFilters((current) => ({ ...current, usecasePage: page }));
  const setSpackCatalogPage = (page: number) =>
    setFilters((current) => ({ ...current, spackCatalogPage: page }));
  const activeOrganizationId = useActiveOrganizationId();
  const { favorites, toggleFavorite: toggleSavedKey } = useSoftwareFavorites(activeOrganizationId);
  const prefix = favoritePrefixes[activeTab];
  const favoriteIds = prefix
    ? [...favorites].filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length))
    : [];
  const onlyFavorites = filters.favoritesFor === activeTab && favoriteIds.length > 0;
  const templateIds = onlyFavorites && activeTab === "templates" ? favoriteIds : undefined;
  const usecaseIds = onlyFavorites && activeTab === "usecases" ? favoriteIds : undefined;
  const spackIds = onlyFavorites && activeTab === "spack" ? favoriteIds : undefined;
  function setFavoritesOnly(enabled: boolean) {
    setFilters((current) => ({
      ...current,
      favoritesFor: enabled ? activeTab : null,
      templatePage: activeTab === "templates" ? 1 : current.templatePage,
      usecasePage: activeTab === "usecases" ? 1 : current.usecasePage,
      spackCatalogPage: activeTab === "spack" ? 1 : current.spackCatalogPage,
    }));
  }
  function toggleFavorite(key: string) {
    if (onlyFavorites && favoriteIds.length === 1 && favorites.has(key)) setFavoritesOnly(false);
    toggleSavedKey(key);
  }
  const templatesQ = useQuery({
    queryKey: [
      "software-templates",
      templatePage,
      search,
      activeTag,
      ...(templateIds ? [templateIds] : []),
    ],
    queryFn: () =>
      listWorkflowTemplatePage({
        ids: templateIds,
        page: templatePage,
        pageSize: WORKFLOW_TEMPLATE_PAGE_SIZE,
        q: search,
        tag: activeTag ?? undefined,
      }),
    refetchInterval: 30_000,
    retry: false,
  });
  const usecasesQ = useQuery({
    queryKey: [
      "software-usecases",
      activeOrganizationId,
      usecasePage,
      usecaseSearch,
      ...(usecaseIds ? [usecaseIds] : []),
    ],
    queryFn: () =>
      listUsecasePackagePage({
        ids: usecaseIds,
        orgId: activeOrganizationId ?? undefined,
        page: usecasePage,
        pageSize: WORKFLOW_TEMPLATE_PAGE_SIZE,
        q: usecaseSearch,
      }),
    refetchInterval: 30_000,
    retry: false,
  });
  const spackCatalogQ = useQuery({
    queryKey: [
      "software-spack-catalog",
      spackCatalogSearch,
      spackCatalogSource,
      spackCatalogPage,
      ...(spackIds ? [spackIds] : []),
    ],
    queryFn: () =>
      listSpackCatalog(
        spackCatalogSearch,
        SPACK_CATALOG_PAGE_SIZE,
        spackCatalogSource,
        spackCatalogPage,
        ...(spackIds ? [spackIds] : []),
      ),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const [reviewPage, setReviewPage] = useState(1);
  const reviewQueueQ = useQuery({
    queryKey: ["software-review-queue", reviewPage],
    queryFn: () => listSoftwareReviewQueue(REVIEW_PAGE_SIZE, (reviewPage - 1) * REVIEW_PAGE_SIZE),
    refetchInterval: 30_000,
    retry: false,
    enabled: canManagePlatform,
  });
  const myAccessRequestsQ = useQuery({
    queryKey: ["software-access-requests", "mine"],
    queryFn: () => listSoftwareAccessRequests({ mine: true }),
    refetchInterval: 30_000,
    retry: false,
  });
  const pendingAccessRequestsQ = useQuery({
    queryKey: ["software-access-requests", "pending"],
    queryFn: () => listSoftwareAccessRequests({ status: "pending" }),
    refetchInterval: 30_000,
    retry: false,
    enabled: canManagePlatform,
  });
  const mirrorCacheQ = useQuery({
    queryKey: ["software-mirror-cache-status"],
    queryFn: () => listSoftwareMirrorCacheStatus(),
    refetchInterval: 60_000,
    retry: false,
    enabled: canManagePlatform,
  });

  const templateLoadError = templatesQ.error instanceof Error ? templatesQ.error : null;
  const usecaseLoadError = usecasesQ.error instanceof Error ? usecasesQ.error : null;
  const spackCatalogLoadError = spackCatalogQ.error instanceof Error ? spackCatalogQ.error : null;
  const reviewQueueLoadError = reviewQueueQ.error instanceof Error ? reviewQueueQ.error : null;
  const accessRequestsLoadError =
    myAccessRequestsQ.error instanceof Error ? myAccessRequestsQ.error : null;
  const pendingAccessRequestsLoadError =
    pendingAccessRequestsQ.error instanceof Error ? pendingAccessRequestsQ.error : null;
  const mirrorCacheLoadError = mirrorCacheQ.error instanceof Error ? mirrorCacheQ.error : null;
  const templatePageResult = templateLoadError ? null : (templatesQ.data ?? null);
  const items: WorkflowTemplate[] = templatePageResult?.templates ?? [];
  const usecasePageResult = usecaseLoadError ? null : (usecasesQ.data ?? null);
  const usecases: UsecasePackage[] = usecasePageResult?.usecasePackages ?? [];
  const spackCatalog = spackCatalogLoadError ? null : (spackCatalogQ.data ?? null);
  useRestoreListPosition(
    position,
    activeTab === "templates"
      ? templatesQ.isSuccess
      : activeTab === "usecases"
        ? usecasesQ.isSuccess
        : activeTab === "spack" && spackCatalogQ.isSuccess,
  );
  const templatePages = templatePageResult?.totalPages;
  const usecasePages = usecasePageResult?.totalPages;
  const spackPages = spackCatalog?.totalPages;
  useEffect(() => {
    const nextTemplate = Math.min(templatePage, Math.max(1, templatePages ?? templatePage));
    const nextUsecase = Math.min(usecasePage, Math.max(1, usecasePages ?? usecasePage));
    const nextSpack = Math.min(spackCatalogPage, Math.max(1, spackPages ?? spackCatalogPage));
    if (
      nextTemplate !== templatePage ||
      nextUsecase !== usecasePage ||
      nextSpack !== spackCatalogPage
    ) {
      setFilters((current) => ({
        ...current,
        templatePage: nextTemplate,
        usecasePage: nextUsecase,
        spackCatalogPage: nextSpack,
      }));
    }
  }, [
    templatePages,
    usecasePages,
    spackPages,
    templatePage,
    usecasePage,
    spackCatalogPage,
    setFilters,
  ]);
  const reviewQueue = reviewQueueLoadError ? null : reviewQueueQ.data;
  const reviewPageCount = Math.max(1, Math.ceil((reviewQueue?.total ?? 0) / REVIEW_PAGE_SIZE));
  useEffect(() => {
    if (reviewQueue && reviewPage > reviewPageCount) setReviewPage(reviewPageCount);
  }, [reviewPage, reviewPageCount, reviewQueue]);
  const accessRequests = accessRequestsLoadError ? [] : (myAccessRequestsQ.data ?? []);
  const pendingAccessRequests = pendingAccessRequestsLoadError
    ? []
    : (pendingAccessRequestsQ.data ?? []);
  const mirrorCache = mirrorCacheLoadError ? [] : (mirrorCacheQ.data ?? []);
  const spackCatalogPackages = spackCatalog?.packages ?? [];
  const templateViews = useMemo(() => items.map(describeTemplate), [items]);
  const tags = templatePageResult?.tags ?? [];
  const visibleTemplates = templateViews;
  const visibleUsecases = usecases;
  const visibleSpackPackages = spackCatalogPackages;
  const updateSpackCatalogSearch = (value: string) => {
    setFilters((current) => ({ ...current, spackCatalogSearch: value, spackCatalogPage: 1 }));
  };
  const updateSpackCatalogSource = (value: SpackCatalogSourceFilter) => {
    setFilters((current) => ({ ...current, spackCatalogSource: value, spackCatalogPage: 1 }));
  };
  const activeDirectoryError =
    activeTab === "templates"
      ? templateLoadError
      : activeTab === "usecases"
        ? usecaseLoadError
        : activeTab === "spack"
          ? spackCatalogLoadError
          : null;
  const isUnreachable =
    activeDirectoryError instanceof SoftwareError && activeDirectoryError.status >= 500;
  const isMissing =
    activeDirectoryError instanceof SoftwareError &&
    (activeDirectoryError.status === 404 || activeDirectoryError.status === 503);
  const canRequestAccess =
    !desktopRequired && !accessRequestsLoadError && !myAccessRequestsQ.isPending;
  const alreadyRequested = accessRequests.some(
    (request) =>
      request.asset.id === requestedAsset?.id &&
      request.requesterOrgId === activeOrganizationId &&
      request.status === "pending" &&
      request.capability === "install" &&
      request.subject.kind === "user" &&
      request.subject.userId === request.requesterUserId,
  );
  const canSubmitAssets = canManageOrganization && !reviewQueueLoadError;
  const hasTemplateFilter = search.trim() !== "" || activeTag !== null || !!templateIds;
  const hasUsecaseFilter = usecaseSearch.trim() !== "" || !!usecaseIds;
  const isFetching = templatesQ.isFetching || usecasesQ.isFetching || spackCatalogQ.isFetching;
  const directoryLoading = <LoadingState>{t("common.loading")}</LoadingState>;
  const activeCreateLink = getActiveCreateLink(activeTab);
  const canCreateActiveArtifact =
    canManageOrganization && (activeTab !== "templates" || canManagePlatform);
  const pendingTab = useRef<SoftwareTab | null>(null);
  const updateActiveTab = (tab: SoftwareTab) => {
    if (tab === activeTab || pendingTab.current === tab) return;
    // A pointer activation can also focus the Radix trigger before navigation completes.
    pendingTab.current = tab;
    void Promise.resolve(navigate({ to: "/software", hash: SOFTWARE_SECTION_HASH[tab] })).finally(
      () => {
        if (pendingTab.current === tab) pendingTab.current = null;
      },
    );
  };
  const updateTemplateSearch = (value: string) => {
    setFilters((current) => ({ ...current, search: value, templatePage: 1 }));
  };
  const updateTemplateTag = (value: string | null) => {
    setFilters((current) => ({ ...current, activeTag: value, templatePage: 1 }));
  };
  const updateUsecaseSearch = (value: string) => {
    setFilters((current) => ({ ...current, usecaseSearch: value, usecasePage: 1 }));
  };
  const refreshAll = () => {
    void queryClient.invalidateQueries({ queryKey: ["software-templates"] });
    void queryClient.invalidateQueries({ queryKey: ["software-usecases"] });
    void queryClient.invalidateQueries({ queryKey: ["software-spack-catalog"] });
    void queryClient.invalidateQueries({ queryKey: ["software-review-queue"] });
    void queryClient.invalidateQueries({ queryKey: ["software-access-requests"] });
    void queryClient.invalidateQueries({ queryKey: ["software-mirror-cache-status"] });
    void queryClient.invalidateQueries({ queryKey: ["sandbox-scripts"] });
  };
  const updateTemplate = useSoftwareMutation({
    mutationFn: ({ id, payload }: { id: string; payload: WorkflowTemplateUpdate }) =>
      updateWorkflowTemplate(id, payload),
    onSuccess: (template, variables) => {
      reportSuccess(
        template.id === variables.id
          ? t("software.manage.templateUnchanged")
          : t("software.manage.templateVersionCreated"),
      );
      void queryClient.invalidateQueries({ queryKey: ["software-templates"] });
    },
    onError: (err) => reportFailure(err, t("software.manage.updateFailed")),
  });
  const updateCatalogPackage = useSoftwareMutation({
    mutationFn: ({ id, payload }: { id: string; payload: SpackCatalogPackageUpdate }) =>
      updateSpackCatalogPackage(
        id,
        payload,
        payload.source === "vendor"
          ? (spackCatalogPackages.find((pkg) => pkg.id === id)?.ownerOrgId ?? undefined)
          : undefined,
      ),
    onSuccess: () => {
      reportSuccess(t("software.manage.catalogPackageUpdated"));
      void queryClient.invalidateQueries({ queryKey: ["software-spack-catalog"] });
    },
    onError: (err) => reportFailure(err, t("software.manage.updateFailed")),
  });
  const removeCatalogPackage = useSoftwareMutation({
    mutationFn: deleteSpackCatalogPackage,
    onSuccess: () => {
      reportSuccess(t("software.manage.catalogPackageDeleted"));
      void queryClient.invalidateQueries({ queryKey: ["software-spack-catalog"] });
    },
    onError: (err) => reportFailure(err, t("software.manage.deleteFailed")),
  });
  const updateUsecase = useSoftwareMutation({
    mutationFn: ({ id, payload }: { id: string; payload: UsecasePackageUpdate }) =>
      updateUsecasePackage(id, payload),
    onSuccess: (pkg, variables) => {
      reportSuccess(
        pkg.id === variables.id
          ? t("software.manage.usecaseUnchanged")
          : t("software.manage.usecaseVersionCreated", { version: formatVersion(pkg.version) }),
      );
      void queryClient.invalidateQueries({ queryKey: ["software-usecases"] });
    },
    onError: (err) => reportFailure(err, t("software.manage.updateFailed")),
  });
  const submitAsset = useSoftwareMutation({
    mutationFn: (assetId: string) => submitSoftwareAsset(assetId),
    onSuccess: () => {
      reportSuccess(t("software.governance.submitted"));
      void queryClient.invalidateQueries({ queryKey: ["software-review-queue"] });
      void queryClient.invalidateQueries({ queryKey: ["software-spack-catalog"] });
    },
    onError: (err) => reportFailure(err, t("software.governance.actionFailed")),
  });
  function reportReviewError(error: unknown) {
    if (error instanceof ApiError && error.status === 409) {
      if (isCurrentView()) toast.error(t("software.governance.changed"));
      return;
    }
    reportFailure(error, t("software.governance.actionFailed"));
  }
  const forkAsset = useSoftwareMutation({
    mutationFn: forkOfficialSoftwareAsset,
    onSuccess: () => {
      reportSuccess(t("software.governance.forked"));
      refreshAll();
      void queryClient.invalidateQueries({ queryKey: ["sandbox-script"] });
    },
    onError: reportReviewError,
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["software-review-queue"] }),
  });
  const completeGrants = useSoftwareMutation({
    mutationFn: (asset: SoftwareAssetSummary) =>
      completeDownstreamSoftwareGrants({
        assetRef: { kind: asset.kind, id: asset.id },
        capabilities: ["use"],
        reason: "completed downstream use grant from Software Center",
      }),
    onSuccess: (result) => {
      reportSuccess(t("software.governance.grantsCompleted", { count: result.completed.length }));
      void queryClient.invalidateQueries({ queryKey: ["software-review-queue"] });
    },
    onError: (err) => reportFailure(err, t("software.governance.actionFailed")),
  });
  const requestAccess = useSoftwareMutation({
    mutationFn: (asset: SoftwareAssetSummary) =>
      createSoftwareAccessRequest({
        assetRef: { kind: asset.kind, id: asset.id },
        capability: "install",
        reason: requestReason.trim() || undefined,
      }),
    onSuccess: () => {
      if (!isCurrentView()) return;
      setRequestedAsset(null);
      reportSuccess(t("software.access.requested"));
      void queryClient.invalidateQueries({ queryKey: ["platform-operations-attention"] });
      void queryClient.invalidateQueries({ queryKey: ["software-access-requests"] });
    },
  });

  return (
    <PageShell data-testid="software-page">
      {desktopRequired && (
        <p className="text-sm text-muted-foreground">{t("software.manage.useDesktop")}</p>
      )}
      <PageHeader
        title={t("software.title")}
        mapAction={
          activeTab === "templates" ? (
            <FunctionMaps ids={["D04"]} />
          ) : activeTab === "spack" ? (
            <FunctionMaps ids={["G17"]} />
          ) : null
        }
        actions={
          <>
            {canCreateActiveArtifact ? (
              activeDirectoryError ? (
                <Button size="sm" disabled data-testid={activeCreateLink.testId}>
                  <PackagePlus />
                  {t(activeCreateLink.labelKey)}
                </Button>
              ) : (
                <Button asChild size="sm" data-testid={activeCreateLink.testId}>
                  <Link state={carryListReturn} to={activeCreateLink.to}>
                    <PackagePlus />
                    {t(activeCreateLink.labelKey)}
                  </Link>
                </Button>
              )
            ) : null}
            <RefreshButton
              variant="outline"
              onClick={refreshAll}
              disabled={isFetching}
              data-testid="software-refresh"
              label={t("common.refresh", { defaultValue: "刷新" })}
            >
              <RefreshCw className={cn(isFetching && "animate-spin")} />
            </RefreshButton>
          </>
        }
      />

      {canManagePlatform ? (
        <SoftwareGovernancePanel
          readOnly={desktopRequired}
          assets={reviewQueue?.data ?? []}
          pendingCount={reviewQueue?.pending ?? 0}
          approvedCount={reviewQueue ? reviewQueue.total - reviewQueue.pending : 0}
          page={reviewPage}
          pageCount={reviewPageCount}
          setPage={setReviewPage}
          creatingFork={forkAsset.isPending}
          completeGrants={(asset) => completeGrants.mutate(asset)}
          forkAsset={(asset) => forkAsset.mutate(asset)}
          isLoading={reviewQueueQ.isLoading}
        />
      ) : null}

      {canManagePlatform && reviewQueueLoadError ? (
        <AuxiliaryErrorBanner error={reviewQueueLoadError} testId="software-review-queue-error" />
      ) : null}
      {accessRequestsLoadError || (canManagePlatform && pendingAccessRequestsLoadError) ? (
        <AuxiliaryErrorBanner
          error={accessRequestsLoadError ?? pendingAccessRequestsLoadError}
          testId="software-access-requests-error"
        />
      ) : null}
      {canManagePlatform && mirrorCacheLoadError ? (
        <AuxiliaryErrorBanner error={mirrorCacheLoadError} testId="software-mirror-cache-error" />
      ) : null}

      <details
        ref={management}
        onToggle={(event) => setManagementOpen(event.currentTarget.open)}
        className="border-b border-border"
        data-testid="software-management"
      >
        <summary className="cursor-pointer py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">
          {t("software.management")}
        </summary>
        <div className="kq-motion--disclosure space-y-4 py-4">
          {canManagePlatform && pendingAccessRequests.length === 500 && (
            <p role="status" className="text-sm text-muted-foreground">
              {t("software.access.batchLimit")}
            </p>
          )}
          {canManagePlatform && (
            <RequestReviewQueue
              title={t("settings.operations.attention.approvals.software")}
              requests={pendingAccessRequests.map((request) => {
                const organization = request.requesterOrgName || request.requesterOrgId;
                const beneficiaryId =
                  request.subject.kind === "org" ? request.subject.orgId : request.subject.userId;
                const beneficiary = request.subjectName || beneficiaryId;
                const targetLabel =
                  request.subject.kind === "org"
                    ? t("software.access.grantOrg")
                    : t("software.access.grantUser");
                const applicant = request.requesterName || request.requesterUserId;
                return {
                  id: request.id,
                  title: `${request.asset.name} ${request.asset.version} · ${t(`software.access.capability.${request.capability}`)}`,
                  requester: [t("settings.review.requester", { name: applicant }), organization]
                    .filter(Boolean)
                    .join(" · "),
                  target: `${targetLabel} ${beneficiary}`,
                  identifiers: [
                    ...(beneficiaryId !== request.requesterUserId
                      ? [t("settings.review.requester", { name: request.requesterUserId })]
                      : []),
                    `${targetLabel} ${beneficiaryId}`,
                    ...(request.requesterOrgId && request.requesterOrgId !== beneficiaryId
                      ? [t("software.access.sourceOrg", { id: request.requesterOrgId })]
                      : []),
                  ],
                  reason: request.reason,
                  createdAt: request.createdAt,
                };
              })}
              loading={pendingAccessRequestsQ.isPending}
              failed={!!pendingAccessRequestsLoadError}
              refresh={() =>
                void queryClient.invalidateQueries({ queryKey: ["software-access-requests"] })
              }
              readOnly={desktopRequired}
              decide={reviewSoftwareAccessRequest}
            />
          )}
          <SoftwareRoleFlowPanel
            accessRequests={accessRequests}
            canRequestAccess={canRequestAccess}
            mirrorCache={mirrorCache}
            publisherAssets={spackCatalogPackages.flatMap((pkg) => (pkg.asset ? [pkg.asset] : []))}
            pendingCount={reviewQueue?.pending ?? 0}
            showOperations={canManagePlatform}
            choosePackage={() => {
              if (management.current) management.current.open = false;
              updateActiveTab("spack");
              management.current?.querySelector("summary")?.focus();
            }}
          />

          <LicenseEntitlementPanel
            mapAction={<FunctionMaps section ids={["G18"]} />}
            canReview={canManagePlatform}
            canSubmit={canManageOrganization}
            key={activeOrganizationId}
            open={managementOpen}
            defaultClaimantId={activeOrganizationId}
          />
        </div>
      </details>

      {requestedAsset && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !requestAccess.isPending) closeRequest();
          }}
        >
          <DialogContent
            dismissible={!requestAccess.isPending}
            dirty={!!requestReason}
            outsideDismissPolicy="when-pristine"
          >
            <UnsavedChangesDialog
              title={t("workflows.creation.leaveDetail")}
              changed={() => !!requestReason.trim() || requestAccess.isPending}
              saving={requestAccess.isPending}
            />
            <DialogHeader>
              <DialogTitle>{t("software.access.requestInstall")}</DialogTitle>
              <DialogDescription className="[overflow-wrap:anywhere]">
                {requestedAsset.name} {requestedAsset.version}
              </DialogDescription>
            </DialogHeader>
            <DialogBody className="space-y-3 text-sm">
              <label className="kq-form-field">
                <span className="kq-field-label">{t("software.access.reasonOptional")}</span>
                <Textarea
                  value={requestReason}
                  disabled={requestAccess.isPending || alreadyRequested}
                  onChange={(event) => setRequestReason(event.target.value)}
                  data-testid="software-install-reason"
                />
              </label>
              {alreadyRequested && <p role="status">{t("software.access.duplicate")}</p>}
              {(!canRequestAccess || spackCatalogLoadError || requestAccess.isError) && (
                <p role="alert" className="text-status-failed">
                  {toUserFacingError(requestAccess.error, t("software.governance.actionFailed"))}
                </p>
              )}
            </DialogBody>
            <DialogFooter>
              <Button variant="outline" disabled={requestAccess.isPending} onClick={closeRequest}>
                {t("common.cancel")}
              </Button>
              <Button
                onClick={() => requestAccess.mutate(requestedAsset)}
                disabled={
                  !canRequestAccess ||
                  !!spackCatalogLoadError ||
                  alreadyRequested ||
                  requestAccess.isPending
                }
                data-testid="software-install-submit"
              >
                {t("common.submit")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {isMissing || isUnreachable ? (
        <div className=" border-border py-4 text-sm" data-testid="software-banner-unreachable">
          <div className="flex items-center gap-2 font-medium">
            <CircleAlert className="h-4 w-4 text-[var(--status-failed)]" />
            {t("software.unreachable")}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">{t("software.unreachableDesc")}</p>
        </div>
      ) : null}

      {activeDirectoryError && !isMissing && !isUnreachable ? (
        <ErrorState data-testid="software-error">
          {toUserFacingError(activeDirectoryError, t("software.unreachable"))}
        </ErrorState>
      ) : null}

      <Tabs
        value={activeTab}
        onValueChange={(value) => {
          if (isSoftwareTab(value)) updateActiveTab(value);
        }}
        className="space-y-3"
      >
        <SoftwareStickyControls
          activeTab={activeTab}
          favoriteFilter={
            favoriteIds.length > 0 ? (
              <Button
                type="button"
                size="sm"
                variant={onlyFavorites ? "default" : "outline"}
                aria-pressed={onlyFavorites}
                data-testid="software-favorites-only"
                onClick={() => setFavoritesOnly(!onlyFavorites)}
              >
                <Star className={onlyFavorites ? "fill-current" : undefined} />
                {t("software.favoritesOnly")}
              </Button>
            ) : null
          }
          activeTag={activeTag}
          search={search}
          setActiveTag={updateTemplateTag}
          setSearch={updateTemplateSearch}
          setSpackCatalogSearch={updateSpackCatalogSearch}
          setSpackCatalogSource={updateSpackCatalogSource}
          setUsecaseSearch={updateUsecaseSearch}
          spackCatalogSearch={spackCatalogSearch}
          spackCatalogSource={spackCatalogSource}
          tags={tags}
          usecaseSearch={usecaseSearch}
        />
        <TabsContent value="templates">
          {templateLoadError ? null : templatesQ.isPending ? (
            directoryLoading
          ) : (
            <WorkflowTemplatesPanel
              canManage={canManagePlatform}
              readOnly={desktopRequired}
              favorites={favorites}
              hasFilter={hasTemplateFilter}
              hasNext={templatePageResult?.hasNext ?? false}
              page={templatePageResult?.page ?? templatePage}
              clearFilters={() =>
                setFilters((current) => ({
                  ...current,
                  search: "",
                  activeTag: null,
                  favoritesFor: null,
                  templatePage: 1,
                }))
              }
              setPage={setTemplatePage}
              toggleFavorite={toggleFavorite}
              updateTemplate={(id, payload, onSuccess) =>
                updateTemplate.mutate({ id, payload }, { onSuccess })
              }
              updateTemplatePending={updateTemplate.isPending}
              total={templatePageResult?.total ?? 0}
              visibleTemplates={visibleTemplates}
            />
          )}
        </TabsContent>
        <TabsContent value="usecases">
          {usecaseLoadError ? null : usecasesQ.isPending ? (
            directoryLoading
          ) : (
            <UsecasePackagesPanel
              canManage={authorized}
              readOnly={desktopRequired}
              catalog={spackCatalog}
              catalogSearch={spackCatalogSearch}
              catalogSource={spackCatalogSource}
              favorites={favorites}
              hasFilter={hasUsecaseFilter}
              hasNext={usecasePageResult?.hasNext ?? false}
              page={usecasePageResult?.page ?? usecasePage}
              setCatalogPage={setSpackCatalogPage}
              setCatalogSearch={updateSpackCatalogSearch}
              setCatalogSource={updateSpackCatalogSource}
              setPage={setUsecasePage}
              toggleFavorite={toggleFavorite}
              total={usecasePageResult?.total ?? 0}
              updateUsecase={(id, payload, onSuccess) =>
                updateUsecase.mutate({ id, payload }, { onSuccess })
              }
              updateUsecasePending={updateUsecase.isPending}
              usecases={visibleUsecases}
            />
          )}
        </TabsContent>
        <TabsContent value="spack">
          <details
            className="mb-4 border-b border-border"
            data-testid="software-material-management"
          >
            <summary className="cursor-pointer py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">
              {t("software.materialManagement")}
            </summary>
            <div className="kq-motion--disclosure space-y-4 py-4">
              <RecipeRepositoriesPanel
                canManage={canManageOrganization}
                mapAction={<FunctionMaps section ids={["G19"]} />}
              />
              <SpackMaterialsPanel canManage={canManageOrganization} canManageBindings />
            </div>
          </details>
          {spackCatalogLoadError ? null : spackCatalogQ.isPending ? (
            directoryLoading
          ) : (
            <SpackSoftwarePanel
              canManage={authorized}
              canManagePlatform={canManagePlatform}
              readOnly={desktopRequired}
              favorites={favorites}
              activeOrganizationId={activeOrganizationId}
              removeCatalogPackage={(id, onSuccess) =>
                removeCatalogPackage.mutate(id, { onSuccess })
              }
              removeCatalogPackagePending={removeCatalogPackage.isPending}
              canRequestAccess={canRequestAccess}
              canSubmitAssets={canSubmitAssets && !submitAsset.isPending}
              requestAccess={(asset) => {
                if (!canRequestAccess) return;
                requestAccess.reset();
                setRequestReason("");
                setRequestedAsset(asset);
              }}
              submitAsset={(assetId) => {
                if (canSubmitAssets) submitAsset.mutate(assetId);
              }}
              spackCatalog={spackCatalog}
              spackCatalogPackages={visibleSpackPackages}
              setSpackCatalogPage={setSpackCatalogPage}
              toggleFavorite={toggleFavorite}
              updateCatalogPackage={(id, payload, onSuccess) =>
                updateCatalogPackage.mutate({ id, payload }, { onSuccess })
              }
              updateCatalogPackagePending={updateCatalogPackage.isPending}
            />
          )}
        </TabsContent>
        <TabsContent value="scripts">
          <SandboxScriptCatalog embedded />
        </TabsContent>
      </Tabs>
    </PageShell>
  );
}

function SoftwareStickyControls({
  activeTab,
  favoriteFilter,
  activeTag,
  search,
  setActiveTag,
  setSearch,
  setSpackCatalogSearch,
  setSpackCatalogSource,
  setUsecaseSearch,
  spackCatalogSearch,
  spackCatalogSource,
  tags,
  usecaseSearch,
}: {
  activeTab: SoftwareTab;
  favoriteFilter: ReactNode;
  activeTag: string | null;
  search: string;
  setActiveTag: (tag: string | null) => void;
  setSearch: (value: string) => void;
  setSpackCatalogSearch: (value: string) => void;
  setSpackCatalogSource: (value: SpackCatalogSourceFilter) => void;
  setUsecaseSearch: (value: string) => void;
  spackCatalogSearch: string;
  spackCatalogSource: SpackCatalogSourceFilter;
  tags: string[];
  usecaseSearch: string;
}) {
  const { t } = useTranslation();
  return (
    <div
      className="z-10 space-y-3 bg-background py-2 md:sticky md:top-14 fluent:border-b fluent:border-border fluent:bg-card"
      data-testid="software-sticky-controls"
    >
      <TabsList className="flex h-auto w-full flex-wrap justify-start fluent:max-sm:grid fluent:max-sm:grid-cols-2 fluent:[&>button]:gap-1.5 fluent:[&>button]:whitespace-normal fluent:[&>button]:px-2 fluent:[&_svg]:size-4 fluent:[&_svg]:shrink-0">
        <TabsTrigger
          value="templates"
          data-flow-target="g02.n1 d04.n1"
          data-testid="software-tab-templates"
        >
          <Workflow />
          {t("software.tabs.templates")}
        </TabsTrigger>
        <TabsTrigger value="usecases" data-flow-target="d04.n2" data-testid="software-tab-usecases">
          <FlaskConical />
          {t("software.tabs.usecases")}
        </TabsTrigger>
        <TabsTrigger
          value="spack"
          data-flow-target="g17.n1 g08.n1 d04.n3"
          data-testid="software-tab-spack"
        >
          <Boxes />
          {t("software.tabs.spack")}
        </TabsTrigger>
        <TabsTrigger value="scripts" data-flow-target="d04.n4" data-testid="software-tab-scripts">
          <Code2 />
          {t("software.tabs.scripts")}
        </TabsTrigger>
      </TabsList>
      {activeTab === "templates" ? (
        <CatalogToolbar
          favoriteFilter={favoriteFilter}
          activeTag={activeTag}
          search={search}
          searchPlaceholder={t("software.searchPlaceholder")}
          searchTestId="software-search"
          setActiveTag={setActiveTag}
          setSearch={setSearch}
          tagTestId="software-tag-filters"
          tags={tags}
        />
      ) : null}
      {activeTab === "usecases" ? (
        <CatalogToolbar
          favoriteFilter={favoriteFilter}
          activeTag={null}
          search={usecaseSearch}
          searchPlaceholder={t("software.usecaseSearchPlaceholder")}
          searchTestId="software-usecase-search"
          setActiveTag={() => undefined}
          setSearch={setUsecaseSearch}
          tags={[]}
        />
      ) : null}
      {activeTab === "spack" ? (
        <CatalogToolbar
          favoriteFilter={favoriteFilter}
          activeTag={null}
          search={spackCatalogSearch}
          searchPlaceholder={t("software.manage.catalogSearch")}
          searchTestId="software-spack-catalog-search"
          setActiveTag={() => undefined}
          setSearch={setSpackCatalogSearch}
          tagTestId="software-spack-tag-filters"
          tags={[]}
        >
          {(["all", "upstream", "official", "vendor"] satisfies SpackCatalogSourceFilter[]).map(
            (item) => (
              <TagButton
                key={item}
                active={spackCatalogSource === item}
                onClick={() => setSpackCatalogSource(item)}
              >
                {sourceLabel(t, item)}
              </TagButton>
            ),
          )}
        </CatalogToolbar>
      ) : null}
    </div>
  );
}

function AuxiliaryErrorBanner({ error, testId }: { error: Error | null; testId: string }) {
  const { t } = useTranslation();
  if (!error) return null;
  return (
    <div className="py-3 text-sm" data-testid={testId}>
      {toUserFacingError(error, t("software.governance.actionFailed"))}
    </div>
  );
}

function SoftwareRoleFlowPanel({
  accessRequests,
  canRequestAccess,
  mirrorCache,
  publisherAssets,
  choosePackage,
  pendingCount,
  showOperations,
}: {
  accessRequests: SoftwareAccessRequest[];
  canRequestAccess: boolean;
  mirrorCache: MirrorCacheRecord[];
  publisherAssets: SoftwareAssetSummary[];
  choosePackage: () => void;
  pendingCount: number;
  showOperations: boolean;
}) {
  const { t } = useTranslation();
  const hasRequestableAsset = publisherAssets.some(
    (asset) => asset.lifecycle === "published" || asset.lifecycle === "draft",
  );
  const cacheCounts: Record<string, number> = {};
  for (const item of mirrorCache) {
    cacheCounts[item.status] = (cacheCounts[item.status] ?? 0) + 1;
  }
  return (
    <section
      className={cn("grid gap-3 sm:grid-cols-2", showOperations && "2xl:grid-cols-4")}
      data-testid="software-role-flow-panel"
    >
      <div className="border-border p-3" tabIndex={-1} data-flow-target="g17.n5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">{t("software.roles.user")}</h3>
          <Badge variant="outline">{accessRequests.length}</Badge>
        </div>
        {accessRequests.length > 0 && (
          <ul className="mt-2 max-h-56 divide-y divide-border overflow-y-auto text-sm">
            {accessRequests.map((request) => (
              <li key={request.id} className="py-2 [overflow-wrap:anywhere]">
                {request.asset.name} {request.asset.version} ·{" "}
                {t(`software.access.capability.${request.capability}`)} ·{" "}
                {t(`software.access.status.${request.status}`)}
                {request.decisionReason && (
                  <p className="mt-1 text-muted-foreground">{request.decisionReason}</p>
                )}
              </li>
            ))}
          </ul>
        )}
        {hasRequestableAsset ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="mt-3"
            disabled={!canRequestAccess}
            onClick={choosePackage}
            data-testid="software-request-first-access"
          >
            <ShieldAlert />
            {t("software.access.choosePackage")}
          </Button>
        ) : null}
      </div>
      <div
        className="border-border p-3"
        tabIndex={-1}
        data-flow-fallback={showOperations ? undefined : "g17.n2 g17.n3 g17.n4"}
      >
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">{t("software.roles.publisher")}</h3>
          <Badge variant="outline">{publisherAssets.length}</Badge>
        </div>
        <div className="mt-2 flex flex-wrap gap-1">
          {publisherAssets.slice(0, 4).map((asset) => (
            <Badge key={asset.id} variant={asset.lifecycle === "published" ? "brand" : "outline"}>
              {asset.name}: {t(`software.governance.lifecycle.${asset.lifecycle}`)}
            </Badge>
          ))}
        </div>
      </div>
      {showOperations ? (
        <div className="border-border p-3" tabIndex={-1} data-flow-fallback="g17.n2 g17.n3 g17.n4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{t("software.roles.operator")}</h3>
            <Badge variant="outline">{pendingCount}</Badge>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("software.governance.pending", { count: pendingCount })}
          </p>
        </div>
      ) : null}
      {showOperations ? (
        <div className=" border-border p-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{t("software.roles.mirror")}</h3>
            <Badge variant="outline">{mirrorCache.length}</Badge>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">{t("software.roles.mirrorDesc")}</p>
          <div className="mt-2 flex flex-wrap gap-1">
            {["cached", "syncing", "missing", "failed"].map((status) => (
              <Badge key={status} variant={status === "failed" ? "cancelled" : "outline"}>
                {status}: {cacheCounts[status] ?? 0}
              </Badge>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}

const decisionLabels = {
  approved: "software.governance.approve",
  rejected: "software.governance.reject",
  deprecated: "software.governance.deprecate",
  revoked: "software.governance.revoke",
} as const;

type AssetDecision = keyof typeof decisionLabels;

function SoftwareGovernancePanel({
  readOnly,
  assets,
  completeGrants,
  forkAsset,
  isLoading,
  pendingCount,
  approvedCount,
  page,
  pageCount,
  setPage,
  creatingFork,
}: {
  assets: SoftwareAssetSummary[];
  completeGrants: (asset: SoftwareAssetSummary) => void;
  forkAsset: (asset: SoftwareAssetSummary) => void;
  isLoading: boolean;
  pendingCount: number;
  approvedCount: number;
  page: number;
  pageCount: number;
  setPage: (page: number) => void;
  creatingFork: boolean;
  readOnly: boolean;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const isCurrentView = useWorkspaceGuard();
  const [selected, setSelected] = useState<{
    asset: SoftwareAssetSummary;
    decision: AssetDecision;
  } | null>(null);
  const [opinion, setOpinion] = useState("");
  function closeDecision() {
    if (!opinion.trim() || window.confirm(t("common.discardConfirm"))) setSelected(null);
  }
  const current =
    selected &&
    assets.some(
      (asset) =>
        asset.id === selected.asset.id &&
        asset.updatedAt === selected.asset.updatedAt &&
        asset.lifecycle === selected.asset.lifecycle,
    );
  const script = selected?.asset.kind === "sandbox-script" ? selected.asset : null;
  const scriptReview = useQuery({
    queryKey: ["software-review-detail", script?.id, script?.updatedAt],
    queryFn: () => getSoftwareReviewDetail(script?.id ?? ""),
    enabled: !!script,
    staleTime: 0,
    refetchInterval: script ? 15000 : false,
  });
  const latestTest = scriptReview.data?.scriptTest;
  const decisionMutation = useSoftwareMutation({
    mutationFn: async () => {
      const reason = opinion.trim();
      if (!selected || !current || !reason) throw new Error(t("software.governance.changed"));
      const { asset, decision } = selected;
      if (decision === "approved" || decision === "rejected") {
        return reviewSoftwareAsset(asset.id, decision, reason, asset.updatedAt);
      }
      return updateSoftwareAssetLifecycle(asset.id, decision, reason, undefined, asset.updatedAt);
    },
    onSuccess: () => {
      if (!isCurrentView()) return;
      const lifecycleChanged =
        selected?.decision === "deprecated" || selected?.decision === "revoked";
      toast.success(
        t(
          lifecycleChanged
            ? "software.governance.lifecycleUpdated"
            : "software.governance.reviewed",
        ),
      );
      setSelected(null);
      for (const key of [
        "software-spack-catalog",
        "sandbox-script",
        "sandbox-scripts",
        "software-templates",
        "software-usecases",
      ]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["software-review-queue"] }),
  });
  const busy = creatingFork || decisionMutation.isPending;
  const changed =
    !current ||
    (decisionMutation.error instanceof ApiError && decisionMutation.error.status === 409);

  function openDecision(asset: SoftwareAssetSummary, decision: AssetDecision) {
    decisionMutation.reset();
    setSelected({ asset, decision });
    setOpinion("");
  }

  if (!selected && !isLoading && assets.length === 0) return null;
  return (
    <section
      className="space-y-3 py-3"
      data-testid="software-governance-panel"
      data-flow-target="g17.n2 g17.n3 g17.n4"
      tabIndex={-1}
    >
      <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="text-sm font-semibold text-foreground">
            {t("software.governance.title")}
          </h3>
        </div>
        <div className="flex flex-wrap gap-2">
          <Badge variant="outline">
            {isLoading
              ? t("common.loading")
              : t("software.governance.pending", { count: pendingCount })}
          </Badge>
          {approvedCount > 0 && (
            <Badge variant="outline">
              {t("software.governance.awaitingFork", { count: approvedCount })}
            </Badge>
          )}
        </div>
      </div>
      {assets.length > 0 ? (
        <div className="grid gap-2 lg:grid-cols-2">
          {assets.map((asset) => (
            <div
              key={asset.id}
              className="grid gap-2 border-border p-2.5"
              data-testid={`software-review-asset-${asset.id}`}
            >
              <div className="flex min-w-0 items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate font-mono text-sm font-semibold text-foreground">
                    {asset.name}@{asset.version}
                  </div>
                  <div className="mt-1 flex flex-wrap gap-1">
                    <AssetStatusBadges asset={asset} />
                  </div>
                </div>
                <Badge variant={asset.trustedForGlobalUse ? "brand" : "outline"}>
                  {asset.trustedForGlobalUse
                    ? t("software.governance.trusted")
                    : t("software.governance.untrusted")}
                </Badge>
              </div>
              {!readOnly && (
                <div className="kq-fill-row gap-1 border-border pt-2">
                  {asset.lifecycle === "submitted" && (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        disabled={busy}
                        onClick={() => openDecision(asset, "approved")}
                      >
                        <Check />
                        {t("software.governance.approve")}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => openDecision(asset, "rejected")}
                      >
                        <X />
                        {t("software.governance.reject")}
                      </Button>
                    </>
                  )}
                  {asset.lifecycle === "approved" && (
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy}
                      onClick={() => forkAsset(asset)}
                    >
                      <GitBranch />
                      {t("software.governance.forkOfficial")}
                    </Button>
                  )}
                  {asset.kind === "workflow-template" || asset.kind === "usecase" ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => completeGrants(asset)}
                    >
                      <GitBranch />
                      {t("software.governance.completeGrants")}
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => openDecision(asset, "deprecated")}
                  >
                    <Undo2 />
                    {t("software.governance.deprecate")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    disabled={busy}
                    onClick={() => openDecision(asset, "revoked")}
                  >
                    <Trash2 />
                    {t("software.governance.revoke")}
                  </Button>
                </div>
              )}
            </div>
          ))}
        </div>
      ) : null}
      {pageCount > 1 && (
        <PaginationControls
          previous={{ disabled: busy || page <= 1, onClick: () => setPage(page - 1) }}
          next={{ disabled: busy || page >= pageCount, onClick: () => setPage(page + 1) }}
        >
          {t("software.manage.catalogPageStatus", { page, total: pageCount })}
        </PaginationControls>
      )}
      {selected && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !busy) closeDecision();
          }}
        >
          <DialogContent
            dismissible={!busy}
            dirty={Boolean(opinion.trim())}
            outsideDismissPolicy="when-pristine"
          >
            <UnsavedChangesDialog
              title={t("workflows.creation.leaveDetail")}
              changed={() => !!opinion.trim() || busy}
              saving={busy}
            />
            <DialogHeader>
              <DialogTitle>
                {t("software.governance.confirmDecision", {
                  action: t(decisionLabels[selected.decision]),
                })}
              </DialogTitle>
              <DialogDescription className="[overflow-wrap:anywhere]">
                {selected.asset.name} · {selected.asset.version}
              </DialogDescription>
            </DialogHeader>
            <DialogBody className="space-y-3">
              <div className="flex flex-wrap gap-1">
                <AssetStatusBadges asset={selected.asset} />
              </div>
              {script && (
                <div role="status" className="space-y-1 text-sm">
                  <strong>{t("sandbox.studio.reviewTest")}</strong>
                  {scriptReview.isPending ? (
                    <p>{t("common.loading")}</p>
                  ) : scriptReview.isError ? (
                    <Button variant="outline" onClick={() => void scriptReview.refetch()}>
                      {t("common.retry")}
                    </Button>
                  ) : latestTest ? (
                    <>
                      <p>
                        {statusLabel(latestTest.status, i18n.language)} ·{" "}
                        {new Date(latestTest.submittedAt).toLocaleString(i18n.language)}
                      </p>
                      {latestTest.errorCode === "WORKFLOW_PLACEMENT_FAILED" && (
                        <p>{t("workflows.run.errors.placementFailed.message")}</p>
                      )}
                    </>
                  ) : (
                    <p>{t("sandbox.studio.noTest")}</p>
                  )}
                </div>
              )}
              <label className="grid gap-2 text-sm font-medium">
                {t("settings.review.note")}
                <Textarea
                  required
                  value={opinion}
                  disabled={busy}
                  onChange={(event) => setOpinion(event.target.value)}
                />
              </label>
              {(changed || decisionMutation.isError) && (
                <p role="alert" className="text-sm text-status-failed">
                  {changed
                    ? t("software.governance.changed")
                    : toUserFacingError(decisionMutation.error, t("settings.review.failed"))}
                </p>
              )}
            </DialogBody>
            <DialogFooter>
              <Button variant="outline" disabled={busy} onClick={closeDecision}>
                {t("common.cancel")}
              </Button>
              <Button
                variant={selected.decision === "revoked" ? "destructive" : "default"}
                disabled={readOnly || busy || changed || !opinion.trim()}
                onClick={() => decisionMutation.mutate()}
              >
                {decisionMutation.isPending
                  ? t("common.saving")
                  : t(decisionLabels[selected.decision])}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}

function TagButton({
  active,
  children,
  onClick,
}: {
  active: boolean;
  children: string;
  onClick: () => void;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      className="aria-pressed:bg-brand-soft aria-pressed:font-semibold aria-pressed:text-brand"
      size="sm"
      aria-pressed={active}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

function CatalogToolbar({
  activeTag,
  favoriteFilter,
  children,
  search,
  searchPlaceholder,
  searchTestId,
  setActiveTag,
  setSearch,
  tagTestId,
  tags,
}: {
  activeTag: string | null;
  children?: ReactNode;
  favoriteFilter: ReactNode;
  search: string;
  searchPlaceholder: string;
  searchTestId: string;
  setActiveTag: (tag: string | null) => void;
  setSearch: (value: string) => void;
  tagTestId?: string;
  tags: string[];
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-3 py-3 fluent:pt-0 fluent:pb-1">
      <ListToolbar
        search={{
          "aria-label": searchPlaceholder,
          value: search,
          onChange: (e) => setSearch(e.target.value),
          placeholder: searchPlaceholder,
          "data-testid": searchTestId,
        }}
        actions={
          search || favoriteFilter ? (
            <>
              {favoriteFilter}
              {search ? (
                <Button type="button" variant="ghost" size="sm" onClick={() => setSearch("")}>
                  <X />
                  {t("software.clearSearch")}
                </Button>
              ) : null}
            </>
          ) : null
        }
      />
      {tags.length > 0 || activeTag || children ? (
        <div
          className={cn(
            "kq-fill-row gap-1.5 sm:[&>button]:flex-none",
            children && "max-[24rem]:grid max-[24rem]:grid-cols-2",
          )}
          data-testid={tagTestId}
        >
          {tags.length > 0 || activeTag ? (
            <TagButton active={activeTag === null} onClick={() => setActiveTag(null)}>
              {t("common.all", { defaultValue: "全部" })}
            </TagButton>
          ) : null}
          {tags.map((tag) => (
            <TagButton key={tag} active={activeTag === tag} onClick={() => setActiveTag(tag)}>
              {tag}
            </TagButton>
          ))}
          {children}
        </div>
      ) : null}
    </div>
  );
}
