import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type RefObject, useEffect, useId, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { type ApiOrganizationScope, api } from "../../lib/api-client";
import { getAuthState, subscribeAuthState } from "../../lib/auth";
import { useFormMutation } from "../../lib/use-form-mutation";
import { useMobileMutationBlocked } from "../../lib/use-mobile-mutation-blocked";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { RefreshButton } from "../ui/refresh-button";

interface Policy {
  id: string;
  status: string;
  updatedAt: string;
  expiresAt: string | null;
  reason: string | null;
  subjectKind: string;
  effect: string;
  downloadPolicy: string;
  redistributionPolicy: string;
  crossCenterReplicationPolicy: string;
}
interface PolicyView {
  policy: Policy | null;
  editable: boolean;
  canApprove: boolean;
  otherPolicies: Policy[];
  hasMorePolicies: boolean;
}

export function DataDisclosurePolicyPanel({
  organizationId,
  versionId,
  draftEdited,
}: {
  draftEdited?: RefObject<boolean>;
  organizationId: string;
  versionId: string;
}) {
  const revision = useSyncExternalStore(
    subscribeAuthState,
    () => getAuthState().revision,
    () => null,
  );
  return (
    <PolicyEditor
      key={`${organizationId}:${versionId}:${revision}`}
      scope={{ organizationId, authRevision: revision }}
      versionId={versionId}
      draftEdited={draftEdited}
    />
  );
}

