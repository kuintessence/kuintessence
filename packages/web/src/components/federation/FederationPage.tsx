import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useContext, useEffect, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import {
  ACTIVE_ORGANIZATION_STORAGE_KEY,
  getActiveOrganizationContext,
  getStoredActiveOrganizationId,
  setActiveOrganization,
  useActiveOrganizationId,
} from "../../lib/active-organization";
import { getAuthState, subscribeAuthState } from "../../lib/auth";
import { FEDERATION_SECTIONS, type FederationSection } from "../../lib/federation-navigation";
import { federationReadFailed } from "../../lib/federation-query-state";
import { confirmOrganizationChange } from "../../lib/organization-change-guard";
import { refreshOrganizationScope } from "../../lib/organization-query-scope";
import { FunctionMaps } from "../function-maps/FunctionMaps";
import { NativeSelect } from "../ui/native-select";
import { PageHeader, PageShell } from "../ui/page";
import { RefreshButton } from "../ui/refresh-button";
import { AgreementPanel } from "./AgreementPanel";
import { CommercialPanel } from "./CommercialPanel";
import { FederationAssetsPanel } from "./FederationAssetsPanel";
import { FederationDraftGuard } from "./FederationDraftGuard";
import { FederationEvidencePanel } from "./FederationEvidencePanel";
import {
  FederationContext,
  FederationEmpty,
  FederationPageTitle,
  FederationRefreshNotice,
} from "./FederationLayout";
import { FederationMarketPanel } from "./FederationMarketPanel";
import { FederationTasksPanel } from "./FederationTasksPanel";
import { MediaDeliveryPanel, type MediaWorkflowExport } from "./MediaDeliveryPanel";
import { MediaLogisticsPanel } from "./MediaLogisticsPanel";

const sectionMaps: Record<FederationSection, string[]> = {
  tasks: ["D06", "G21"],
  market: ["G22"],
  agreements: ["G23", "T02"],
  assets: ["G24"],
  commercial: [],
  delivery: ["G26"],
  cases: ["G27"],
  logistics: ["G28"],
};

export function FederationPage({
  mediaExport,
  section = mediaExport ? "delivery" : "agreements",
}: {
  mediaExport?: MediaWorkflowExport;
  section?: FederationSection;
} = {}) {
  const revision = useSyncExternalStore(
    subscribeAuthState,
    () => getAuthState().revision,
    () => null,
  );
  return (
    <PageShell className="federation-workspace flex flex-1 flex-col">
      <OrganizationAgreements
        key={`${revision}:${mediaExport?.workflowRunId ?? ""}:${mediaExport?.taskKind ?? ""}`}
        revision={revision}
        mediaExport={mediaExport}
        section={section}
      />
    </PageShell>
  );
}

