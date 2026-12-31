import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";
import type { ReactNode } from "react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useActiveOrganizationId } from "../../lib/active-organization";
import { getAuthState } from "../../lib/auth";
import {
  createSpackCatalogPackage,
  createUsecasePackage,
  createWorkflowTemplate,
  listSpackCatalog,
  type SpackCatalogSourceFilter,
  type UsecasePackageCreate,
  type WorkflowTemplateCreate,
} from "../../lib/software-client";
import { type SoftwareSection, softwareCatalogDestination } from "../../lib/software-navigation";
import { carryListReturn } from "../../lib/use-list-history";
import { useOrganizationContext } from "../../lib/use-organization-name";
import { useWorkspaceGuard } from "../../lib/use-workspace-guard";
import { toUserFacingError } from "../../lib/user-facing-error";
import { ProviderOrganizationSelector } from "../cp/ProviderOrganizationSelector";
import { Button } from "../ui/button";
import { PageHeader, PageShell } from "../ui/page";
import { SpackCatalogPackageForm } from "./SpackCatalogPackageForm";
import { SPACK_CATALOG_PAGE_SIZE } from "./spack-catalog";
import { UsecasePackageForm } from "./UsecasePackageForm";
import { useSoftwareMutation } from "./use-software-mutation";
import { WorkflowTemplateForm } from "./WorkflowTemplateForm";

function CreatePageShell({
  children,
  section,
  title,
}: {
  children: ReactNode;
  section: SoftwareSection;
  title: string;
}) {
  const { t } = useTranslation();
  // The initial organization lookup can remount the workspace. Keep early edits out of that window.
  const organization = useOrganizationContext(section === "usecases" || section === "spack");
  return (
    <PageShell data-testid="software-create-page">
      <PageHeader
        title={title}
        actions={
          <Button asChild variant="outline" size="sm">
            <Link state={carryListReturn} {...softwareCatalogDestination(section)}>
              <ChevronLeft />
              {t("software.manage.backToSoftware")}
            </Link>
          </Button>
        }
      />
      <div className="min-w-0 max-w-5xl">
        {organization.isLoading ? <p role="status">{t("common.loading")}</p> : children}
      </div>
    </PageShell>
  );
}

export function SoftwareWorkflowTemplateCreatePage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const published = useRef(false);
  const isCurrentView = useWorkspaceGuard();
  const createTemplate = useSoftwareMutation({
    mutationFn: createWorkflowTemplate,
    onSuccess: () => {
      if (!isCurrentView()) return;
      toast.success(t("software.manage.templateCreated"));
      void queryClient.invalidateQueries({ queryKey: ["software-templates"] });
      published.current = true;
      void navigate(softwareCatalogDestination("templates"));
    },
    onError: (err) => toast.error(toUserFacingError(err, t("software.manage.createFailed"))),
  });
  return (
    <CreatePageShell section="templates" title={t("software.manage.createTemplatePage")}>
      <WorkflowTemplateForm
        published={published}
        isPending={createTemplate.isPending}
        onSubmit={(payload: WorkflowTemplateCreate) => createTemplate.mutate(payload)}
      />
    </CreatePageShell>
  );
}

