import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, KeyRound, Loader2, ServerCog, Star } from "lucide-react";
import { useContext, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useActiveOrganizationId } from "../../lib/active-organization";
import { mappingRefreshInterval } from "../../lib/mapping-refresh";
import { PlatformBrandingContext, resolveBrandingForLanguage } from "../../lib/platform-branding";
import { usePlatformCapability } from "../../lib/platform-capabilities";
import {
  listSandboxAccountCandidates,
  listSandboxAccountMappings,
  requestSandboxAccountMapping,
  setDefaultSandboxAccountMapping,
  withdrawSandboxAccountMapping,
} from "../../lib/sandbox-client";
import { useOrganizationName } from "../../lib/use-organization-name";
import { toUserFacingError } from "../../lib/user-facing-error";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { RefreshButton } from "../ui/refresh-button";
import { ResourceSelectField } from "../ui/resource-select-field";

function statusVariant(status: string) {
  if (status === "approved") return "succeeded" as const;
  if (
    status === "rejected" ||
    status === "revoked" ||
    status === "expired" ||
    status === "withdrawn"
  ) {
    return "failed" as const;
  }
  return "pending" as const;
}

export function SandboxAccountMappingsPanel() {
  const { t, i18n } = useTranslation();
  const organizationId = useActiveOrganizationId();
  const { branding } = useContext(PlatformBrandingContext);
  const { support } = resolveBrandingForLanguage(
    branding,
    i18n?.resolvedLanguage ?? i18n?.language ?? "zh",
  );
  const name = useOrganizationName(!!organizationId);
  const providerManagement = usePlatformCapability("workspace.provider.manage");
  const queryClient = useQueryClient();
  const [candidateId, setCandidateId] = useState("");
  const mappingsQuery = useQuery({
    queryKey: ["sandbox-account-mappings"],
    queryFn: listSandboxAccountMappings,
    retry: false,
    refetchInterval: (query) => mappingRefreshInterval(query.state.data),
    refetchOnWindowFocus: true,
  });
  const candidatesQuery = useQuery({
    queryKey: ["sandbox-account-candidates", organizationId],
    queryFn: listSandboxAccountCandidates,
    retry: false,
    refetchInterval: 15_000,
    refetchOnWindowFocus: true,
  });
  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["sandbox-account-mappings"] }),
      queryClient.invalidateQueries({ queryKey: ["sandbox-account-candidates"] }),
      queryClient.invalidateQueries({ queryKey: ["sandbox-account-mapping-review-queue"] }),
    ]);
  };
  const requestInFlight = useRef(false);
  const requestMutation = useMutation({
    mutationFn: requestSandboxAccountMapping,
    onSuccess: () => toast.success(t("sandbox.accounts.requested")),
    onError: (error, accountId) => {
      setCandidateId(accountId);
      toast.error(toUserFacingError(error, t("sandbox.accounts.requestFailed")));
    },
    onSettled: async () => {
      try {
        await refresh();
      } finally {
        requestInFlight.current = false;
      }
    },
  });
  const withdrawMutation = useMutation({
    mutationFn: withdrawSandboxAccountMapping,
    onSuccess: () => toast.success(t("sandbox.accounts.status.withdrawn")),
    onError: (error) => toast.error(toUserFacingError(error, t("sandbox.accounts.withdrawFailed"))),
    onSettled: refresh,
  });
  const defaultMutation = useMutation({
    mutationFn: setDefaultSandboxAccountMapping,
    onSuccess: async () => {
      await refresh();
      toast.success(t("sandbox.accounts.defaultUpdated"));
    },
    onError: (error) => toast.error(toUserFacingError(error, t("sandbox.accounts.defaultFailed"))),
  });
  const mappings = mappingsQuery.data ?? [];
  const activeAccountIds = new Set(
    mappings
      .filter(({ mapping }) => mapping.status === "pending" || mapping.status === "approved")
      .map((row) => row.account.id),
  );
  const allCandidates = candidatesQuery.data ?? [];
  const candidates = allCandidates.filter((candidate) => !activeAccountIds.has(candidate.id));
  const canManageCatalog = providerManagement.allowed;
  const loading = candidatesQuery.isLoading || mappingsQuery.isLoading;
  const loadError = candidatesQuery.error ?? mappingsQuery.error;
  const selectedCandidate = candidates.find((candidate) => candidate.id === candidateId);

  return (
    <Card data-testid="sandbox-account-mappings">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <KeyRound className="h-4 w-4" />
          {t("sandbox.accounts.title")}
          <RefreshButton
            onClick={refresh}
            disabled={candidatesQuery.isFetching || mappingsQuery.isFetching}
          />
        </CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4">
        {loadError ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
            <p className="text-status-failed">
              {toUserFacingError(
                loadError,
                t(
                  candidatesQuery.error
                    ? "sandbox.accounts.candidateLoadFailed"
                    : "sandbox.accounts.mappingLoadFailed",
                ),
              )}
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={refresh}
              disabled={candidatesQuery.isFetching || mappingsQuery.isFetching}
            >
              {t("common.retry")}
            </Button>
          </div>
        ) : loading ? (
          <div role="status" className="flex items-center gap-2 py-3 text-sm text-muted-foreground">
            <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
            {t("sandbox.accounts.loadingCandidates")}
          </div>
        ) : candidates.length > 0 ? (
          <div className="grid gap-2">
            <p className="text-sm text-muted-foreground">{t("sandbox.accounts.subtitle")}</p>
            <div className="grid gap-2 md:grid-cols-[minmax(0,1fr)_auto]">
              <ResourceSelectField
                resourceType="execution-account-mappings"
                recent
                expandable
                value={selectedCandidate?.id ?? ""}
                onChange={(event) => setCandidateId(event.target.value)}
                aria-label={t("sandbox.accounts.candidate")}
                disabled={requestMutation.isPending}
                className="min-w-0"
              >
                <option value="">{t("sandbox.accounts.selectCandidate")}</option>
                {candidates.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.siteName}, {candidate.displayName}, {candidate.schedulerType}
                    {candidate.visibleQueues?.length
                      ? ` · ${candidate.visibleQueues.join(", ")}`
                      : ""}
                  </option>
                ))}
              </ResourceSelectField>
              <Button
                size="sm"
                onClick={() => {
                  if (!selectedCandidate || requestInFlight.current) return;
                  requestInFlight.current = true;
                  setCandidateId("");
                  requestMutation.mutate(selectedCandidate.id);
                }}
                disabled={!selectedCandidate || requestMutation.isPending}
              >
                {t("sandbox.accounts.request")}
              </Button>
            </div>
          </div>
        ) : (
          <div role="status" className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <p className="text-muted-foreground">
              {t(
                allCandidates.length
                  ? "sandbox.accounts.noMoreCandidates"
                  : "sandbox.accounts.noPublishedTitle",
              )}
            </p>
            {organizationId && !allCandidates.length && (
              <p className="text-muted-foreground [overflow-wrap:anywhere]">
                {t("adminAccess.organization")} · {name(organizationId)}
              </p>
            )}
            {!allCandidates.length && (
              <p className="min-w-0 [overflow-wrap:anywhere]">
                {support ? (
                  <>
                    <strong>{t("workspace.support")}</strong> · {support}
                  </>
                ) : (
                  t("sandbox.accounts.findAdmin")
                )}
              </p>
            )}
            {canManageCatalog && (
              <Button asChild variant="outline" size="sm">
                <a href="/cp/accounts" target="_blank" rel="noreferrer">
                  {t("sandbox.accounts.manageCatalog")}
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </Button>
            )}
          </div>
        )}
        {!mappingsQuery.isError && mappings.length > 0 ? (
          <div className="divide-y divide-border border-t border-border" aria-live="polite">
            {mappings.map(({ account, mapping, siteName }) => (
              <div
                key={mapping.id}
                className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    <ServerCog className="h-4 w-4 text-muted-foreground" />
                    <span>{account.displayName}</span>
                    <Badge variant={statusVariant(mapping.status)}>
                      {t(`sandbox.accounts.status.${mapping.status}`)}
                    </Badge>
                    {account.enabled === false && (
                      <Badge variant="failed">{t("sandbox.accounts.unavailable")}</Badge>
                    )}
                    {account.enabled !== false &&
                    mapping.isDefault &&
                    mapping.status === "approved" ? (
                      <Badge variant="brand">
                        <Star className="h-3 w-3" />
                        {t("sandbox.accounts.default")}
                      </Badge>
                    ) : null}
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
                    <span>
                      {siteName ??
                        allCandidates.find((candidate) => candidate.id === account.id)?.siteName ??
                        account.agentId}
                    </span>
                    {account.allowedQueues?.length ? (
                      <span>
                        {t("jobs.queueLabel")} · {account.allowedQueues.join(", ")}
                      </span>
                    ) : null}
                    {mapping.expiresAt &&
                    (mapping.status === "approved" || mapping.status === "expired") ? (
                      <time dateTime={mapping.expiresAt} className="tabular-nums">
                        {t("settings.review.until", {
                          date: new Date(mapping.expiresAt).toLocaleString(i18n?.language, {
                            timeZoneName: "short",
                          }),
                        })}
                      </time>
                    ) : mapping.status === "approved" ? (
                      <span>{t("settings.review.permanent")}</span>
                    ) : null}
                    {mapping.requestedAt ? (
                      <time dateTime={mapping.requestedAt} className="tabular-nums">
                        {t("settings.review.createdAt")} ·{" "}
                        {new Date(mapping.requestedAt).toLocaleString(i18n?.resolvedLanguage, {
                          dateStyle: "medium",
                          timeStyle: "short",
                        })}
                      </time>
                    ) : null}
                  </div>
                </div>
                {mapping.status === "pending" && (
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm text-muted-foreground">
                      {t("sandbox.accounts.awaitNotice")}
                    </p>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={withdrawMutation.isPending}
                      onClick={() => withdrawMutation.mutate(mapping)}
                    >
                      {t("sandbox.accounts.withdraw")}
                    </Button>
                  </div>
                )}
                {mapping.status === "approved" && account.enabled !== false && (
                  <Button asChild variant="outline" size="sm">
                    <a href="/jobs/new">{t("agents.checkPlacement")}</a>
                  </Button>
                )}
                {account.enabled !== false &&
                mapping.status === "approved" &&
                !mapping.isDefault ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => defaultMutation.mutate(mapping.id)}
                    disabled={defaultMutation.isPending}
                  >
                    {t("sandbox.accounts.setDefault")}
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
