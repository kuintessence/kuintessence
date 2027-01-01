import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { getAuthState } from "../../lib/auth";
import { dataMarketClient } from "../../lib/data-market-client";
import { useMobileMutationBlocked } from "../../lib/use-mobile-mutation-blocked";
import { RequestReviewQueue } from "./RequestReviewQueue";

export function DataReviewQueues() {
  const { t } = useTranslation();
  const { revision } = getAuthState();
  const readOnly = useMobileMutationBlocked("/admin/data-market");
  const owners = useQuery({
    queryKey: ["data-market", "review-owners", revision],
    queryFn: dataMarketClient.pendingOwnerRequests,
    refetchInterval: 15_000,
    retry: false,
  });
  return (
    <>
      <RequestReviewQueue
        title={t("dataMarket.ownerReviews")}
        readOnly={readOnly}
        loading={owners.isPending}
        failed={owners.isError}
        allowExpiry
        noteVisibility={t("dataMarket.internalReview")}
        applicantFeedbackLabel={t("dataMarket.applicantFeedback")}
        requests={(owners.data ?? []).map((row) => ({
          id: row.id,
          title: row.assetName,
          requester: row.requesterEmail,
          target: t("dataMarket.ownerUse"),
          identifiers: [row.assetId, row.requesterUserId],
          reason: row.reason,
          createdAt: row.createdAt,
        }))}
        refresh={owners.refetch}
        decide={(id, decision, note, expiry, feedback) =>
          dataMarketClient.reviewData(
            "owner-entitlement-requests",
            id,
            decision,
            note,
            expiry,
            feedback,
          )
        }
      />
      <PublicDatasetReviewQueue />
    </>
  );
}

export function PublicDatasetReviewQueue() {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const { revision } = getAuthState();
  const readOnly = useMobileMutationBlocked("/admin/data-market");
  const publications = useQuery({
    queryKey: ["data-market", "review-publications", revision],
    queryFn: dataMarketClient.pendingPublicAssets,
    refetchInterval: 15_000,
    retry: false,
  });
  return (
    <div data-flow-target="g09.n4" tabIndex={-1}>
      <RequestReviewQueue
        title={t("dataMarket.publicReviews")}
        readOnly={readOnly}
        loading={publications.isPending}
        failed={publications.isError}
        noteVisibility={t("dataMarket.internalReview")}
        applicantFeedbackLabel={t("dataMarket.providerFeedback")}
        requests={(publications.data ?? []).map((asset) => ({
          id: asset.id,
          title: asset.name,
          requester: asset.providerOrgId ?? asset.ownerUserId ?? asset.id,
          target: t("dataMarket.publicAccess", {
            mode: t(`dataMarket.accessLabels.${asset.accessMode}`),
            sensitivity: t(`dataMarket.sensitivity.${asset.sensitivity}`),
          }),
          identifiers: [asset.id, ...asset.tags],
          reason: asset.description,
          createdAt: asset.updatedAt,
        }))}
        refresh={publications.refetch}
        decide={async (id, decision, note, _expiry, feedback) => {
          await dataMarketClient.reviewData("assets", id, decision, note, undefined, feedback);
          void cache.invalidateQueries({ queryKey: ["data-market", "catalog"] });
          const provider = publications.data?.find((item) => item.id === id)?.providerOrgId;
          if (provider) void cache.invalidateQueries({ queryKey: ["cp-data", provider, "assets"] });
        }}
      />
    </div>
  );
}
