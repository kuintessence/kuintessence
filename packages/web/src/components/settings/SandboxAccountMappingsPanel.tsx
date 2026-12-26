import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, KeyRound, Loader2, ServerCog, Star } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { usePlatformCapability } from "../../lib/platform-capabilities";
import {
  listSandboxAccountCandidates,
  listSandboxAccountMappings,
  requestSandboxAccountMapping,
  setDefaultSandboxAccountMapping,
} from "../../lib/sandbox-client";
import { toUserFacingError } from "../../lib/user-facing-error";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { ResourceSelectField } from "../ui/resource-select-field";

function statusVariant(status: string) {
  if (status === "approved") return "succeeded" as const;
  if (status === "rejected" || status === "revoked" || status === "expired") {
    return "failed" as const;
  }
  return "pending" as const;
}

export function SandboxAccountMappingsPanel() {
  const { t, i18n } = useTranslation();
  const providerManagement = usePlatformCapability("workspace.provider.manage");
  const queryClient = useQueryClient();
  const [candidateId, setCandidateId] = useState("");
  const mappingsQuery = useQuery({
    queryKey: ["sandbox-account-mappings"],
    queryFn: listSandboxAccountMappings,
    retry: false,
    refetchInterval: 15_000,
    refetchOnWindowFocus: true,
  });
  const candidatesQuery = useQuery({
    queryKey: ["sandbox-account-candidates"],
    queryFn: listSandboxAccountCandidates,
    retry: false,
    refetchInterval: 15_000,
    refetchOnWindowFocus: true,
  });
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["sandbox-account-mappings"] });
    void queryClient.invalidateQueries({ queryKey: ["sandbox-account-candidates"] });
  };
  const requestMutation = useMutation({
    mutationFn: requestSandboxAccountMapping,
    onSuccess: () => {
      setCandidateId("");
      toast.success(t("sandbox.accounts.requested"));
    },
    onError: (error) => toast.error(toUserFacingError(error, t("sandbox.accounts.requestFailed"))),
    onSettled: refresh,
  });
  const defaultMutation = useMutation({
    mutationFn: setDefaultSandboxAccountMapping,
    onSuccess: () => {
      refresh();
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
  const candidateUnavailable =
    candidatesQuery.isLoading ||
    candidatesQuery.isError ||
    mappingsQuery.isLoading ||
    mappingsQuery.isError;
  const selectedCandidate = candidates.find((candidate) => candidate.id === candidateId);

  return (
    <Card data-testid="sandbox-account-mappings">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <KeyRound className="h-4 w-4" />
          {t("sandbox.accounts.title")}
        </CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4">
        {candidates.length > 0 ? (
          <p className="text-sm text-muted-foreground">{t("sandbox.accounts.subtitle")}</p>
        ) : null}
        <div className="grid gap-2 md:grid-cols-[minmax(0,1fr)_auto]">
          <ResourceSelectField
            resourceType="execution-account-mappings"
            recent
            expandable
            value={selectedCandidate?.id ?? ""}
            onChange={(event) => setCandidateId(event.target.value)}
            aria-label={t("sandbox.accounts.candidate")}
            disabled={candidateUnavailable || candidates.length === 0}
            className="min-w-0"
          >
            <option value="">
              {t(
                !candidateUnavailable && candidates.length === 0
                  ? "sandbox.accounts.noMoreCandidates"
                  : "sandbox.accounts.selectCandidate",
              )}
            </option>
            {candidates.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.siteName}, {candidate.displayName}, {candidate.schedulerType}
              </option>
            ))}
          </ResourceSelectField>
          <Button
            size="sm"
            onClick={() => selectedCandidate && requestMutation.mutate(selectedCandidate.id)}
            disabled={candidateUnavailable || !selectedCandidate || requestMutation.isPending}
          >
            {t("sandbox.accounts.request")}
          </Button>
        </div>
        {candidatesQuery.isLoading ? (
          <div className="flex items-center gap-2 p-3 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            {t("sandbox.accounts.loadingCandidates")}
          </div>
        ) : candidatesQuery.error instanceof Error ? (
          <div className=" p-3 text-sm text-[var(--status-failed)]">
            {toUserFacingError(candidatesQuery.error, t("sandbox.accounts.candidateLoadFailed"))}
          </div>
        ) : allCandidates.length === 0 &&
          !candidateUnavailable &&
          (mappings.length === 0 || canManageCatalog) ? (
          <div className="flex flex-col gap-3 py-4 text-sm sm:flex-row sm:items-center sm:justify-between">
            <div className="font-medium">{t("sandbox.accounts.noPublishedTitle")}</div>
            {canManageCatalog ? (
              <Button asChild variant="outline" size="sm" className="shrink-0">
                <a href="/cp/accounts" target="_blank" rel="noreferrer">
                  {t("sandbox.accounts.manageCatalog")}
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </Button>
            ) : null}
          </div>
        ) : null}
        {mappingsQuery.error instanceof Error ? (
          <div className="text-sm text-[var(--status-failed)]">
            {toUserFacingError(mappingsQuery.error, t("sandbox.accounts.mappingLoadFailed"))}
          </div>
        ) : mappingsQuery.isLoading ? (
          <div className="text-sm text-muted-foreground">{t("common.loading")}</div>
        ) : mappings.length > 0 ? (
          <div className="divide-y divide-border border-t border-border" aria-live="polite">
            {mappings.map(({ account, mapping }) => (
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
                    {mapping.isDefault && mapping.status === "approved" ? (
                      <Badge variant="brand">
                        <Star className="h-3 w-3" />
                        {t("sandbox.accounts.default")}
                      </Badge>
                    ) : null}
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
                    <span>
                      {allCandidates.find((candidate) => candidate.id === account.id)?.siteName ??
                        account.agentId}
                    </span>
                    {account.allowedQueues?.length ? (
                      <span>
                        {t("jobs.queueLabel")} · {account.allowedQueues.join(", ")}
                      </span>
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
                {mapping.status === "approved" && !mapping.isDefault ? (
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
