import { useRouterState } from "@tanstack/react-router";
import { ArrowLeft, ShieldAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import { getAuthState } from "../../lib/auth";
import { isLocalMode } from "../../lib/local-mode";
import { toCapabilitySet, useMeCapabilities } from "../../lib/platform-capabilities";
import { CpCapabilityError } from "../cp/CpCapabilityError";
import { MeteringPage } from "../cp/MeteringPage";
import { FunctionMaps } from "../function-maps/FunctionMaps";
import { OrganizationQueryScope } from "../OrganizationQueryScope";
import { Button } from "../ui/button";
import { PageHeader, PageShell } from "../ui/page";
import { AuditCapabilityPanel } from "./AuditCapabilityPanel";
import { AuditLogPanel } from "./AuditLogPanel";
import { AuthzAdminPanel } from "./AuthzAdminPanel";
import { CloudStorageGovernancePanel } from "./CloudStorageGovernancePanel";
import { ClusterFileRootsPanel } from "./ClusterFileRootsPanel";
import { CostRatesForm } from "./CostRatesForm";
import { DataReviewQueues, PublicDatasetReviewQueue } from "./DataReviewQueues";
import { FileTransferAuditConfigPanel } from "./FileTransferAuditConfigPanel";
import { OperationsAttentionCards } from "./OperationsAttentionCards";
import { isOperationsResourceArea, OperationsResources } from "./OperationsResources";
import type { OperationsArea } from "./operations-capabilities";
import { PlatformBrandingForm } from "./PlatformBrandingForm";
import { SandboxSecurityPanel } from "./SandboxSecurityPanel";
import { OperationsMap } from "./SettingsPage";
import { SSOConfigForm } from "./SSOConfigForm";

const OPERATIONS_AREAS = new Set<OperationsArea>([
  "security",
  "compute",
  "metering",
  "audit",
  "governance",
]);

export function resolveOperationsArea(hash: string): OperationsArea | null {
  const area = hash.replace(/^#/, "");
  return OPERATIONS_AREAS.has(area as OperationsArea) ? (area as OperationsArea) : null;
}

export function canAccessOperations(
  role: string | null,
  capabilities: ReadonlySet<string> = new Set(),
): boolean {
  return (
    role === "operator" ||
    role === "platform_admin" ||
    role === "super_admin" ||
    capabilities.has("workspace.audit.view")
  );
}

export function OperationsPage() {
  const auth = getAuthState();
  const { t } = useTranslation();
  const hash = useRouterState({ select: (state) => state.location.hash ?? "" });
  const query = useRouterState({ select: (state) => state.location.searchStr });
  const review = new URLSearchParams(query).get("review");
  const local = isLocalMode();
  const area = resolveOperationsArea(hash);
  const report = area === "audit" || (area === "metering" && review !== "storage") || !hash;
  const capabilityState = useMeCapabilities(auth.isAuthenticated && !local, report);
  const capabilities = toCapabilitySet(capabilityState.data);
  const role = capabilityState.data?.principal?.role ?? auth.role;
  const canManageAudit =
    capabilities.has("workspace.platform.manage") &&
    (role === "platform_admin" || role === "super_admin");
  const auditOnly =
    capabilities.has("workspace.audit.view") && !capabilities.has("workspace.platform.view");
  const activeArea = area ?? (auditOnly && !hash ? "audit" : null);

  if (!local && (capabilityState.status === "idle" || capabilityState.status === "loading")) {
    return null;
  }
  if (capabilityState.status === "error") {
    return <CpCapabilityError retry={capabilityState.retry} />;
  }
  if (
    capabilityState.status !== "ready" ||
    !canAccessOperations(role, capabilities) ||
    (auditOnly && activeArea !== "audit" && activeArea !== "metering") ||
    (activeArea === "governance" && !canManageAudit)
  ) {
    return (
      <PageShell data-testid="operations-access-denied">
        <PageHeader
          title={t("settings.operations.accessDenied.title")}
          subtitle={t("settings.operations.accessDenied.description")}
        />
        <div className="flex items-start gap-3 border-border py-4 text-sm">
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" />
          <div className="space-y-3">
            <p className="text-muted-foreground">
              {t("settings.operations.accessDenied.guidance")}
            </p>
            <Button type="button" variant="outline" onClick={capabilityState.retry}>
              {t("workspace.retryCapabilities")}
            </Button>
          </div>
        </div>
      </PageShell>
    );
  }
  const quota = activeArea === "metering" && review === "storage";
  const sandbox = activeArea === "security" && (review === "critical" || review === "degraded");
  const authorization = activeArea === "security" && (review === "dead" || review === "diffs");
  const publication = area === "governance" && review === "publication";
  if (quota || sandbox || authorization || publication) {
    return (
      <PageShell data-testid="operations-page">
        <Button asChild size="sm" variant="ghost" className="self-start">
          <a href="/operations">
            <ArrowLeft />
            {t("settings.review.back")}
          </a>
        </Button>
        {role === "platform_admin" || role === "super_admin" ? (
          <>
            {publication && <PublicDatasetReviewQueue />}
            {quota && <CloudStorageGovernancePanel reviewOnly />}
            {sandbox && <SandboxSecurityPanel readiness={review} />}
            {authorization && <AuthzAdminPanel alert={review} />}
          </>
        ) : (
          <PageHeader
            title={t(
              quota
                ? "settings.operations.attention.approvals.storage"
                : "settings.operations.area.security",
            )}
            subtitle={t("settings.review.platformOnly")}
          />
        )}
      </PageShell>
    );
  }
  const resourceArea = hash.replace(/^#/, "");
  if (
    capabilities.has("workspace.platform.operate") &&
    (isOperationsResourceArea(resourceArea) || !resourceArea || resourceArea === "overview")
  ) {
    return (
      <PageShell data-testid="operations-page">
        <OrganizationQueryScope>
          <OperationsResources
            area={isOperationsResourceArea(resourceArea) ? resourceArea : "overview"}
            canManageAudit={canManageAudit}
          />
        </OrganizationQueryScope>
      </PageShell>
    );
  }
  return (
    <PageShell data-testid="operations-page">
      {(activeArea !== "metering" || !capabilities.has("metering.report.view")) && (
        <PageHeader
          id={activeArea ?? "overview"}
          className="scroll-mt-4"
          title={t(
            activeArea ? `settings.operations.area.${activeArea}` : "settings.operations.pageTitle",
          )}
          meta={
            activeArea === "audit" && capabilities.has("audit.view")
              ? t("settings.operations.auditScope")
              : undefined
          }
          mapAction={
            activeArea === "audit" && capabilities.has("audit.view") ? (
              <FunctionMaps ids={["G16"]} />
            ) : null
          }
        />
      )}
      {activeArea ? null : <OperationsAttentionCards />}
      <OperationsConfiguration area={activeArea} role={role} capabilities={capabilities} />
      {activeArea && activeArea !== "metering" && activeArea !== "audit" ? (
        <OperationsMap role={role} areas={[activeArea]} capabilities={capabilities} />
      ) : null}
    </PageShell>
  );
}

function OperationsConfiguration({
  area,
  role,
  capabilities,
}: {
  area: OperationsArea | null;
  role: string | null;
  capabilities: ReadonlySet<string>;
}) {
  const { t } = useTranslation();
  const platformAdmin = role === "platform_admin" || role === "super_admin";
  const orgAdmin = platformAdmin || role === "org_admin";
  if (!area) return null;
  if (area === "security" && platformAdmin) {
    return (
      <div className="space-y-4" data-testid="operations-security-configuration">
        <PlatformBrandingForm />
        <SandboxSecurityPanel />
        <AuthzAdminPanel showBreakGlass={role === "super_admin"} />
        <SSOConfigForm />
      </div>
    );
  }
  if (area === "compute" && orgAdmin) {
    return <ClusterFileRootsPanel />;
  }
  if (area === "metering") {
    return (
      <>
        {capabilities.has("metering.report.view") && <MeteringPage showWebhooks={false} />}
        {platformAdmin && (
          <details
            className="border-b border-border py-4"
            data-testid="operations-metering-configuration"
          >
            <summary className="cursor-pointer font-medium" data-flow-target="g15.n2">
              {t("settings.operations.meteringSettings")}
            </summary>
            <div className="mt-4 space-y-4">
              <CloudStorageGovernancePanel />
              {role === "super_admin" ? <CostRatesForm /> : null}
            </div>
          </details>
        )}
      </>
    );
  }
  if (area === "audit" && capabilities.has("audit.view")) {
    return (
      <div className="space-y-4" data-testid="operations-audit-configuration">
        {capabilities.has("workspace.platform.view") && (
          <details className="border-b border-border py-4" data-testid="audit-policy-settings">
            <summary className="cursor-pointer font-medium" data-flow-target="g15.n3 g16.n4">
              {t("settings.operations.auditSettings")}
            </summary>
            <div className="mt-4">
              <FileTransferAuditConfigPanel canManage={platformAdmin} />
            </div>
          </details>
        )}
        {capabilities.has("audit.recording.view") ? (
          <Button asChild variant="outline">
            <a href="/settings#security/ssh-recordings">{t("settings.sections.ssh-recordings")}</a>
          </Button>
        ) : null}
        <AuditLogPanel />
      </div>
    );
  }
  if (area === "governance" && platformAdmin) {
    return (
      <div className="space-y-6">
        <AuditCapabilityPanel />
        <DataReviewQueues />
      </div>
    );
  }
  return null;
}
