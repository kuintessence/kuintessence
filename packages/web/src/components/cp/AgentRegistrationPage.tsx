import type { InterconnectSnapshot } from "@kuintessence/shared/browser";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Clipboard, KeyRound, Trash2 } from "lucide-react";
import type { FormEvent } from "react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, api } from "../../lib/api-client";
import type {
  ActiveAgentRegistrationToken,
  AgentRegistrationScheduler,
  AgentRegistrationToken,
} from "../../lib/cp-client";
import { bindRegistrationTarget } from "../../lib/cp-client";
import {
  useActiveAgentRegistrationTokens,
  useAgentRegistrationContext,
  useCreateAgentRegistrationToken,
  useRevokeAgentRegistrationToken,
} from "../../lib/use-cp-agent-registration";
import { useMobileMutationBlocked } from "../../lib/use-mobile-mutation-blocked";
import { toUserFacingError } from "../../lib/user-facing-error";
import { type EditTarget, MetadataEditor } from "../interconnect/MetadataEditor";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { Input } from "../ui/input";
import { NativeSelect } from "../ui/native-select";
import { PageHeader } from "../ui/page";
import { ResourceSelectField } from "../ui/resource-select-field";

interface IssuedToken extends AgentRegistrationToken {
  command: string;
}

const DEFAULT_REGISTRATION_SCHEDULERS: AgentRegistrationScheduler[] = [
  "slurm",
  "pbs-pro",
  "torque",
  "kubernetes",
];

function defaultHttpUrl(): string {
  if (typeof window === "undefined") return "";
  const url = new URL(window.location.href);
  if (url.port === "5173") url.port = "3000";
  return url.origin;
}

