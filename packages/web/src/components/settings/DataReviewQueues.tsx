import { useQuery } from "@tanstack/react-query";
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
  const publications = useQuery({
    queryKey: ["data-market", "review-publications", revision],
    queryFn: dataMarketClient.pendingPublicAssets,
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
      <RequestReviewQueue
        title={t("dataMarket.publicReviews")}
        readOnly={readOnly}
        loading={publications.isPending}
        failed={publications.isError}
        requests={(publications.data ?? []).map((asset) => ({
          id: asset.id,
          title: asset.name,
          requester: asset.providerOrgId ?? asset.ownerUserId ?? asset.id,
          target: t("dataMarket.publicAccess", {
            mode: asset.accessMode,
            sensitivity: asset.sensitivity,
          }),
          identifiers: [asset.id, ...asset.tags],
          reason: asset.description,
          createdAt: asset.updatedAt,
        }))}
        refresh={publications.refetch}
        decide={(id, decision, note) => dataMarketClient.reviewData("assets", id, decision, note)}
      />
    </>
  );
}
