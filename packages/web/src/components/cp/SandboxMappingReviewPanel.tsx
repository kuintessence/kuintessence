import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useActiveOrganizationId } from "../../lib/active-organization";
import {
  listSandboxMappingReviewQueue,
  reviewSandboxAccountMapping,
} from "../../lib/sandbox-client";
import { RequestReviewQueue } from "../settings/RequestReviewQueue";

export function SandboxMappingReviewPanel() {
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
      title={t("sandbox.accounts.reviewTitle")}
      loading={queueQuery.isPending}
      failed={queueQuery.isError}
      noteMode="hidden"
      requests={rows.map(({ account, mapping, applicant, canReview }) => {
        const name = applicant?.displayName || applicant?.email || mapping.userId;
        const identity =
          account.backendType === "unix"
            ? account.username
            : [account.namespace, account.serviceAccount].filter(Boolean).join("/");
        return {
          id: mapping.id,
          title: account.displayName,
          target: [account.agentId, identity || account.backendType].join(" · "),
          requester:
            applicant?.displayName && applicant.email ? `${name} · ${applicant.email}` : name,
          identifiers: account.allowedQueues ?? [],
          createdAt: mapping.requestedAt,
          reason: null,
          reviewBlocked: canReview ? undefined : t("sandbox.accounts.delegationRequired"),
          approvalBlocked:
            account.enabled === false ? t("sandbox.accounts.disabledAccount") : undefined,
        };
      })}
      decide={async (id, decision) => {
        const row = rows.find(({ mapping }) => mapping.id === id);
        if (!row?.canReview) throw new Error(t("settings.review.unavailable"));
        await reviewSandboxAccountMapping(row.mapping, decision);
      }}
      refresh={refresh}
    />
  );
}
