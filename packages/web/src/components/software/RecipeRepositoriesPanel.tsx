import type { MeCapabilities, RecipeRepository } from "@kuintessence/shared/browser";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Eye, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import {
  getStoredActiveOrganizationId,
  useActiveOrganizationId,
} from "../../lib/active-organization";
import { getAuthState, subscribeAuthState } from "../../lib/auth";
import { isLocalMode } from "../../lib/local-mode";
import { useMeCapabilities } from "../../lib/platform-capabilities";
import { listRecipeRepositories } from "../../lib/recipe-repositories-client";
import { canWriteRecipeRepository } from "../../lib/recipe-repository-access";
import { useMobileMutationBlocked } from "../../lib/use-mobile-mutation-blocked";
import { toUserFacingError } from "../../lib/user-facing-error";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { EmptyState, ErrorState, LoadingState } from "../ui/content-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { RecipeBundleImport } from "./RecipeBundleImport";
import { RecipeRepositoryDetail } from "./RecipeRepositoryDetail";
import { SpackOnlineImport } from "./SpackOnlineImport";

const KEY = ["spack-recipe-repositories"] as const;

function getRecipeSessionKey(): string | null {
  const auth = getAuthState();
  if (!auth.isAuthenticated || !auth.email) return null;
  return JSON.stringify([auth.email, auth.revision, auth.role, auth.expiresAt]);
}

