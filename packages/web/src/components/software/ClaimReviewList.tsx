import { ApiError } from "@kuintessence/shared/browser";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ShieldAlert, Undo2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { formatDateTime } from "../../lib/format";
import {
  decideLicenseEntitlementClaim,
  type LicenseEntitlementClaim,
  listLicenseEntitlementClaims,
} from "../../lib/software-client";
import { useMobileMutationBlocked } from "../../lib/use-mobile-mutation-blocked";
import { toUserFacingError } from "../../lib/user-facing-error";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { FormField } from "../ui/form-field";
import { Textarea } from "../ui/input";
import { useSoftwareMutation } from "./use-software-mutation";

export const licenseClaimsKey = ["ecosystem-license-entitlement-claims"] as const;

type ClaimDecision = "approved" | "rejected" | "revoked";

function claimStatus(claim: LicenseEntitlementClaim, now: number) {
  if (claim.revokedAt) return "revoked";
  if (
    (claim.status === "pending" || claim.status === "approved") &&
    claim.expiresAt &&
    Date.parse(claim.expiresAt) <= now
  ) {
    return "expired";
  }
  return claim.status;
}

function softwareLabel(claim: LicenseEntitlementClaim) {
  return [claim.assetName, claim.assetVersion, claim.licenseSubject].filter(Boolean).join(" · ");
}

