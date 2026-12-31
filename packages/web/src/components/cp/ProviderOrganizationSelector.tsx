import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Building2 } from "lucide-react";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import {
  ACTIVE_ORGANIZATION_STORAGE_KEY,
  getStoredActiveOrganizationId,
  setActiveOrganization,
  useActiveOrganizationId,
} from "../../lib/active-organization";
import { confirmOrganizationChange } from "../../lib/organization-change-guard";
import { refreshOrganizationScope } from "../../lib/organization-query-scope";
import { useOrganizationContext, useOrganizationName } from "../../lib/use-organization-name";
import { toUserFacingError } from "../../lib/user-facing-error";
import { Button } from "../ui/button";
import { ResourceSelectField } from "../ui/resource-select-field";

const CP_ROLES = new Set(["owner", "admin", "operator", "platform_admin", "super_admin"]);
export function ProviderOrganizationSelector({
  publication,
  memberIds,
  disabled = false,
}: {
  memberIds?: readonly string[];
  publication?: {
    organizationId: string | null;
    onChange: (organizationId: string | null) => void;
    allowPlatform?: boolean;
  };
  disabled?: boolean;
} = {}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const activeOrganizationId = useActiveOrganizationId();
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (
        event.storageArea === localStorage &&
        (event.key === ACTIVE_ORGANIZATION_STORAGE_KEY || event.key === null)
      )
        void refreshOrganizationScope(queryClient, getStoredActiveOrganizationId());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [queryClient]);
  const consumer = memberIds !== undefined;
  const context = useOrganizationContext();
  const organizationName = useOrganizationName();
  const update = useMutation({
    mutationFn: setActiveOrganization,
    onSuccess: (_data, organizationId) => refreshOrganizationScope(queryClient, organizationId),
  });
  const organizations = (context.data?.organizations ?? []).filter((item) =>
    memberIds ? memberIds.includes(item.orgId) : CP_ROLES.has(item.role),
  );
  const membershipKey = memberIds?.toSorted().join(",");
  useEffect(() => {
    if (membershipKey) {
      void queryClient.invalidateQueries({ queryKey: ["me", "active-organization"] });
    }
  }, [membershipKey, queryClient]);

  if (context.isLoading) return consumer ? <p role="status">{t("common.loading")}</p> : null;
  if (!context.error && !publication && !consumer && organizations.length === 0) return null;

  if (context.error || (consumer && organizations.length === 0)) {
    return (
      <div
        className="flex max-w-full flex-wrap items-start gap-2 text-xs text-status-failed"
        data-testid="cp-organization-selector-error"
      >
        <Building2 className="h-4 w-4 shrink-0" />
        <span className="min-w-0 break-words">
          {toUserFacingError(context.error, t("cp.organizationSelector.loadFailed"))}
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="cp-organization-selector-retry"
          onClick={() => context.refetch()}
        >
          {t("cp.organizationSelector.retry")}
        </Button>
      </div>
    );
  }

  const requireOrganization = publication && !publication.allowPlatform;
  if (requireOrganization && organizations.length === 0) {
    return (
      <p role="alert" className="text-sm text-status-failed">
        {t("software.manage.noPublishingOrganization")}
      </p>
    );
  }
  const label = consumer
    ? t("workspace.currentOrganization")
    : publication
      ? t("software.manage.publishTo")
      : t("cp.organizationSelector.ariaLabel");
  const emptyOption = consumer
    ? t("workspace.chooseOrganization")
    : requireOrganization
      ? t("software.manage.selectPublishingOrganization")
      : publication?.allowPlatform
        ? t("software.manage.platformScope")
        : t("cp.organizationSelector.allOrganizations");
  return (
    <label className="grid w-full min-w-0 gap-2 text-sm" data-testid="cp-organization-selector">
      {publication || consumer ? (
        <span className="kq-field-label">{label}</span>
      ) : (
        <span className="sr-only">{t("cp.organizationSelector.label")}</span>
      )}
      <ResourceSelectField
        resourceType="organizations"
        required={consumer}
        recent
        expandable
        aria-label={label}
        className="w-full min-w-0"
        disabled={disabled || update.isPending}
        value={(publication ? publication.organizationId : activeOrganizationId) ?? ""}
        onChange={(event) => {
          const organizationId = event.target.value || null;
          if (publication) publication.onChange(organizationId);
          else if (organizationId !== activeOrganizationId && confirmOrganizationChange(t))
            update.mutate(organizationId);
        }}
      >
        <option value="">{emptyOption}</option>
        {organizations.map((organization) => (
          <option key={organization.orgId} value={organization.orgId}>
            {organizationName(organization.orgId)}
          </option>
        ))}
      </ResourceSelectField>
      {update.error ? (
        <span
          className="min-w-0 break-words text-xs text-status-failed"
          data-testid="cp-organization-selector-update-error"
        >
          {toUserFacingError(update.error, t("cp.organizationSelector.updateFailed"))}
        </span>
      ) : null}
    </label>
  );
}