function PolicyEditor({
  scope,
  versionId,
  draftEdited,
}: {
  scope: ApiOrganizationScope;
  versionId: string;
  draftEdited?: RefObject<boolean>;
}) {
  const { t, i18n } = useTranslation();
  const formId = useId();
  const client = useQueryClient();
  const path = `/cp/data/versions/${versionId}/disclosure-policy`;
  const readOnly = useMobileMutationBlocked(path);
  const [reason, setReason] = useState("");
  const [expiry, setExpiry] = useState("");
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [draftRevision, setDraftRevision] = useState<string | null | undefined>();
  const query = useQuery({
    queryKey: ["cp-data", scope.organizationId, "disclosure-policy", versionId, scope.authRevision],
    queryFn: async () => (await api.get<{ data: PolicyView }>(path, scope)).data,
    retry: false,
  });
  const policy = query.data?.policy;
  const beginEdit = () =>
    setDraftRevision((previous) =>
      previous === undefined ? (policy?.updatedAt ?? null) : previous,
    );
  useEffect(() => {
    if (!draftEdited) return;
    draftEdited.current = Boolean(reason || expiry);
    return () => {
      draftEdited.current = false;
    };
  }, [draftEdited, reason, expiry]);

  const [, setLastCheck] = useState(0);
  const now = Date.now();
  const expiryTime = Date.parse(expiry);
  const nextExpiry = Math.min(
    ...[
      expiryTime,
      Date.parse(policy?.expiresAt ?? ""),
      ...(query.data?.otherPolicies ?? []).map((rule) => Date.parse(rule.expiresAt ?? "")),
    ].filter((timestamp) => timestamp > now),
  );
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    // Reschedule for dates beyond the browser's signed 32-bit timeout limit.
    const delay = Math.min(2_147_483_647, Math.max(0, nextExpiry - now));
    const timer = window.setTimeout(() => setLastCheck(Date.now()), delay);
    return () => window.clearTimeout(timer);
  }, [nextExpiry, now]);
  const enabled =
    policy?.status === "active" && (!policy.expiresAt || Date.parse(policy.expiresAt) > now);
  const status = enabled
    ? "allowed"
    : policy?.status === "revoked"
      ? "revoked"
      : policy?.status === "expired" || policy?.status === "active"
        ? "expired"
        : "notAllowed";
  const mutation = useFormMutation({
    mutationFn: async (allow: boolean) => {
      if (readOnly || needsRefresh || query.isError || !query.data?.editable)
        throw new Error("Policy unavailable");
      const expiresAt = allow
        ? new Date(expiry).toISOString()
        : (policy?.expiresAt ?? new Date().toISOString());
      if (!expiresAt) throw new Error("Expiry required");
      return api.post(
        path,
        {
          enabled: allow,
          expiresAt,
          reason: reason.trim(),
          expectedUpdatedAt:
            draftRevision === undefined ? (policy?.updatedAt ?? null) : draftRevision,
        },
        scope,
      );
    },
    onSuccess: async () => {
      setReason("");
      setExpiry("");
      setDraftRevision(undefined);
      const result = await query.refetch();
      setNeedsRefresh(result.isError);
      await client.invalidateQueries({
        queryKey: ["cp-data", scope.organizationId, "replicas", versionId],
      });
    },
    onError: () => setNeedsRefresh(true),
  });
  const refresh = async () => {
    const result = await query.refetch();
    if (!result.isError) {
      // An explicit refresh lets the administrator review the new revision
      // before resubmitting. Keep the entered reason and date.
      setDraftRevision(reason || expiry ? (result.data?.policy?.updatedAt ?? null) : undefined);
      setNeedsRefresh(false);
      mutation.reset();
    }
  };
  const disabled =
    readOnly || needsRefresh || query.isFetching || mutation.isPending || !reason.trim();
  const invalidExpiry = !Number.isFinite(expiryTime) || expiryTime <= now;
  const allowDisabled = disabled || !query.data?.canApprove || invalidExpiry;
  const rules =
    query.data?.otherPolicies.filter(
      (p) => p.status === "active" && (!p.expiresAt || Date.parse(p.expiresAt) > now),
    ) ?? [];
  return (
    <section className="space-y-3 border-t pt-4" aria-label={t("cp.data.disclosure.title")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="cp-disclosure-policy" tabIndex={-1} className="scroll-mt-24 text-sm font-semibold">
          {t("cp.data.disclosure.title")}
        </h3>
        <RefreshButton
          variant="ghost"
          type="button"
          onClick={() => void refresh()}
          disabled={query.isFetching || mutation.isPending}
          label={t("common.refresh")}
        ></RefreshButton>
      </div>
      {query.isPending ? (
        <p role="status" className="text-sm">
          {t("common.loading")}
        </p>
      ) : query.isError ? (
        <p role="alert" className="text-sm text-status-failed">
          {t("cp.data.disclosure.loadFailed")}
        </p>
      ) : (
        <>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted-foreground">{t("cp.data.disclosure.scope")}</dt>
            <dd>{t("cp.data.disclosure.scopeValue")}</dd>
            <dt className="text-muted-foreground">{t("cp.data.disclosure.status")}</dt>
            <dd>{t(`cp.data.disclosure.${status}`)}</dd>
            {policy?.expiresAt && (enabled || status === "expired") ? (
              <>
                <dt className="text-muted-foreground">{t("cp.data.disclosure.expiry")}</dt>
                <dd className="tabular-nums">
                  {new Date(policy.expiresAt).toLocaleString(i18n.language)}
                </dd>
              </>
            ) : null}
          </dl>
          {rules.length ? (
            <details className="text-sm">
              <summary className="cursor-pointer">
                {t("cp.data.disclosure.otherRules", { count: rules.length })}
              </summary>
              <ul className="mt-2 space-y-2">
                {rules.map((rule) => (
                  <li key={rule.id} className="break-words">
                    {t(`cp.data.disclosure.subject.${rule.subjectKind}`)},{" "}
                    {t(
                      rule.effect === "allow" &&
                        rule.downloadPolicy === "allow" &&
                        rule.redistributionPolicy === "allow" &&
                        rule.crossCenterReplicationPolicy === "allow"
                        ? "cp.data.disclosure.allowed"
                        : "cp.data.disclosure.restricted",
                    )}
                    {rule.reason ? `, ${rule.reason}` : ""}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          {query.data?.hasMorePolicies ? (
            <p className="text-sm">{t("cp.data.disclosure.moreRules")}</p>
          ) : null}
          {!query.data?.editable ? (
            <p role="alert" className="text-sm">
              {t("cp.data.disclosure.scopeConflict")}
            </p>
          ) : readOnly ? (
            <p className="text-sm text-muted-foreground">{t("cp.data.disclosure.desktopOnly")}</p>
          ) : (
            <form
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                if (allowDisabled) return;
                if (expiryTime <= Date.now()) {
                  setLastCheck(Date.now());
                  return;
                }
                mutation.mutate(true);
              }}
            >
              <p className="text-sm text-muted-foreground">{t("cp.data.disclosure.permission")}</p>
              {!query.data?.canApprove ? (
                <p role="status" className="text-sm">
                  {t("cp.data.disclosure.versionUnavailable")}
                </p>
              ) : null}
              <label className="kq-form-field" htmlFor={`${formId}-expiry`}>
                <span>{t("cp.data.disclosure.expiry")}</span>
                <Input
                  id={`${formId}-expiry`}
                  type="datetime-local"
                  aria-invalid={Boolean(expiry && invalidExpiry)}
                  aria-describedby={expiry && invalidExpiry ? `${formId}-expiry-error` : undefined}
                  value={expiry}
                  onChange={(e) => {
                    beginEdit();
                    setExpiry(e.target.value);
                  }}
                  required
                  disabled={needsRefresh || mutation.isPending}
                />
                {expiry && invalidExpiry && (
                  <span
                    id={`${formId}-expiry-error`}
                    role="alert"
                    className="text-xs text-status-failed"
                  >
                    {t("cp.data.futureExpiry")}
                  </span>
                )}
              </label>
              <label className="kq-form-field" htmlFor={`${formId}-reason`}>
                <span>{t("cp.data.disclosure.reason")}</span>
                <Input
                  id={`${formId}-reason`}
                  value={reason}
                  onChange={(e) => {
                    beginEdit();
                    setReason(e.target.value);
                  }}
                  maxLength={500}
                  required
                  disabled={needsRefresh || mutation.isPending}
                />
              </label>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" disabled={allowDisabled}>
                  {t(enabled ? "cp.data.disclosure.renew" : "cp.data.disclosure.allow")}
                </Button>
                {enabled ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={disabled}
                    onClick={() => mutation.mutate(false)}
                  >
                    {t("cp.data.disclosure.revoke")}
                  </Button>
                ) : null}
              </div>
            </form>
          )}
          {mutation.isError || needsRefresh ? (
            <p role="alert" className="text-sm text-status-failed">
              {t("cp.data.disclosure.saveFailed")}
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