export function ClaimReviewList() {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const readOnly = useMobileMutationBlocked("/software");
  const [selected, setSelected] = useState<LicenseEntitlementClaim | null>(null);
  const [reason, setReason] = useState("");
  const title = useRef<HTMLHeadingElement>(null);
  const [now, setNow] = useState(Date.now);
  const claims = useQuery({
    queryKey: licenseClaimsKey,
    queryFn: listLicenseEntitlementClaims,
    retry: false,
  });

  // Re-evaluate just as the next claim expires, even while its dialog is open.
  useEffect(() => {
    let nextExpiry = Number.POSITIVE_INFINITY;
    for (const claim of claims.data ?? []) {
      if (!claim.expiresAt || (claim.status !== "pending" && claim.status !== "approved")) continue;
      const deadline = Date.parse(claim.expiresAt);
      if (deadline > now) nextExpiry = Math.min(nextExpiry, deadline);
    }
    if (!Number.isFinite(nextExpiry)) return;
    const delay = Math.min(2_147_483_647, Math.max(0, nextExpiry - Date.now()));
    const timer = window.setTimeout(() => setNow(Date.now()), delay);
    return () => window.clearTimeout(timer);
  }, [claims.data, now]);

  const decide = useSoftwareMutation({
    mutationFn: (input: { id: string; decision: ClaimDecision; reason: string }) =>
      decideLicenseEntitlementClaim(input.id, input.decision, input.reason),
    onSuccess: () => {
      toast.success(t("software.license.decisionSaved"));
      setSelected(null);
    },
    onError: (error) => {
      if (error instanceof ApiError && (error.status === 409 || error.status === 404)) {
        setSelected(null);
        toast.error(t("software.license.claimChanged"));
      } else {
        toast.error(toUserFacingError(error, t("software.governance.actionFailed")));
      }
    },
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: licenseClaimsKey }),
        client.invalidateQueries({ queryKey: ["software-spack-availability"] }),
        client.invalidateQueries({ queryKey: ["dashboard", "audit"] }),
      ]),
  });

  if (claims.isError) {
    return (
      <div data-flow-target="g18.n2" tabIndex={-1} className="flex flex-wrap items-center gap-2">
        <p role="alert" className="text-sm text-status-failed">
          {toUserFacingError(claims.error, t("software.license.loadFailed"))}
        </p>
        <Button type="button" variant="outline" size="sm" onClick={() => void claims.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }
  if (claims.isPending) return <p className="text-sm">{t("common.loading")}</p>;

  function scope(claim: LicenseEntitlementClaim) {
    return claim.entitlement === "consumer-use"
      ? t("software.license.consumerUse")
      : t("software.license.providerSourceInstall");
  }

  function expiry(claim: LicenseEntitlementClaim) {
    return claim.expiresAt
      ? formatDateTime(claim.expiresAt, i18n.language)
      : t("software.license.noExpiry");
  }

  const current = claims.data.find((claim) => claim.id === selected?.id);
  const changed = current?.status !== selected?.status || current?.assetId !== selected?.assetId;
  const canReview = !readOnly && !changed && selected?.status === "pending";
  const canRevoke = !readOnly && !changed && selected?.status === "approved";
  const busy = decide.isPending || claims.isFetching;

  function submitDecision(decision: ClaimDecision) {
    if (!selected || busy || changed || readOnly) return;
    if (decision === "approved" && claimStatus(selected, Date.now()) !== "pending") {
      setNow(Date.now());
      return;
    }
    decide.mutate({ id: selected.id, decision, reason: reason.trim() });
  }

  return (
    <div
      data-flow-target="g18.n2"
      tabIndex={-1}
      className="min-w-0 divide-y divide-border border-t border-border"
    >
      {claims.data.length === 0 && (
        <p className="text-xs text-muted-foreground">{t("software.license.noClaims")}</p>
      )}
      {claims.data.map((claim) => {
        const status = claimStatus(claim, now);
        return (
          <article key={claim.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
            <div className="min-w-0 flex-auto space-y-1 [overflow-wrap:anywhere] sm:flex-1">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <h3 className="font-semibold">{softwareLabel(claim)}</h3>
                <Badge
                  variant={
                    status === "approved"
                      ? "succeeded"
                      : status === "pending"
                        ? "pending"
                        : "failed"
                  }
                >
                  {t(`software.license.status.${status}`)}
                </Badge>
              </div>
              <p>
                {claim.claimantOrgName ?? claim.claimantId} · {scope(claim)}
              </p>
              <p>
                {t("software.license.reference")} · {claim.evidenceReference}
              </p>
              <p className="text-xs text-muted-foreground">
                {claim.submittedByName || claim.submittedBy} ·{" "}
                {formatDateTime(claim.submittedAt, i18n.language)}
                {" · "}
                {t("software.license.expiresAt")} · {expiry(claim)}
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-disabled={busy}
              onClick={() => {
                if (busy) return;
                setReason("");
                setSelected(claim);
              }}
            >
              {t("software.license.viewClaim")}
            </Button>
          </article>
        );
      })}
      {selected && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !decide.isPending) setSelected(null);
          }}
        >
          <DialogContent
            dismissible={!decide.isPending}
            dirty={Boolean(reason)}
            outsideDismissPolicy="when-pristine"
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              title.current?.focus();
            }}
          >
            <DialogHeader>
              <DialogTitle ref={title} tabIndex={-1}>
                {t("software.license.viewClaim")}
              </DialogTitle>
              <DialogDescription>
                {scope(selected)} · {t(`software.license.status.${claimStatus(selected, now)}`)}
              </DialogDescription>
            </DialogHeader>
            <DialogBody className="space-y-4">
              <dl className="kq-summary-grid sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <dt>{t("software.license.subject")}</dt>
                  <dd>{softwareLabel(selected)}</dd>
                  {selected.assetId && (
                    <dd>
                      <span className="text-xs text-muted-foreground">{selected.assetId}</span>
                    </dd>
                  )}
                </div>
                <div>
                  <dt>
                    {t(
                      selected.claimantKind === "org"
                        ? "software.license.claimant"
                        : "software.license.claimantUser",
                    )}
                  </dt>
                  {selected.claimantOrgName && <dd>{selected.claimantOrgName}</dd>}
                  <dd>
                    <span className="text-sm">{selected.claimantId}</span>
                  </dd>
                </div>
                <div>
                  <dt>{t("software.license.submittedBy")}</dt>
                  {selected.submittedByName && <dd>{selected.submittedByName}</dd>}
                  <dd>
                    <span className="text-sm">{selected.submittedBy}</span>
                  </dd>
                </div>
                <div>
                  <dt>{t("software.license.submittedAt")}</dt>
                  <dd>{formatDateTime(selected.submittedAt, i18n.language)}</dd>
                </div>
                <div>
                  <dt>{t("software.license.expiresAt")}</dt>
                  <dd>{expiry(selected)}</dd>
                </div>
                <div className="sm:col-span-2">
                  <dt>{t("software.license.reference")}</dt>
                  <dd>{selected.evidenceReference}</dd>
                </div>
                <div className="sm:col-span-2">
                  <dt>{t("software.license.evidenceSummary")}</dt>
                  <dd className="whitespace-pre-wrap">{selected.evidenceSummary}</dd>
                </div>
                {selected.reviewedAt && (
                  <div className="sm:col-span-2">
                    <dt>{t("software.license.reviewRecord")}</dt>
                    <dd>
                      {selected.reviewedBy} · {formatDateTime(selected.reviewedAt, i18n.language)}
                    </dd>
                    {selected.decisionReason && (
                      <dd className="whitespace-pre-wrap">{selected.decisionReason}</dd>
                    )}
                  </div>
                )}
                {selected.revokedAt && (
                  <div className="sm:col-span-2">
                    <dt>{t("software.license.revocationRecord")}</dt>
                    <dd>
                      {selected.revokedBy} {formatDateTime(selected.revokedAt, i18n.language)}
                    </dd>
                    {selected.revocationReason && (
                      <dd className="whitespace-pre-wrap">{selected.revocationReason}</dd>
                    )}
                  </div>
                )}
              </dl>
              <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                {t("software.license.claimId")} · {selected.id}
              </p>
              {changed && <p role="alert">{t("software.license.claimChanged")}</p>}
              {canReview && !selected.assetId && (
                <p role="alert">{t("software.license.assetRemoved")}</p>
              )}
              {(canReview || canRevoke) && (
                <FormField
                  label={t(
                    canRevoke
                      ? "software.license.revocationReason"
                      : "software.license.reviewReason",
                  )}
                  description={t("software.license.reasonVisibility")}
                >
                  {(props) => (
                    <Textarea
                      {...props}
                      value={reason}
                      disabled={decide.isPending}
                      onChange={(event) => setReason(event.target.value)}
                    />
                  )}
                </FormField>
              )}
            </DialogBody>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={decide.isPending}
                onClick={() => setSelected(null)}
              >
                {t("common.close")}
              </Button>
              {canReview && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => submitDecision("rejected")}
                >
                  <ShieldAlert />
                  {t("software.license.reject")}
                </Button>
              )}
              {canReview && selected.assetId && claimStatus(selected, now) === "pending" && (
                <Button type="button" disabled={busy} onClick={() => submitDecision("approved")}>
                  <Check />
                  {t("software.license.approve")}
                </Button>
              )}
              {canRevoke && (
                <Button
                  type="button"
                  variant="destructive"
                  disabled={busy}
                  onClick={() => submitDecision("revoked")}
                >
                  <Undo2 />
                  {t("software.license.revoke")}
                </Button>
              )}
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