export function SoftwareUsecaseCreatePage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const published = useRef(false);
  const isCurrentView = useWorkspaceGuard();
  const activeOrganizationId = useActiveOrganizationId();
  const [chosenOrganization, setChosenOrganization] = useState<string | null>();
  const publishTo = chosenOrganization === undefined ? activeOrganizationId : chosenOrganization;
  const [spackCatalogSearch, setSpackCatalogSearch] = useState("");
  const [spackCatalogSource, setSpackCatalogSource] = useState<SpackCatalogSourceFilter>("all");
  const [spackCatalogPage, setSpackCatalogPage] = useState(1);
  const spackCatalogQ = useQuery({
    queryKey: ["software-spack-catalog", spackCatalogSearch, spackCatalogSource, spackCatalogPage],
    queryFn: () =>
      listSpackCatalog(
        spackCatalogSearch,
        SPACK_CATALOG_PAGE_SIZE,
        spackCatalogSource,
        spackCatalogPage,
      ),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const spackCatalogError = spackCatalogQ.error instanceof Error ? spackCatalogQ.error : null;
  const updateSpackCatalogSearch = (value: string) => {
    setSpackCatalogSearch(value);
    setSpackCatalogPage(1);
  };
  const updateSpackCatalogSource = (value: SpackCatalogSourceFilter) => {
    setSpackCatalogSource(value);
    setSpackCatalogPage(1);
  };
  const createUsecase = useSoftwareMutation({
    mutationFn: (payload: UsecasePackageCreate) =>
      createUsecasePackage(payload, publishTo ?? undefined),
    onSuccess: () => {
      if (!isCurrentView()) return;
      toast.success(t("software.manage.usecaseCreated"));
      void queryClient.invalidateQueries({ queryKey: ["software-usecases"] });
      published.current = true;
      void navigate({
        ...softwareCatalogDestination("usecases"),
        ...(publishTo && publishTo !== activeOrganizationId
          ? { search: { organizationId: publishTo } }
          : {}),
      });
    },
    onError: (err) => toast.error(toUserFacingError(err, t("software.manage.createFailed"))),
  });
  return (
    <CreatePageShell section="usecases" title={t("software.manage.createUsecasePage")}>
      <div className="mb-4 max-w-md">
        <ProviderOrganizationSelector
          publication={{
            organizationId: publishTo,
            onChange: setChosenOrganization,
            allowPlatform: getAuthState().role !== "org_admin",
          }}
          disabled={createUsecase.isPending}
        />
      </div>
      <UsecasePackageForm
        published={published}
        catalog={spackCatalogError ? null : (spackCatalogQ.data ?? null)}
        catalogError={spackCatalogError}
        catalogSearch={spackCatalogSearch}
        catalogSource={spackCatalogSource}
        isPending={createUsecase.isPending}
        requiresActiveOrganization={getAuthState().role === "org_admin" && !publishTo}
        onSubmit={(payload: UsecasePackageCreate) => createUsecase.mutate(payload)}
        setCatalogPage={setSpackCatalogPage}
        setCatalogSearch={updateSpackCatalogSearch}
        setCatalogSource={updateSpackCatalogSource}
      />
    </CreatePageShell>
  );
}

export function SoftwareSpackCatalogCreatePage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const published = useRef(false);
  const isCurrentView = useWorkspaceGuard();
  const activeOrganizationId = useActiveOrganizationId();
  const [chosenOrganization, setChosenOrganization] = useState<string | null>();
  const publishTo = chosenOrganization === undefined ? activeOrganizationId : chosenOrganization;
  const createPackage = useSoftwareMutation({
    mutationFn: (payload: Parameters<typeof createSpackCatalogPackage>[0]) =>
      createSpackCatalogPackage(
        payload,
        payload.source === "vendor" ? (publishTo ?? undefined) : undefined,
      ),
    onSuccess: (_created, payload) => {
      if (!isCurrentView()) return;
      toast.success(t("software.manage.catalogPackageCreated"));
      void queryClient.invalidateQueries({ queryKey: ["software-spack-catalog"] });
      published.current = true;
      void navigate({
        ...softwareCatalogDestination("spack"),
        ...(payload.source === "vendor" && publishTo && publishTo !== activeOrganizationId
          ? { search: { organizationId: publishTo } }
          : {}),
      });
    },
    onError: (err) => toast.error(toUserFacingError(err, t("software.manage.createFailed"))),
  });
  return (
    <CreatePageShell section="spack" title={t("software.manage.createCatalogPackagePage")}>
      <SpackCatalogPackageForm
        published={published}
        isPending={createPackage.isPending}
        vendorOnly={getAuthState().role === "org_admin"}
        organizationId={publishTo}
        onOrganizationChange={setChosenOrganization}
        onSubmit={(payload) => createPackage.mutate(payload)}
      />
    </CreatePageShell>
  );
}