function OrganizationAgreements({
  revision,
  mediaExport,
  section,
}: {
  revision: string | null;
  mediaExport?: MediaWorkflowExport;
  section: FederationSection;
}) {
  const { t } = useTranslation();
  const pageTitle = t(
    FEDERATION_SECTIONS.find((item) => item.id === section)?.labelKey ??
      "federation.agreements.agreements",
  );
  const principal = useContext(FederationContext);
  const service = section === "delivery" || section === "logistics" ? "media" : section;
  const unavailable = service !== "assets" && principal?.federationServices?.[service] === false;
  const client = useQueryClient();
  const organizationId = useActiveOrganizationId();
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (
        event.storageArea === localStorage &&
        (event.key === ACTIVE_ORGANIZATION_STORAGE_KEY || event.key === null)
      )
        void refreshOrganizationScope(client, getStoredActiveOrganizationId());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [client]);
  const context = useQuery({
    enabled: !unavailable && principal !== null,
    queryKey: ["federation", "organization-context", revision],
    queryFn: getActiveOrganizationContext,
  });
  const change = useMutation({
    mutationFn: setActiveOrganization,
    onSuccess: async (_, selectedId) => {
      await refreshOrganizationScope(client, selectedId);
      await client.invalidateQueries({ queryKey: ["federation"] });
    },
  });
  if (unavailable)
    return (
      <>
        <PageHeader title={pageTitle} />
        <FederationEmpty>{t("federation.serviceUnavailable")}</FederationEmpty>
      </>
    );
  if (principal === null || context.isPending || (!context.isError && !context.data))
    return (
      <>
        <PageHeader title={pageTitle} />
        <p role="status">{t("federation.loading")}</p>
      </>
    );
  if (federationReadFailed(context) || !context.data)
    return (
      <div role="alert">
        <PageHeader title={pageTitle} />
        <p>{t("federation.loadFailed")}</p>
        <RefreshButton
          variant="outline"
          onClick={() => void context.refetch()}
          label={t("federation.refresh")}
        ></RefreshButton>
      </div>
    );
  // Platform-wide oversight does not authorize acting on behalf of another institution.
  const memberIds =
    principal &&
    new Set(
      principal.contexts.flatMap((item) =>
        item.type === "organization" ? [item.organizationId] : [],
      ),
    );
  const organizations = context.data.organizations.filter(
    (org) => !memberIds || memberIds.has(org.orgId),
  );
  const activeOrganization = organizations.find((org) => org.orgId === organizationId);
  const mapIds = sectionMaps[section];
  return (
    <>
      <PageHeader
        title={pageTitle}
        mapAction={activeOrganization && mapIds.length > 0 ? <FunctionMaps ids={mapIds} /> : null}
        actions={
          <div className="kq-form-field w-full sm:flex sm:w-auto sm:flex-wrap sm:items-center sm:gap-2">
            <label htmlFor="federation-organization" className="text-sm font-medium">
              {t("federation.agreements.organization")}
            </label>
            <NativeSelect
              id="federation-organization"
              className="w-full sm:w-72"
              disabled={!organizations.length || change.isPending || context.isFetching}
              value={activeOrganization?.orgId ?? ""}
              onChange={(event) => {
                if (confirmOrganizationChange(t)) change.mutate(event.target.value);
              }}
            >
              <option value="" disabled>
                {t("federation.agreements.chooseOrganization")}
              </option>
              {organizations.map((org) => (
                <option key={org.orgId} value={org.orgId}>
                  {org.name}
                  {organizations.some(
                    (other) => other.orgId !== org.orgId && other.name === org.name,
                  )
                    ? `, ${org.orgId}`
                    : ""}
                </option>
              ))}
            </NativeSelect>
            {change.isError ? (
              <p role="alert" className="text-sm text-status-failed">
                {t("federation.saveFailed")}
              </p>
            ) : null}
          </div>
        }
      />
      <FederationRefreshNotice query={context} onRetry={() => void context.refetch()} />
      {organizationId && activeOrganization ? (
        <FederationPageTitle value={pageTitle}>
          <FederationDraftGuard key={`${organizationId}:${revision}:${section}`} title={pageTitle}>
            {section === "tasks" ? (
              <FederationTasksPanel
                scope={{ organizationId, authRevision: revision }}
                switching={change.isPending || context.isFetching}
              />
            ) : null}
            {section === "market" ? (
              <FederationMarketPanel
                scope={{ organizationId, authRevision: revision }}
                switching={change.isPending || context.isFetching}
              />
            ) : null}
            {section === "agreements" ? (
              <AgreementPanel
                scope={{ organizationId, authRevision: revision }}
                switching={change.isPending || context.isFetching}
              />
            ) : null}
            {section === "commercial" ? (
              <CommercialPanel
                scope={{ organizationId, authRevision: revision }}
                switching={change.isPending || context.isFetching}
              />
            ) : null}
            {section === "assets" ? (
              <FederationAssetsPanel
                scope={{ organizationId, authRevision: revision }}
                switching={change.isPending || context.isFetching}
              />
            ) : null}
            {section === "delivery" ? (
              <MediaDeliveryPanel
                exportFrom={mediaExport}
                scope={{ organizationId, authRevision: revision }}
                switching={change.isPending || context.isFetching}
              />
            ) : null}
            {section === "cases" ? (
              <FederationEvidencePanel
                scope={{ organizationId, authRevision: revision }}
                switching={change.isPending || context.isFetching}
              />
            ) : null}
            {section === "logistics" ? (
              <MediaLogisticsPanel
                scope={{ organizationId, authRevision: revision }}
                switching={change.isPending || context.isFetching}
              />
            ) : null}
          </FederationDraftGuard>
        </FederationPageTitle>
      ) : (
        <FederationEmpty>
          {context.data.organizations.find((org) => org.orgId === organizationId)?.name}{" "}
          {t(
            !organizations.length
              ? "federation.noMembership"
              : organizationId
                ? "federation.switchMember"
                : "federation.agreements.chooseOrganization",
          )}
        </FederationEmpty>
      )}
    </>
  );
}
