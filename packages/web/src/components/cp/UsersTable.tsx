import { useQueryClient } from "@tanstack/react-query";
import { KeyRound } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useActiveOrganizationId } from "../../lib/active-organization";
import { useCpUsers } from "../../lib/use-cp-users";
import { useOrganizationName } from "../../lib/use-organization-name";
import { toUserFacingError } from "../../lib/user-facing-error";
import { FunctionMaps } from "../function-maps/FunctionMaps";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { PageHeader } from "../ui/page";
import { PaginationControls } from "../ui/pagination-controls";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";

export function UsersTable() {
  const { t } = useTranslation();
  const [searchInput, setSearchInput] = useState("");
  const search = searchInput.trim();
  const activeOrganizationId = useActiveOrganizationId();
  const [pagination, setPagination] = useState({ organizationId: activeOrganizationId, page: 0 });
  if (pagination.organizationId !== activeOrganizationId) {
    setPagination({ organizationId: activeOrganizationId, page: 0 });
  }
  const page = pagination.organizationId === activeOrganizationId ? pagination.page : 0;
  const setPage = (next: number) =>
    setPagination({ organizationId: activeOrganizationId, page: next });
  const [showLegacy, setShowLegacy] = useState(false);
  const organizationName = useOrganizationName(activeOrganizationId !== null);
  const [isOffline, setIsOffline] = useState(
    () => typeof navigator !== "undefined" && !navigator.onLine,
  );
  const queryClient = useQueryClient();
  const q = useCpUsers({ search: search || undefined, limit: 50, offset: page * 50 });

  const loadError = q.error as Error | null;
  const canShowMembers = activeOrganizationId !== null && !isOffline && !loadError;
  const items = canShowMembers ? (q.data?.items ?? []) : [];
  const total = canShowMembers ? (q.data?.total ?? 0) : 0;

  useEffect(() => {
    if (!canShowMembers || !q.data || q.isFetching || page === 0 || page * 50 < total) return;
    const lastPage = Math.max(0, Math.ceil(total / 50) - 1);
    void queryClient.invalidateQueries({
      queryKey: ["cp", "users", activeOrganizationId, search],
      refetchType: "none",
    });
    setPagination({ organizationId: activeOrganizationId, page: lastPage });
    if (document.activeElement === document.body)
      document.getElementById("cp-users-search")?.focus();
  }, [
    activeOrganizationId,
    canShowMembers,
    page,
    q.data,
    q.isFetching,
    queryClient,
    search,
    total,
  ]);

  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  return (
    <div className="space-y-5" data-testid="cp-users-table">
      <PageHeader
        title={t("cp.users.title")}
        mapAction={<FunctionMaps ids={["G07"]} />}
        meta={
          activeOrganizationId ? (
            <span
              className="break-words text-sm text-muted-foreground"
              title={activeOrganizationId}
              data-testid="cp-users-org"
            >
              {t("cp.users.currentOrganization", {
                organizationId: organizationName(activeOrganizationId),
              })}
            </span>
          ) : null
        }
        actions={
          <Button asChild variant="outline" className="max-sm:min-h-11">
            <a href="/cp/accounts">
              <KeyRound className="h-4 w-4" />
              {t("cp.users.manageAccounts")}
            </a>
          </Button>
        }
      />

      {showLegacy ? (
        <div className=" border-border p-3 text-sm" data-testid="cp-users-readonly-notice">
          <p className="font-medium">{t("cp.users.readonly.title")}</p>
          <p className="mt-1 text-muted-foreground">{t("cp.users.readonly.description")}</p>
        </div>
      ) : null}

      <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
        <label
          className="grid min-w-0 max-w-sm flex-[1_1_18rem] gap-1.5 text-sm font-medium"
          htmlFor="cp-users-search"
        >
          {t("cp.users.searchLabel")}
          <Input
            id="cp-users-search"
            disabled={!activeOrganizationId}
            aria-describedby={activeOrganizationId ? undefined : "cp-users-scope-hint"}
            placeholder={t("cp.users.searchPlaceholder")}
            type="search"
            value={searchInput}
            onChange={(e) => {
              setSearchInput(e.target.value);
              setPage(0);
            }}
            className="max-sm:min-h-11"
            data-testid="cp-users-search"
          />
        </label>

        <label className="flex min-h-9 items-center gap-2 text-sm text-muted-foreground max-sm:min-h-11">
          <input
            type="checkbox"
            checked={showLegacy}
            onChange={(event) => setShowLegacy(event.target.checked)}
          />
          {t("cp.users.showLegacy")}
        </label>
        <span
          className="ml-auto flex min-h-9 items-center text-sm text-muted-foreground tabular-nums max-sm:min-h-11"
          data-testid="cp-users-count"
        >
          {t("cp.users.countHint", {
            visible: canShowMembers && q.data ? items.length : "—",
            total: canShowMembers && q.data ? total : "—",
          })}
        </span>
      </div>

      {activeOrganizationId === null ? (
        <div
          className=" p-4 text-sm text-muted-foreground"
          id="cp-users-scope-hint"
          data-testid="cp-users-organization-required"
        >
          {t("cp.users.organizationRequired")}
        </div>
      ) : isOffline ? (
        <div className=" p-3 text-sm" data-testid="cp-users-offline" role="alert">
          {t("cp.users.offline")}
        </div>
      ) : loadError ? (
        <div className=" p-3 text-sm" data-testid="cp-users-error" role="alert">
          <p>{toUserFacingError(loadError, t("cp.users.loadFailed"))}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-3 min-h-11"
            onClick={() => void q.refetch()}
          >
            {t("cp.users.retryRead")}
          </Button>
        </div>
      ) : null}

      {activeOrganizationId === null || isOffline || loadError ? null : q.isLoading ? (
        <div
          className="text-sm text-muted-foreground"
          data-testid="cp-users-loading"
          aria-live="polite"
        >
          {t("cp.users.loading")}
        </div>
      ) : items.length === 0 ? (
        <div
          className="flex h-32 items-center justify-center border-border text-sm text-muted-foreground"
          data-testid="cp-users-empty"
        >
          <div className="space-y-3 text-center">
            <p>{search ? t("cp.users.noSearchResults") : t("cp.users.empty")}</p>
            {search ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-11"
                onClick={() => {
                  setSearchInput("");
                  setPage(0);
                  document.getElementById("cp-users-search")?.focus();
                }}
              >
                {t("cp.users.clearSearch")}
              </Button>
            ) : null}
          </div>
        </div>
      ) : (
        <div
          className=" border-border sm:overflow-x-auto sm:overscroll-x-contain"
          data-testid="cp-users-table-scroll"
        >
          <Table className="w-full text-sm">
            <TableHeader className="sr-only text-left text-xs uppercase tracking-wide text-muted-foreground xl:not-sr-only xl:table-header-group">
              <TableRow>
                <TableHead className="px-3 py-2 font-medium">{t("cp.users.col.email")}</TableHead>
                <TableHead className="px-3 py-2 font-medium">{t("cp.users.col.role")}</TableHead>
                {showLegacy ? (
                  <>
                    <TableHead className="px-3 py-2 font-medium">
                      {t("cp.users.col.suspended")}
                    </TableHead>
                    <TableHead className="px-3 py-2 font-medium">
                      {t("cp.users.col.quota")}
                    </TableHead>
                  </>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody className="block divide-y divide-border xl:table-row-group xl:divide-y-0">
              {items.map((u) => (
                <TableRow
                  key={u.id}
                  data-testid={`cp-users-row-${u.id}`}
                  className="grid grid-cols-2 gap-x-3 gap-y-2 py-3 max-xl:[&>td]:p-0 xl:table-row xl:border-border xl:p-0"
                >
                  <TableCell className="col-span-2 min-w-0 break-all font-medium xl:table-cell xl:px-3 xl:py-2 xl:font-normal">
                    {u.displayName || u.email}
                    {u.displayName ? (
                      <span className="mt-1 block text-xs font-normal text-muted-foreground">
                        {u.email}
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell className="col-span-2 min-w-0 [overflow-wrap:anywhere] xl:table-cell xl:px-3 xl:py-2 xl:text-muted-foreground">
                    <span className="mr-2 text-xs text-muted-foreground xl:hidden">
                      {t("cp.users.col.role")}
                    </span>
                    {t(`cp.users.roles.${u.role}`, { defaultValue: u.role })}
                  </TableCell>
                  {showLegacy ? (
                    <>
                      <TableCell className="xl:table-cell xl:px-3 xl:py-2">
                        <span className="mr-2 text-xs text-muted-foreground xl:hidden">
                          {t("cp.users.col.suspended")}
                        </span>
                        <Badge
                          variant={
                            u.suspended === true
                              ? "failed"
                              : u.suspended === false
                                ? "outline"
                                : "default"
                          }
                          className="whitespace-normal"
                        >
                          {u.suspended === true
                            ? t("cp.users.historyMarked")
                            : u.suspended === false
                              ? t("cp.users.historyNotMarked")
                              : t("cp.users.historyUnknown")}
                        </Badge>
                      </TableCell>
                      <TableCell className="font-mono text-xs tabular-nums xl:table-cell xl:px-3 xl:py-2 xl:text-left">
                        <span className="mr-2 font-sans text-muted-foreground xl:hidden">
                          {t("cp.users.col.quota")}
                        </span>
                        {typeof u.quota === "number"
                          ? u.quota === 0
                            ? t("cp.users.historyQuotaZero")
                            : u.quota
                          : t("cp.users.notProvided")}
                      </TableCell>
                    </>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {canShowMembers && total > 50 ? (
        <PaginationControls
          role="navigation"
          aria-label={t("cp.users.pagination")}
          previous={{
            disabled: page === 0 || q.isFetching,
            onClick: () => setPage(page - 1),
            children: t("cp.users.previousPage"),
          }}
          next={{
            disabled: (page + 1) * 50 >= total || q.isFetching,
            onClick: () => setPage(page + 1),
            children: t("cp.users.nextPage"),
          }}
        >
          <span className="text-sm">
            {t("cp.users.page", { page: page + 1, pages: Math.ceil(total / 50) })}
          </span>
        </PaginationControls>
      ) : null}
    </div>
  );
}
