import {
  FederationCurrentCapabilitiesSchema,
  federationCanonicalJson,
} from "@kuintessence/shared/federation";
import { CommercialEvidenceCaseInputSchema } from "@kuintessence/shared/federation/disclosure-authorization";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { ApiError, type ApiOrganizationScope, api } from "../../lib/api-client";
import { federationReadFailed } from "../../lib/federation-query-state";
import { useMobileMutationBlocked } from "../../lib/use-mobile-mutation-blocked";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { RefreshButton } from "../ui/refresh-button";
import { EvidenceCaseDetail } from "./EvidenceCaseDetail";
import { type EvidenceCase, EvidenceCaseSchema } from "./evidence-case-view";
import { useFederationDraft, useFederationNavigation } from "./FederationDraftGuard";
import {
  FederationAccessNotice,
  FederationEmpty,
  FederationLoadError,
  FederationPanelHeader,
  FederationRefreshNotice,
} from "./FederationLayout";

const path = "/federation/evidence-cases";
export function FederationEvidencePanel({
  scope,
  switching,
}: {
  scope: ApiOrganizationScope;
  switching: boolean;
}) {
  return (
    <EvidencePanel
      key={`${scope.organizationId}:${scope.authRevision}`}
      scope={scope}
      switching={switching}
    />
  );
}
function EvidencePanel({ scope, switching }: { scope: ApiOrganizationScope; switching: boolean }) {
  const { t } = useTranslation();
  const id = useId();
  const readOnly = useMobileMutationBlocked(path);
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<EvidenceCase | null>(null);
  const [creating, setCreating] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [invalid, setInvalid] = useState(false);
  const pending = useRef<z.infer<typeof CommercialEvidenceCaseInputSchema> | null>(null);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const capabilities = useQuery({
    queryKey: ["federation", "current-capabilities", scope.organizationId, scope.authRevision],
    refetchOnWindowFocus: false,
    queryFn: async () =>
      FederationCurrentCapabilitiesSchema.parse(
        (await api.get<{ data: unknown }>("/federation/capabilities", scope)).data,
      ),
  });
  const grants =
    !federationReadFailed(capabilities) && capabilities.data?.orgId === scope.organizationId
      ? capabilities.data.effectiveCapabilities
      : [];
  const canRead = grants.includes("disclosure.receive");
  const allowed = useRef(false);
  allowed.current =
    canRead && !readOnly && !switching && !capabilities.isError && !capabilities.isFetching;
  const check = (raw: unknown) => {
    const row = EvidenceCaseSchema.parse(raw);
    if (row.localOrgId !== scope.organizationId) throw new Error("Evidence organization mismatch");
    return row;
  };
  const list = useQuery({
    queryKey: ["federation", "evidence", scope.organizationId, scope.authRevision, page],
    enabled: canRead,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const rows = z
        .object({ data: z.unknown().array().max(20), hasMore: z.boolean() })
        .parse(await api.get(`${path}?limit=20&offset=${page * 20}`, scope));
      return { ...rows, data: rows.data.map(check) };
    },
  });
  allowed.current = allowed.current && !list.isError;
  const register = useMutation({
    retry: false,
    mutationFn: async (context: z.infer<typeof CommercialEvidenceCaseInputSchema>) => {
      if (!active.current || !allowed.current) throw new Error("Evidence registration unavailable");
      const row = check(await api.post(path, context, scope));
      if (federationCanonicalJson(row.context) !== federationCanonicalJson(context))
        throw new Error("Registered case differs from request");
      return row;
    },
    onError: (error) => {
      if (
        error instanceof ApiError &&
        ["UNTRUSTED_IDENTITY", "POLICY_DENIED", "INVALID_MESSAGE"].includes(error.code)
      ) {
        pending.current = null;
      }
    },
    onSuccess: (row) => {
      if (!active.current) return;
      pending.current = null;
      setSelected(row);
      setCreating(false);
      setValues({});
      void list.refetch();
    },
  });
  const { confirmDiscard } = useFederationNavigation();
  useFederationDraft(creating && Object.values(values).some(Boolean), register.isPending);
  function closeRegistration() {
    pending.current = null;
    register.reset();
    setInvalid(false);
    setValues({});
    setCreating(false);
  }
  if (capabilities.isPending) return <p role="status">{t("federation.loading")}</p>;
  if (federationReadFailed(capabilities))
    return (
      <div role="alert">
        <p>{t("federation.loadFailed")}</p>
        <RefreshButton
          variant="outline"
          onClick={() => void capabilities.refetch()}
          label={t("federation.refresh")}
        ></RefreshButton>
      </div>
    );
  if (!canRead)
    return (
      <FederationAccessNotice
        message={t("federation.evidence.noPermission")}
        capabilities={capabilities}
      />
    );
  return (
    <section
      className="space-y-5"
      data-flow-target="g27.n2 g27.n3 g27.n4 t04.n4"
      data-flow-fallback="g27.n1"
      tabIndex={-1}
    >
      <FederationRefreshNotice query={capabilities} onRetry={() => void capabilities.refetch()} />
      <FederationRefreshNotice query={list} onRetry={() => void list.refetch()} />
      <FederationPanelHeader title={t("federation.evidence.title")}>
        {selected ? (
          <Button
            variant="outline"
            onClick={() => {
              if (confirmDiscard()) setSelected(null);
            }}
          >
            {t("federation.evidence.back")}
          </Button>
        ) : allowed.current ? (
          <Button
            data-flow-target="g27.n1"
            disabled={register.isPending}
            onClick={() => {
              if (!creating) setCreating(true);
              else if (confirmDiscard()) closeRegistration();
            }}
          >
            {t(creating ? "federation.cancel" : "federation.evidence.register")}
          </Button>
        ) : null}
      </FederationPanelHeader>
      {readOnly && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("federation.desktopEditing")}
        </p>
      )}
      {creating && !selected && allowed.current ? (
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            try {
              const context = pending.current ?? CommercialEvidenceCaseInputSchema.parse(values);
              pending.current = context;
              setInvalid(false);
              register.mutate(context);
            } catch {
              setInvalid(true);
            }
          }}
        >
          <fieldset
            disabled={register.isPending || !!pending.current}
            className="grid gap-4 sm:grid-cols-2"
          >
            {CommercialEvidenceCaseInputSchema.keyof().options.map((key) => (
              <label key={key} htmlFor={`${id}-${key}`} className="grid gap-1 text-sm">
                {t(`federation.evidence.fields.${key}`)}
                <Input
                  required
                  id={`${id}-${key}`}
                  value={values[key] ?? ""}
                  onChange={(event) => setValues({ ...values, [key]: event.target.value })}
                />
              </label>
            ))}
          </fieldset>
          <Button type="submit" disabled={register.isPending}>
            {t(pending.current ? "federation.governance.recover" : "federation.evidence.register")}
          </Button>
          {invalid || register.isError ? (
            <p role="alert">
              {t(
                !register.isError
                  ? "federation.governance.invalid"
                  : pending.current
                    ? "federation.evidence.registerUnknown"
                    : "federation.evidence.registerRejected",
              )}
            </p>
          ) : null}
        </form>
      ) : null}
      {federationReadFailed(list) ? (
        <FederationLoadError onRetry={() => void list.refetch()} />
      ) : selected ? (
        <EvidenceCaseDetail
          key={selected.caseId}
          row={selected}
          scope={scope}
          grants={grants}
          readOnly={readOnly}
          busy={switching || capabilities.isFetching || capabilities.isError || list.isError}
          onClosed={(row) => {
            setSelected(row);
            void list.refetch();
          }}
        />
      ) : list.isPending || !list.data ? (
        <p role="status">{t("federation.loading")}</p>
      ) : (
        <>
          <ul className="federation-list divide-y divide-border rounded-md border border-border">
            {list.data.data.map((row) => (
              <li key={row.caseId}>
                <button
                  data-flow-entry=""
                  className="federation-list-row flex w-full flex-wrap justify-between gap-3 p-4 text-left hover:bg-muted/50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                  type="button"
                  onClick={() => {
                    if (!confirmDiscard()) return;
                    if (creating) closeRegistration();
                    setSelected(row);
                  }}
                >
                  <span className="min-w-0 break-words font-medium">
                    {t("federation.evidence.case")}, {row.caseId.slice(0, 8)}
                  </span>
                  <Badge variant="outline">
                    {t(row.closedAt ? "federation.evidence.closed" : "federation.evidence.open")}
                  </Badge>
                </button>
              </li>
            ))}
          </ul>
          {!list.data.data.length ? (
            <FederationEmpty>{t("federation.evidence.empty")}</FederationEmpty>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={!page || switching}
              onClick={() => setPage(page - 1)}
            >
              {t("federation.previous")}
            </Button>
            <Button
              variant="outline"
              disabled={!list.data.hasMore || switching}
              onClick={() => setPage(page + 1)}
            >
              {t("federation.next")}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
