import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useActiveOrganizationId } from "../../lib/active-organization";
import { getAuthState } from "../../lib/auth";
import { mappingRefreshInterval } from "../../lib/mapping-refresh";
import {
  listSandboxMappingReviewQueue,
  reviewSandboxAccountMapping,
} from "../../lib/sandbox-client";
import { RequestReviewQueue } from "../settings/RequestReviewQueue";

interface SandboxMappingReviewPanelProps {
  organizationName?: (organizationId: string) => string;
}

export function SandboxMappingReviewPanel({ organizationName }: SandboxMappingReviewPanelProps) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const organizationId = useActiveOrganizationId();
  const queueQuery = useQuery({
    queryKey: ["sandbox-account-mapping-review-queue", organizationId],
    queryFn: () => listSandboxMappingReviewQueue("all"),
    retry: false,
    refetchInterval: (query) => mappingRefreshInterval(query.state.data),
    refetchOnWindowFocus: true,
  });
  const rows = queueQuery.data ?? [];
  const reviewerEmail = getAuthState().email?.toLowerCase();

  function refresh() {
    const refreshed = queueQuery.refetch();
    void queryClient.invalidateQueries({ queryKey: ["cp-operations-attention"] });
    void queryClient.invalidateQueries({ queryKey: ["sandbox-account-mappings"] });
    return refreshed;
  }

  return (
    <RequestReviewQueue
      key={organizationId ?? "all"}
      title={t("sandbox.accounts.reviewRecords")}
      statusLabels={Object.fromEntries(
        ["pending", "approved", "rejected", "revoked", "expired", "withdrawn"].map((status) => [
          status,
          t(`sandbox.accounts.status.${status}`),
        ]),
      )}
      allowExpiry
      searchPlaceholder={t("sandbox.accounts.reviewSearch")}
      showIdentifiersInList
      loading={queueQuery.isPending}
      failed={queueQuery.isError}
      noteMode="hidden"
      requests={rows.map(({ account, mapping, applicant, canReview, canRevoke, siteName }) => {
        const name = applicant?.displayName || applicant?.email || mapping.userId;
        const provider = organizationName?.(account.providerOrgId) ?? account.providerOrgId;
        const identity =
          account.backendType === "unix"
            ? `${account.username ?? "—"} (UID ${account.uid ?? "—"}, GID ${account.gid ?? "—"})`
            : `${account.namespace ?? "—"}/${account.serviceAccount ?? "—"}`;
        const queues =
          account.backendType === "unix"
            ? account.allowedQueues?.join(", ") || t("cp.accounts.noQueues")
            : t("cp.accounts.queuesNotApplicable");
        const requester =
          applicant?.displayName && applicant.email ? `${name} · ${applicant.email}` : name;
        let decidedAtLabel: string | undefined;
        if (mapping.status === "withdrawn") {
          decidedAtLabel = t("settings.review.withdrawnAt");
        } else if (mapping.status === "revoked") {
          decidedAtLabel = t("settings.review.revokedAt");
        }
        const reviewerLabel =
          mapping.status === "revoked"
            ? t("settings.review.revokerId")
            : t("settings.review.reviewerId");
        return {
          id: mapping.id,
          title: account.displayName,
          status: mapping.status,
          decidedAt: mapping.revokedAt ?? mapping.reviewedAt,
          decidedAtLabel,
          target: [provider, siteName, account.agentId].filter(Boolean).join(" · "),
          requester,
          revocation:
            canRevoke && mapping.status === "approved"
              ? {
                  label: t("sandbox.accounts.revoke"),
                  confirmation: t("sandbox.accounts.revokeConfirm", {
                    requester,
                    account: account.displayName,
                    cluster: siteName ?? account.agentId,
                  }),
                  success: t("sandbox.accounts.revoked", {
                    requester,
                    account: account.displayName,
                  }),
                  execute: () => reviewSandboxAccountMapping(mapping, "revoked"),
                }
              : undefined,
          identifiers: [
            ...(mapping.status === "pending" &&
            reviewerEmail &&
            applicant?.email?.toLowerCase() === reviewerEmail
              ? [t("sandbox.accounts.ownRequest")]
              : []),
            `${t("cp.accounts.identity")} · ${identity}`,
            `${t("cp.accounts.queues")} · ${queues}`,
            ...(mapping.reviewedBy ? [`${reviewerLabel} · ${mapping.reviewedBy}`] : []),
            ...(mapping.status === "approved" || mapping.status === "expired"
              ? [
                  mapping.expiresAt
                    ? t("sandbox.accounts.validUntil", {
                        time: new Date(mapping.expiresAt).toLocaleString(i18n?.language, {
                          dateStyle: "medium",
                          timeStyle: "long",
                        }),
                      })
                    : t("settings.review.permanent"),
                ]
              : []),
          ],
          createdAt: mapping.requestedAt,
          reason: null,
          reviewBlocked:
            mapping.status !== "pending" || canReview
              ? undefined
              : t("sandbox.accounts.delegationRequired"),
          approvalBlocked:
            account.enabled === false
              ? t(
                  mapping.status === "pending"
                    ? "sandbox.accounts.disabledAccount"
                    : "sandbox.accounts.unavailable",
                )
              : undefined,
        };
      })}
      decide={async (id, decision, _note, expiresAt) => {
        const row = rows.find(({ mapping }) => mapping.id === id);
        if (!row?.canReview || row.mapping.status !== "pending")
          throw new Error(t("settings.review.unavailable"));
        await reviewSandboxAccountMapping(row.mapping, decision, expiresAt);
      }}
      refresh={refresh}
    />
  );
}
