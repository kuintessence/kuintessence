import type { SpackMaterialBinding } from "@kuintessence/shared/browser";
import { useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import {
  getStoredActiveOrganizationId,
  useActiveOrganizationId,
} from "../../lib/active-organization";
import { getAuthState, subscribeAuthState } from "../../lib/auth";
import { isLocalMode } from "../../lib/local-mode";
import { useMeCapabilities } from "../../lib/platform-capabilities";
import { canWriteRecipeRepository } from "../../lib/recipe-repository-access";
import { canManageSpackInstallBinding } from "../../lib/spack-install-binding-access";
import { useMobileMutationBlocked } from "../../lib/use-mobile-mutation-blocked";
import { useOrganizationName } from "../../lib/use-organization-name";
import { MaterialCatalog } from "./MaterialCatalog";
import {
  MaterialManagementCatalog,
  type MaterialManagementFilter,
} from "./MaterialManagementCatalog";
import { MaterialManagementEditors } from "./MaterialManagementEditors";
import { MaterialPackImport } from "./MaterialPackImport";
import { MaterialReleaseLookup } from "./MaterialReleaseLookup";
import { OfflineDeliveryImport } from "./OfflineDeliveryImport";
import { SpackInstallBindingEditor } from "./SpackInstallBindingEditor";
import { SpackOnlineImport } from "./SpackOnlineImport";

function getSessionKey(): string | null {
  const auth = getAuthState();
  if (!auth.isAuthenticated || !auth.email) return null;
  return JSON.stringify([auth.email, auth.revision, auth.role, auth.expiresAt]);
}

export function SpackMaterialsPanel({
  canManage,
  canManageBindings = canManage,
}: {
  canManage: boolean;
  canManageBindings?: boolean;
}) {
  const { t } = useTranslation();
  const mobileReadOnly = useMobileMutationBlocked("/software/spack/material-repositories");
  const sessionKey = useSyncExternalStore(subscribeAuthState, getSessionKey, () => null);
  const organizationId = useActiveOrganizationId();
  const capabilityState = useMeCapabilities(
    (canManage || canManageBindings) && sessionKey !== null && !isLocalMode(),
  );
  const capabilities = capabilityState.status === "ready" ? capabilityState.data : null;
  const scope = JSON.stringify([
    sessionKey,
    organizationId,
    canManage,
    canManageBindings,
    capabilities,
    mobileReadOnly,
  ]);
  const latestScope = useRef(scope);
  latestScope.current = scope;
  const isCurrent = () =>
    getSessionKey() === sessionKey &&
    getStoredActiveOrganizationId() === organizationId &&
    latestScope.current === scope;
  const manageable = (repository: string) =>
    isCurrent() &&
    !isLocalMode() &&
    canWriteRecipeRepository(repository, { canManage, organizationId, capabilities });
  const writable = (repository: string) => manageable(repository) && !mobileReadOnly;
  const canImport =
    writable("public/materials") ||
    (!!organizationId && writable(`org/${organizationId}/materials`));
  const canInspectLifecycle =
    manageable("public/materials") ||
    (!!organizationId && manageable(`org/${organizationId}/materials`));
  const canInspectBindingScope = (bindingScope: string) =>
    isCurrent() &&
    !isLocalMode() &&
    canManageSpackInstallBinding(bindingScope, {
      canManage: canManageBindings,
      organizationId,
      capabilities,
    });
  const canInspectBindings =
    canInspectBindingScope("platform") ||
    (!!organizationId && canInspectBindingScope(organizationId));
  const canWriteBindingScope = (bindingScope: string) =>
    canInspectBindingScope(bindingScope) && !mobileReadOnly;
  return (
    <section
      className="min-w-0 space-y-3 py-4"
      aria-label={t("materials.title")}
      data-testid="spack-materials-panel"
      data-flow-fallback="g19.n2 g19.n3 g19.n4"
      tabIndex={-1}
    >
      <h2 className="text-base font-semibold">{t("materials.title")}</h2>
      {sessionKey === null ? (
        <p className="text-xs text-muted-foreground">{t("materials.signedOut")}</p>
      ) : isLocalMode() ? (
        <p className="text-xs text-muted-foreground">{t("materials.unavailable")}</p>
      ) : (
        <MaterialSession
          key={scope}
          canImport={canImport}
          canInspectLifecycle={canInspectLifecycle}
          canInspectBindings={canInspectBindings}
          writable={writable}
          manageable={manageable}
          isCurrent={isCurrent}
          organizationId={organizationId}
          canInspectBindingScope={canInspectBindingScope}
          canWriteBindingScope={canWriteBindingScope}
        />
      )}
    </section>
  );
}

function MaterialSession({
  canImport,
  canInspectLifecycle,
  canInspectBindings,
  writable,
  manageable,
  isCurrent,
  organizationId,
  canInspectBindingScope,
  canWriteBindingScope,
}: {
  canImport: boolean;
  canInspectLifecycle: boolean;
  canInspectBindings: boolean;
  writable: (repository: string) => boolean;
  manageable: (repository: string) => boolean;
  isCurrent: () => boolean;
  organizationId: string | null;
  canInspectBindingScope: (scope: string) => boolean;
  canWriteBindingScope: (scope: string) => boolean;
}) {
  const organizationName = useOrganizationName(Boolean(organizationId && canInspectBindings));
  const [selection, setSelection] = useState<{
    binding: SpackMaterialBinding;
    revision: number;
    mode: "inspect" | "manage";
  }>();
  const [managementFilter, setManagementFilter] = useState<MaterialManagementFilter>({
    repository: "",
    state: "all",
    limit: 10,
  });
  const [catalogRevision, setCatalogRevision] = useState(0);
  const [detailsStale, setDetailsStale] = useState(false);
  const [selectionLocked, setSelectionLocked] = useState(false);
  const selectionGuard = useRef(false);
  const inspect = (binding: SpackMaterialBinding) => {
    if (isCurrent() && !selectionGuard.current) {
      setDetailsStale(false);
      setSelection((current) => ({
        binding,
        revision: (current?.revision ?? 0) + 1,
        mode: "inspect",
      }));
    }
  };
  const manage = (binding: SpackMaterialBinding) => {
    if (isCurrent() && canInspectLifecycle && !selectionGuard.current) {
      setDetailsStale(true);
      setSelection((current) => ({
        binding,
        revision: (current?.revision ?? 0) + 1,
        mode: "manage",
      }));
    }
  };
  return (
    <>
      <MaterialCatalog
        key={`catalog:${catalogRevision}`}
        isCurrent={isCurrent}
        onInspect={inspect}
        inspectionDisabled={selectionLocked}
      />
      {canInspectLifecycle ? (
        <MaterialManagementCatalog
          key={`management:${catalogRevision}`}
          initialFilter={managementFilter}
          onFilterChange={setManagementFilter}
          isCurrent={isCurrent}
          canInspectRepository={manageable}
          onManage={manage}
          inspectionDisabled={selectionLocked}
        />
      ) : null}
      {canImport && <OfflineDeliveryImport isCurrent={isCurrent} canWriteRepository={writable} />}
      {canImport ? (
        <MaterialPackImport
          canWriteRepository={writable}
          isCurrent={isCurrent}
          onInspect={inspect}
        />
      ) : null}
      {canImport ? (
        <SpackOnlineImport
          kind="material"
          canWriteRepository={writable}
          isCurrent={isCurrent}
          onImported={(result) => {
            if (result.kind === "material") inspect(result.binding);
          }}
        />
      ) : null}
      <MaterialReleaseLookup
        key={`lookup:${selection?.revision ?? "initial"}:${catalogRevision}`}
        initialBinding={
          detailsStale || selection?.mode === "manage" ? undefined : selection?.binding
        }
        isCurrent={isCurrent}
      />
      {canInspectBindings ? (
        <SpackInstallBindingEditor
          organizationName={organizationId ? organizationName(organizationId) : undefined}
          organizationId={organizationId}
          selection={selection?.binding}
          isCurrent={isCurrent}
          canInspectScope={canInspectBindingScope}
          canWriteScope={canWriteBindingScope}
        />
      ) : null}
      {canInspectLifecycle ? (
        <MaterialManagementEditors
          key={`editors:${selection?.revision ?? "initial"}`}
          initialBinding={selection?.binding}
          isCurrent={isCurrent}
          canWriteRepository={writable}
          canInspectRepository={manageable}
          onSelectionLockChange={(locked) => {
            selectionGuard.current = locked;
            setSelectionLocked(locked);
          }}
          onInvalidate={() => {
            if (!isCurrent()) return;
            setDetailsStale(true);
            setCatalogRevision((revision) => revision + 1);
          }}
        />
      ) : null}
    </>
  );
}