function defaultGrpcUrl(): string {
  if (typeof window === "undefined") return "";
  const url = new URL(window.location.href);
  if (url.port === "5173" || url.port === "3000") {
    url.port = "3001";
  }
  return url.origin;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function buildRegisterCommand(input: {
  serverHttpUrl: string;
  serverGrpcUrl: string;
  token: string;
  scheduler: string;
}): string {
  const parts = [
    "kq agent register",
    `  --url ${shellQuote(input.serverHttpUrl)}`,
    `  --grpc-url ${shellQuote(input.serverGrpcUrl)}`,
    `  --token ${shellQuote(input.token)}`,
  ];
  if (input.scheduler.trim() !== "") {
    parts.push(`  --scheduler ${shellQuote(input.scheduler.trim())}`);
  }
  return parts.join(" \\\n");
}

export function AgentRegistrationPage({
  resourceView = "provider",
}: {
  resourceView?: "provider" | "operator";
} = {}) {
  const params = new URLSearchParams(window.location.search);
  const [chosenCluster, setChosenCluster] = useState(params.get("resourceClusterId") ?? "");

  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const mobileReadOnly = useMobileMutationBlocked("/cp/agent-registration-tokens");
  const context = useAgentRegistrationContext();
  const activeTokens = useActiveAgentRegistrationTokens();
  const createToken = useCreateAgentRegistrationToken();
  const revokeToken = useRevokeAgentRegistrationToken();
  const [providerOrgId, setProviderOrgId] = useState(params.get("organizationId") ?? "");
  const [agentId, setAgentId] = useState("");
  const [siteName, setSiteName] = useState("");
  const [ttlSec, setTtlSec] = useState("86400");
  const serverHttpUrl = useMemo(defaultHttpUrl, []);
  const serverGrpcUrl = useMemo(defaultGrpcUrl, []);
  const [scheduler, setScheduler] = useState<AgentRegistrationScheduler>("slurm");
  const [issuedTokens, setIssuedTokens] = useState<IssuedToken[]>([]);
  const [copied, setCopied] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);

  const providerOrgs = context.data?.providerOrgs ?? [];
  const clusters = (context.data?.clusters ?? []).filter((c) => c.orgId === providerOrgId);
  const clusterId =
    clusters.find((c) => c.id === chosenCluster)?.id ??
    (clusters.length === 1 ? clusters[0]?.id : "") ??
    "";
  const [creating, setCreating] = useState(false);
  const resources = useQuery({
    queryKey: ["interconnect", "enrollment", resourceView, providerOrgId],
    enabled: creating && !!providerOrgId,
    queryFn: () => api.get<InterconnectSnapshot>(`/interconnect/${resourceView}/snapshot`),
    staleTime: 0,
  });
  const zones = resources.data?.centers.filter((c) => c.orgId === providerOrgId) ?? [];
  const newResource: EditTarget = { kind: zones.length ? "clusters" : "centers" };
  const schedulers = context.data?.schedulers ?? DEFAULT_REGISTRATION_SCHEDULERS;
  const issuedTokenIds = useMemo(
    () => new Set(issuedTokens.map((token) => token.id)),
    [issuedTokens],
  );
  const persistedActiveTokens = useMemo(
    () => (activeTokens.data ?? []).filter((token) => !issuedTokenIds.has(token.id)),
    [activeTokens.data, issuedTokenIds],
  );
  const ttl = useMemo(() => Number(ttlSec), [ttlSec]);
  const formValid =
    !!clusterId &&
    providerOrgId.trim() !== "" &&
    agentId.trim() !== "" &&
    siteName.trim() !== "" &&
    serverHttpUrl.trim() !== "" &&
    serverGrpcUrl.trim() !== "" &&
    Number.isInteger(ttl) &&
    ttl >= 60 &&
    ttl <= 30 * 24 * 60 * 60 &&
    agentId.trim().length <= 255 &&
    siteName.trim().length <= 255;

  useEffect(() => {
    if (!context.data) return;
    if (providerOrgs.some((org) => org.id === providerOrgId)) return;
    setProviderOrgId(providerOrgs.length === 1 ? (providerOrgs[0]?.id ?? "") : "");
  }, [context.data, providerOrgId, providerOrgs]);

  useEffect(() => {
    if (schedulers.some((item) => item === scheduler)) return;
    setScheduler(schedulers[0] ?? "slurm");
  }, [scheduler, schedulers]);

  const registrationError = (error: Error, fallback: string) =>
    error instanceof ApiError && error.status === 404
      ? t("cp.agentRegistration.endpointUnavailable")
      : toUserFacingError(error, fallback);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (context.error || context.isLoading || !formValid || createToken.isPending) return;
    createToken.mutate(
      {
        providerOrgId: providerOrgId.trim(),
        resourceClusterId: clusterId,
        agentId: agentId.trim(),
        siteName: siteName.trim(),
        expiresInSec: ttl,
      },
      {
        onSuccess: (token) => {
          const command = buildRegisterCommand({
            serverHttpUrl,
            serverGrpcUrl,
            scheduler,
            token: token.token,
          });
          setIssuedTokens((items) => [{ ...token, command }, ...items]);
          void queryClient.invalidateQueries({ queryKey: ["cp", "agent-registration-tokens"] });
        },
      },
    );
  };

  const copyText = async (key: string, value: string) => {
    setCopied(null);
    setCopyError(null);
    try {
      if (!navigator.clipboard) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(value);
      setCopied(key);
      window.setTimeout(() => setCopied((current) => (current === key ? null : current)), 1600);
    } catch {
      setCopyError(t("cp.agentRegistration.tokens.copyFailed"));
    }
  };

  const revoke = (token: Pick<ActiveAgentRegistrationToken, "id">) => {
    if (revokeToken.isPending) return;
    revokeToken.mutate(token.id, {
      onSuccess: () => {
        setIssuedTokens((items) => items.filter((item) => item.id !== token.id));
        void queryClient.invalidateQueries({ queryKey: ["cp", "agent-registration-tokens"] });
      },
    });
  };

  return (
    <div className="space-y-5" data-testid="cp-agent-registration-page">
      <PageHeader
        title={t("cp.agentRegistration.title")}
        subtitle={t(
          mobileReadOnly ? "cp.agentRegistration.desktopOnly" : "cp.agentRegistration.subtitle",
        )}
      />

      {revokeToken.error ? (
        <div
          role="alert"
          data-testid="agent-registration-revoke-error"
          className=" p-3 text-sm text-status-failed"
        >
          {toUserFacingError(revokeToken.error, t("cp.agentRegistration.tokens.revokeFailed"))}
        </div>
      ) : null}
      {copyError ? (
        <div
          role="alert"
          data-testid="agent-registration-copy-error"
          className=" p-3 text-sm text-status-failed"
        >
          {copyError}
        </div>
      ) : null}
      {!mobileReadOnly && creating && resources.isSuccess && !resources.data.canManage && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("cp.agentRegistration.form.requestSetup")}
        </p>
      )}
      {!mobileReadOnly && creating && resources.isError && (
        <p role="alert">
          {registrationError(resources.error, t("cp.agentRegistration.contextLoadFailed"))}{" "}
          <Button onClick={() => resources.refetch()}>{t("globalError.retry")}</Button>
        </p>
      )}
      {!mobileReadOnly && creating && resources.data?.canManage && (
        <MetadataEditor
          key={providerOrgId + newResource.kind}
          target={newResource}
          snapshot={{
            ...resources.data,
            centers: zones,
            organizations: providerOrgs.filter((o) => o.id === providerOrgId),
            agents: [],
            clusters: [],
            links: [],
          }}
          onClose={() => setCreating(false)}
          onDelete={async () => {
            throw new Error("Expected new resource");
          }}
          onSave={async (body) => {
            const { id } = await api.post<{ id: string }>(
              `/interconnect/${resourceView}/${newResource.kind}`,
              body,
            );
            if (newResource.kind === "centers") {
              await resources.refetch({ throwOnError: true });
              return "continue" as const;
            }
            await context.refetch({ throwOnError: true });
            setChosenCluster(id);
            setCreating(false);
          }}
        />
      )}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(360px,0.9fr)]">
        {!mobileReadOnly && (
          <Card>
            <CardHeader>
              <CardTitle>{t("cp.agentRegistration.form.title")}</CardTitle>
            </CardHeader>
            <CardContent>
              <form className="space-y-4" onSubmit={submit}>
                <div className="kq-field-grid sm:grid-cols-2">
                  <div className="kq-form-field sm:col-span-2">
                    <label htmlFor="agent-registration-provider">
                      {t("cp.agentRegistration.form.providerOrgId")}
                    </label>
                    <ResourceSelectField
                      resourceType="organizations"
                      recent
                      expandable
                      id="agent-registration-provider"
                      value={providerOrgId}
                      onChange={(event) => {
                        setChosenCluster("");
                        setProviderOrgId(event.target.value);
                      }}
                      data-testid="agent-registration-provider"
                      wrapLabel
                      aria-describedby={
                        providerOrgId ? "agent-registration-provider-id" : undefined
                      }
                      disabled={context.isLoading || providerOrgs.length === 0}
                      required
                    >
                      {providerOrgs.length === 0 ? (
                        <option value="">{t("cp.agentRegistration.form.noProviderOrgs")}</option>
                      ) : providerOrgs.length > 1 ? (
                        <option value="" disabled>
                          {t("cp.agentRegistration.form.chooseProviderOrg")}
                        </option>
                      ) : null}
                      {providerOrgs.map((org) => (
                        <option key={org.id} value={org.id}>
                          {org.name}
                        </option>
                      ))}
                    </ResourceSelectField>
                    {providerOrgId ? (
                      <code
                        id="agent-registration-provider-id"
                        className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]"
                      >
                        {t("cp.agentRegistration.form.selectedProviderOrgId")}: {providerOrgId}
                      </code>
                    ) : null}
                  </div>
                  <div className="kq-form-field sm:col-span-2">
                    <label htmlFor="agent-registration-cluster">
                      {t("cp.agentRegistration.form.resourceCluster")}
                    </label>
                    <div className="flex min-w-0 flex-wrap items-start gap-2">
                      <ResourceSelectField
                        id="agent-registration-cluster"
                        resourceType="clusters"
                        wrapLabel
                        className="min-w-0 flex-1 basis-52"
                        required
                        value={clusterId}
                        onChange={(e) => setChosenCluster(e.target.value)}
                      >
                        <option value="">{t("cp.agentRegistration.form.selectCluster")}</option>
                        {clusters.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.center} · {c.name}
                          </option>
                        ))}
                      </ResourceSelectField>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={
                          !providerOrgId ||
                          (creating && resources.isFetching) ||
                          (resources.isSuccess && !resources.data.canManage)
                        }
                        onClick={() => setCreating(true)}
                      >
                        {t(
                          zones.length
                            ? "cp.agentRegistration.form.nextCluster"
                            : "cp.agentRegistration.form.manageClusters",
                        )}
                      </Button>
                    </div>
                    {providerOrgId && clusters.length === 0 && (
                      <p className="text-sm text-muted-foreground">
                        {t("cp.agentRegistration.form.steps")}
                      </p>
                    )}
                  </div>
                  <div className="kq-form-field">
                    <label htmlFor="agent-registration-ttl">
                      {t("cp.agentRegistration.form.ttlSec")}
                    </label>
                    <Input
                      id="agent-registration-ttl"
                      type="number"
                      presets={false}
                      min={60}
                      max={30 * 24 * 60 * 60}
                      step={1}
                      aria-describedby="agent-registration-ttl-hint"
                      value={ttlSec}
                      onChange={(event) => setTtlSec(event.target.value)}
                      data-testid="agent-registration-ttl"
                      required
                    />
                    <span
                      id="agent-registration-ttl-hint"
                      className="block text-xs text-muted-foreground"
                    >
                      {t("cp.agentRegistration.form.ttlHint")}
                    </span>
                  </div>
                  <div className="kq-form-field">
                    <label htmlFor="agent-registration-scheduler">
                      {t("cp.agentRegistration.form.scheduler")}
                    </label>
                    <NativeSelect
                      id="agent-registration-scheduler"
                      value={scheduler}
                      onChange={(event) =>
                        setScheduler(event.target.value as AgentRegistrationScheduler)
                      }
                      data-testid="agent-registration-scheduler"
                      className="w-full"
                    >
                      {schedulers.map((item) => (
                        <option key={item} value={item}>
                          {item}
                        </option>
                      ))}
                    </NativeSelect>
                  </div>
                  <div className="kq-form-field">
                    <label htmlFor="agent-registration-agent-id">
                      {t("cp.agentRegistration.form.agentId")}
                    </label>
                    <Input
                      id="agent-registration-agent-id"
                      value={agentId}
                      onChange={(event) => setAgentId(event.target.value)}
                      maxLength={255}
                      data-testid="agent-registration-agent-id"
                      placeholder="example-slurm-a"
                      required
                    />
                  </div>
                  <div className="kq-form-field">
                    <label htmlFor="agent-registration-site-name">
                      {t("cp.agentRegistration.form.siteName")}
                    </label>
                    <Input
                      id="agent-registration-site-name"
                      value={siteName}
                      onChange={(event) => setSiteName(event.target.value)}
                      maxLength={255}
                      data-testid="agent-registration-site-name"
                      placeholder="example-site"
                      required
                    />
                  </div>
                </div>

                <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="text-sm font-medium sm:col-span-2">
                    {t("cp.agentRegistration.form.detectedUrls")}
                  </div>
                  <ReadonlyUrlRow
                    label={t("cp.agentRegistration.form.serverHttpUrl")}
                    value={serverHttpUrl}
                    testId="agent-registration-http-url"
                  />
                  <ReadonlyUrlRow
                    label={t("cp.agentRegistration.form.serverGrpcUrl")}
                    value={serverGrpcUrl}
                    testId="agent-registration-grpc-url"
                  />
                </div>

                {context.error ? (
                  <div
                    className=" p-3 text-sm"
                    role="alert"
                    data-testid="agent-registration-context-error"
                  >
                    {registrationError(context.error, t("cp.agentRegistration.contextLoadFailed"))}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="mt-2"
                      disabled={context.isFetching || activeTokens.isFetching}
                      onClick={() => {
                        void context.refetch();
                        void activeTokens.refetch();
                      }}
                    >
                      {t("globalError.retry")}
                    </Button>
                  </div>
                ) : null}

                {createToken.error ? (
                  <div className=" p-3 text-sm" role="alert" data-testid="agent-registration-error">
                    {toUserFacingError(
                      createToken.error,
                      t("cp.agentRegistration.form.createFailed"),
                    )}
                  </div>
                ) : null}

                <Button
                  type="submit"
                  disabled={
                    !formValid ||
                    context.isLoading ||
                    Boolean(context.error) ||
                    createToken.isPending
                  }
                  data-testid="agent-registration-submit"
                >
                  <KeyRound className="h-4 w-4" />
                  {createToken.isPending
                    ? t("cp.agentRegistration.form.creating")
                    : t("cp.agentRegistration.form.submit")}
                </Button>
              </form>
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader>
            <CardTitle>{t("cp.agentRegistration.activeTokens.title")}</CardTitle>
          </CardHeader>
          <CardContent>
            {activeTokens.isLoading ? (
              <div
                className="flex min-h-32 items-center justify-center border-border text-sm text-muted-foreground"
                data-testid="agent-registration-active-loading"
              >
                {t("cp.agentRegistration.activeTokens.loading")}
              </div>
            ) : activeTokens.error ? (
              <div className=" p-3 text-sm" data-testid="agent-registration-active-error">
                {registrationError(
                  activeTokens.error,
                  t("cp.agentRegistration.activeTokens.loadFailed"),
                )}
              </div>
            ) : persistedActiveTokens.length === 0 ? (
              <div
                className="flex min-h-32 items-center justify-center border-border text-sm text-muted-foreground"
                data-testid="agent-registration-active-empty"
              >
                {t("cp.agentRegistration.activeTokens.empty")}
              </div>
            ) : (
              <div className="space-y-3">
                {persistedActiveTokens.map((token) => (
                  <ActiveTokenCard
                    key={token.id}
                    token={token}
                    providerName={providerOrgs.find((org) => org.id === token.providerOrgId)?.name}
                    clusterName={
                      context.data?.clusters?.find((c) => c.id === token.resourceClusterId)?.name
                    }
                    bind={
                      !mobileReadOnly &&
                      !token.resourceClusterId &&
                      token.providerOrgId === providerOrgId &&
                      clusterId
                        ? async () => {
                            await bindRegistrationTarget(token.id, providerOrgId, clusterId);
                            await activeTokens.refetch();
                          }
                        : undefined
                    }
                    onRevoke={mobileReadOnly ? undefined : () => revoke(token)}
                    revokeDisabled={revokeToken.isPending}
                  />
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {issuedTokens.length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle>{t("cp.agentRegistration.tokens.title")}</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="space-y-3">
                {issuedTokens.map((token) => (
                  <div
                    key={token.id}
                    className=" border-border p-3"
                    data-testid={`agent-registration-token-${token.id}`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0 max-w-full break-words">
                        <div className="font-mono text-sm">{token.agentId}</div>
                        <div className="text-xs text-muted-foreground">
                          {token.siteName} ·{" "}
                          {providerOrgs.find((org) => org.id === token.providerOrgId)?.name ??
                            token.providerOrgId}
                        </div>
                      </div>
                      <Badge
                        variant="default"
                        className="max-w-full whitespace-normal text-start tabular-nums"
                      >
                        {t("cp.agentRegistration.activeTokens.expiresAt", {
                          time: new Date(token.expiresAt).toLocaleString(i18n?.language),
                        })}
                      </Badge>
                    </div>

                    <div className="mt-3 flex gap-2">
                      <Input
                        value={token.token}
                        readOnly
                        className="min-w-0 font-mono text-xs"
                        data-testid={`agent-registration-token-value-${token.id}`}
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        onClick={() => copyText(`token:${token.id}`, token.token)}
                        aria-label={t("cp.agentRegistration.tokens.copyToken")}
                        title={t("cp.agentRegistration.tokens.copyToken")}
                      >
                        {copied === `token:${token.id}` ? (
                          <Check className="h-4 w-4" />
                        ) : (
                          <Clipboard className="h-4 w-4" />
                        )}
                      </Button>
                    </div>

                    <pre
                      className="mt-3 max-h-40 overflow-auto p-3 text-xs"
                      data-testid={`agent-registration-command-${token.id}`}
                    >
                      {token.command}
                    </pre>
                    <div className="mt-2 flex justify-end gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => copyText(`command:${token.id}`, token.command)}
                      >
                        {copied === `command:${token.id}` ? (
                          <Check className="h-4 w-4" />
                        ) : (
                          <Clipboard className="h-4 w-4" />
                        )}
                        {t("cp.agentRegistration.tokens.copyCommand")}
                      </Button>
                      {!mobileReadOnly && (
                        <Button
                          type="button"
                          variant="destructive"
                          size="sm"
                          disabled={revokeToken.isPending}
                          onClick={() => revoke(token)}
                        >
                          <Trash2 className="h-4 w-4" />
                          {t("cp.agentRegistration.tokens.revoke")}
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}

function ActiveTokenCard({
  clusterName,
  providerName,
  bind,
  token,
  onRevoke,
  revokeDisabled,
}: {
  clusterName?: string;
  providerName?: string;
  bind?: () => Promise<void>;
  token: ActiveAgentRegistrationToken;
  onRevoke?: () => void;
  revokeDisabled: boolean;
}) {
  const { t, i18n } = useTranslation();
  const [binding, setBinding] = useState(false);
  const [error, setError] = useState("");
  return (
    <div className=" border-border p-3" data-testid={`agent-registration-active-token-${token.id}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 max-w-full break-words">
          <div className="font-mono text-sm">{token.agentId}</div>
          <div className="text-xs text-muted-foreground">
            {token.siteName} ·{" "}
            <span title={token.providerOrgId}>{providerName ?? token.providerOrgId}</span>
          </div>
        </div>
        <Badge variant="default" className="max-w-full whitespace-normal text-start tabular-nums">
          {t("cp.agentRegistration.activeTokens.expiresAt", {
            time: new Date(token.expiresAt).toLocaleString(i18n?.language),
          })}
        </Badge>
      </div>
      <div className="mt-2 text-xs text-muted-foreground">
        {t("cp.agentRegistration.activeTokens.createdAt")}:{" "}
        {new Date(token.createdAt).toLocaleString(i18n?.language)}
      </div>
      <div>
        {clusterName ?? token.resourceClusterId ?? t("cp.agentRegistration.activeTokens.unbound")}
      </div>
      {bind && (
        <Button
          type="button"
          disabled={binding}
          onClick={async () => {
            setBinding(true);
            try {
              await bind();
            } catch (e) {
              setError(toUserFacingError(e, t("cp.agentRegistration.form.createFailed")));
            } finally {
              setBinding(false);
            }
          }}
        >
          {t("cp.agentRegistration.form.bindCluster")}
        </Button>
      )}
      {error && <p role="alert">{error}</p>}
      {onRevoke && (
        <div className="mt-2 flex justify-end">
          <Button
            type="button"
            variant="destructive"
            size="sm"
            data-testid={`agent-registration-active-revoke-${token.id}`}
            disabled={revokeDisabled}
            onClick={onRevoke}
          >
            <Trash2 className="h-4 w-4" />
            {t("cp.agentRegistration.tokens.revoke")}
          </Button>
        </div>
      )}
    </div>
  );
}

function ReadonlyUrlRow({
  label,
  value,
  testId,
}: {
  label: string;
  value: string;
  testId: string;
}) {
  return (
    <div className="grid gap-1 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <code className="min-w-0 [overflow-wrap:anywhere]" data-testid={testId}>
        {value}
      </code>
    </div>
  );
}
