import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useActiveOrganizationId } from "../../lib/active-organization";
import {
  listSandboxMappingReviewQueue,
  reviewSandboxAccountMapping,
} from "../../lib/sandbox-client";
import { RequestReviewQueue } from "../settings/RequestReviewQueue";

interface SandboxMappingReviewPanelProps {
  organizationName?: (organizationId: string) => string;
}

export function SandboxMappingReviewPanel({ organizationName }: SandboxMappingReviewPanelProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const organizationId = useActiveOrganizationId();
  const queueQuery = useQuery({
    queryKey: ["sandbox-account-mapping-review-queue", organizationId],
    queryFn: listSandboxMappingReviewQueue,
    retry: false,
    refetchInterval: 15_000,
    refetchOnWindowFocus: true,
  });
  const rows = queueQuery.data ?? [];

  function refresh() {
    void queueQuery.refetch();
    void queryClient.invalidateQueries({ queryKey: ["cp-operations-attention"] });
    void queryClient.invalidateQueries({ queryKey: ["sandbox-account-mappings"] });
  }

  return (
    <RequestReviewQueue
      key={organizationId ?? "all"}
      title={t("sandbox.accounts.pendingReviews")}
      allowExpiry
      searchPlaceholder={t("sandbox.accounts.reviewSearch")}
      showIdentifiersInList
      loading={queueQuery.isPending}
      failed={queueQuery.isError}
      noteMode="hidden"
      requests={rows.map(({ account, mapping, applicant, canReview }) => {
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
        return {
          id: mapping.id,
          title: account.displayName,
          target: [provider, account.agentId].filter(Boolean).join(" · "),
          requester:
            applicant?.displayName && applicant.email ? `${name} · ${applicant.email}` : name,
          identifiers: [
            `${t("cp.accounts.identity")} · ${identity}`,
            `${t("cp.accounts.queues")} · ${queues}`,
          ],
          createdAt: mapping.requestedAt,
          reason: null,
          reviewBlocked: canReview ? undefined : t("sandbox.accounts.delegationRequired"),
          approvalBlocked:
            account.enabled === false ? t("sandbox.accounts.disabledAccount") : undefined,
        };
      })}
      decide={async (id, decision, _note, expiresAt) => {
        const row = rows.find(({ mapping }) => mapping.id === id);
        if (!row?.canReview) throw new Error(t("settings.review.unavailable"));
        await reviewSandboxAccountMapping(row.mapping, decision, expiresAt);
      }}
      refresh={refresh}
    />
  );
}