export function RecipeRepositoriesPanel({
  canManage,
  mapAction,
}: {
  canManage: boolean;
  mapAction?: React.ReactNode;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const mobileReadOnly = useMobileMutationBlocked("/software/spack/recipe-repositories");
  const sessionKey = useSyncExternalStore(subscribeAuthState, getRecipeSessionKey, () => null);
  const organizationId = useActiveOrganizationId();
  const capabilityState = useMeCapabilities(canManage && sessionKey !== null && !isLocalMode());
  const capabilities = capabilityState.status === "ready" ? capabilityState.data : null;
  const accessKey = JSON.stringify([canManage, capabilities, mobileReadOnly]);
  const scope = JSON.stringify([sessionKey, accessKey, organizationId]);
  const latestScope = useRef(scope);
  latestScope.current = scope;
  const isCurrent = () =>
    latestScope.current === scope &&
    getRecipeSessionKey() === sessionKey &&
    getStoredActiveOrganizationId() === organizationId;
  useEffect(() => {
    if (sessionKey === null) client.removeQueries({ queryKey: KEY });
    return () => {
      if (sessionKey !== null) {
        client.removeQueries({ queryKey: [...KEY, sessionKey, accessKey] });
      }
    };
  }, [client, sessionKey, accessKey]);
  if (sessionKey === null) {
    return (
      <section className="space-y-2 py-4" data-testid="recipe-repositories-panel">
        <h2 className="text-base font-semibold">{t("recipes.title")}</h2>
        <p className="text-xs text-muted-foreground">{t("recipes.signedOut")}</p>
      </section>
    );
  }
  return (
    <RepositoryPanel
      key={scope}
      mapAction={mapAction}
      sessionKey={sessionKey}
      accessKey={accessKey}
      organizationId={organizationId}
      canManage={canManage && !mobileReadOnly}
      capabilities={capabilities}
      isCurrent={isCurrent}
    />
  );
}

function RepositoryPanel({
  mapAction,
  sessionKey,
  accessKey,
  organizationId,
  canManage,
  capabilities,
  isCurrent,
}: {
  mapAction?: React.ReactNode;
  sessionKey: string;
  accessKey: string;
  organizationId: string | null;
  canManage: boolean;
  capabilities: MeCapabilities | null;
  isCurrent: () => boolean;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const currentSession = () => mounted.current && isCurrent();
  const scopeKey = [...KEY, sessionKey, accessKey, organizationId];
  const listKey = [...scopeKey, "list"];
  const repositories = useQuery({
    queryKey: listKey,
    queryFn: listRecipeRepositories,
    retry: false,
  });
  const namespaceWrite = (name: string) =>
    currentSession() && canWriteRecipeRepository(name, { canManage, organizationId, capabilities });
  function canWriteRepository(name: string, detail?: RecipeRepository) {
    const view = detail ?? repositories.data?.find((row) => row.repository === name);
    if (view?.migrated) return false;
    return (
      namespaceWrite(name) ||
      Boolean(
        currentSession() &&
          canManage &&
          capabilities?.capabilities.includes("software.publish") &&
          view?.delegatedWrite,
      )
    );
  }
  const writableOrganizationId =
    organizationId && namespaceWrite(`org/${organizationId}/recipes`) ? organizationId : null;
  const canImportByNamespace = Boolean(writableOrganizationId) || namespaceWrite("public/recipes");
  const canImport =
    canImportByNamespace ||
    repositories.data?.some((row) => canWriteRepository(row.repository, row));
  function refresh() {
    if (currentSession()) void client.invalidateQueries({ queryKey: scopeKey });
  }
  async function updateRepository(repository: RecipeRepository) {
    if (!currentSession()) return;
    await Promise.all([
      client.cancelQueries({ queryKey: listKey }),
      client.cancelQueries({ queryKey: [...scopeKey, repository.id] }),
    ]);
    // Auth can change while canceled reads settle; never restore an old session's cache.
    if (!currentSession()) return;
    client.setQueryData<RecipeRepository[]>(listKey, (current) => {
      const rows = current ?? [];
      return rows.some((row) => row.id === repository.id)
        ? rows.map((row) => (row.id === repository.id ? repository : row))
        : [...rows, repository];
    });
    client.setQueryData([...scopeKey, repository.id], repository);
  }
  return (
    <section
      aria-label={t("recipes.title")}
      className="min-w-0 space-y-3 py-4"
      data-testid="recipe-repositories-panel"
      data-flow-target="g19.n1"
      tabIndex={-1}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <h2 className="text-base font-semibold">{t("recipes.title")}</h2>
          {mapAction}
        </div>
        <Button
          size="icon"
          variant="ghost"
          title={t("recipes.refresh")}
          aria-label={t("recipes.refresh")}
          disabled={repositories.isFetching}
          onClick={refresh}
        >
          <RefreshCw />
        </Button>
      </div>
      <div className="flex flex-wrap gap-2">
        {["validationMode", "concretizationStatus"].map((key) => (
          <Badge key={key} variant="outline">
            {t(`recipes.${key}`)}
          </Badge>
        ))}
      </div>
      {canImport ? (
        <RecipeBundleImport
          organizationId={writableOrganizationId}
          canWriteRepository={canWriteRepository}
          onImported={updateRepository}
        />
      ) : null}
      {canImportByNamespace && !isLocalMode() ? (
        <SpackOnlineImport
          kind="recipe"
          canWriteRepository={(name) => namespaceWrite(name) && canWriteRepository(name)}
          isCurrent={currentSession}
          onImported={async (result) => {
            if (result.kind !== "recipe" || !currentSession()) return;
            await updateRepository(result.repository);
            if (currentSession()) setSelectedId(result.repository.id);
          }}
        />
      ) : null}
      {repositories.isPending ? (
        <LoadingState>{t("recipes.loading")}</LoadingState>
      ) : repositories.error ? (
        <ErrorState>{toUserFacingError(repositories.error, t("recipes.loadFailed"))}</ErrorState>
      ) : repositories.data?.length === 0 ? (
        <EmptyState title={t("recipes.empty")} />
      ) : (
        <div className="max-h-[28rem] overflow-auto">
          <Table className="w-full text-left text-xs" aria-label={t("recipes.title")}>
            <TableHeader className="sticky top-0 z-10 border-b border-border bg-card text-muted-foreground">
              <TableRow>
                {["repository", "activeCommit", "snapshots", "actions"].map((key) => (
                  <TableHead key={key} className="p-2 font-medium">
                    {t(`recipes.${key}`)}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {repositories.data?.map((repository) => (
                <TableRow key={repository.id} className="border-b border-border">
                  <TableCell className="break-all p-2 font-mono">
                    {repository.repository}
                    {!canWriteRepository(repository.repository, repository) ? (
                      <Badge className="ml-2 font-sans" variant="outline">
                        {t(repository.migrated ? "recipes.migrated" : "recipes.readOnly")}
                      </Badge>
                    ) : null}
                  </TableCell>
                  <TableCell className="break-all p-2 font-mono">
                    {repository.activeCommit ?? t("recipes.inactive")}
                  </TableCell>
                  <TableCell className="p-2">{repository.snapshots.length}</TableCell>
                  <TableCell className="p-2">
                    <Button
                      size="icon"
                      variant="ghost"
                      title={t("recipes.inspect", { repository: repository.repository })}
                      aria-label={t("recipes.inspect", { repository: repository.repository })}
                      aria-pressed={selectedId === repository.id}
                      onClick={() => setSelectedId(repository.id)}
                    >
                      <Eye />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {selectedId && !repositories.error ? (
        <RecipeRepositoryDetail
          key={selectedId}
          id={selectedId}
          queryKey={[...scopeKey, selectedId]}
          canWriteRepository={canWriteRepository}
          namespaceWrite={namespaceWrite}
          onUpdated={updateRepository}
          onRefresh={refresh}
        />
      ) : null}
    </section>
  );
}
