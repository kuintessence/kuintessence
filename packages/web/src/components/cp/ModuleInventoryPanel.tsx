import {
  allowedExternalPrefix,
  type EnvironmentModule,
  type ModuleInventory,
  moduleKey,
  parseModuleList,
  reconcileModuleInventory,
  spackModulePackages,
} from "@kuintessence/shared/browser";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useMemo, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { useActiveOrganizationId } from "../../lib/active-organization";
import { getAuthState, subscribeAuthState } from "../../lib/auth";
import {
  applyNativeBuild,
  CpApiError,
  type CpNativeBuild,
  type CpNativeProfile,
  type CpNativeTrial,
  getModuleInventory,
  inspectModule,
  listNativeBuilds,
  listNativeHistory,
  listNativeTrials,
  type NativeBuildIntent,
  type NativeTrialIntent,
  runNativeTrial,
  saveModuleInventory,
  submitNativeBuild,
} from "../../lib/cp-client";
import { Button } from "../ui/button";
import { Input, Textarea } from "../ui/input";
import { UnsavedChangesDialog } from "../ui/unsaved-changes-dialog";
import { ModuleScanPanel } from "./ModuleScanPanel";
import { NativeAccessForm } from "./NativeAccessForm";

function lines(modules: EnvironmentModule[]) {
  return modules
    .map((m) =>
      m.external ? [moduleKey(m), m.external.spec, m.external.prefix].join("\t") : moduleKey(m),
    )
    .join("\n");
}

export function ModuleInventoryPanel({
  agentId,
  canManage,
}: {
  agentId: string;
  canManage: boolean;
}) {
  const org = useActiveOrganizationId();
  const auth = useSyncExternalStore(subscribeAuthState, () => getAuthState().revision);
  const queryKey = ["cp", "module-inventory", org, auth, agentId];
  const q = useQuery({ queryKey, queryFn: ({ signal }) => getModuleInventory(agentId, signal) });
  const qc = useQueryClient();
  const { t } = useTranslation();
  if (q.isError)
    return (
      <div role="alert">
        {q.error.message}{" "}
        <Button type="button" onClick={() => q.refetch()}>
          {t("cp.modules.reload")}
        </Button>
      </div>
    );
  if (!q.data) return <p role="status">{t("cp.modules.loading")}</p>;
  return (
    <div className="space-y-4" key={JSON.stringify(queryKey)}>
      <Editor
        inventory={q.data}
        canManage={canManage}
        save={async (input) => {
          const saved = await saveModuleInventory(agentId, input);
          qc.setQueryData(queryKey, saved);
        }}
        reload={async () => {
          const result = await q.refetch({ throwOnError: true });
          return result.data;
        }}
      />
      <ModuleScanPanel
        agentId={agentId}
        canManage={canManage}
        scope={queryKey}
        inventory={q.data}
      />
      <NativeBuilds inventory={q.data} agentId={agentId} canManage={canManage} scope={queryKey} />
    </div>
  );
}

function Editor({
  inventory,
  canManage,
  save,
  reload,
}: {
  inventory: ModuleInventory;
  canManage: boolean;
  save: (input: ModuleInventory) => Promise<void>;
  reload: () => Promise<ModuleInventory | undefined>;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<{ revision: number; text: string } | null>(null);
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  const text = draft?.text ?? lines(inventory.modules);
  const preview = useMemo(() => {
    try {
      return { modules: parseModuleList(text), error: "" };
    } catch (e) {
      return { modules: [], error: String(e instanceof Error ? e.message : e) };
    }
  }, [text]);
  const mutation = useMutation({
    mutationFn: save,
    onSuccess: () => {
      setDraft(null);
      setError("");
    },
  });
  const busy = reading || mutation.isPending;
  function edit(value: string) {
    setError("");
    setDraft({ revision: draft?.revision ?? inventory.revision, text: value });
  }
  async function mergeFile(file: File) {
    setReading(true);
    try {
      if (file.size > 2_000_000) throw new Error(t("cp.modules.fileLimit"));
      const merged = reconcileModuleInventory(
        parseModuleList(text),
        parseModuleList(await file.text()),
      );
      edit(lines(merged.modules));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setReading(false);
    }
  }
  function download() {
    const url = URL.createObjectURL(
      new Blob([`${JSON.stringify(spackModulePackages(inventory.modules), null, 2)}\n`], {
        type: "application/yaml",
      }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "packages.yaml";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <div className="space-y-2 text-sm">
      <p>{t("cp.modules.help")}</p>
      <UnsavedChangesDialog
        title={t("cp.modules.title")}
        changed={() => busy || (draft !== null && draft.text !== lines(inventory.modules))}
        saving={busy}
      />
      <Textarea
        aria-label={t("cp.modules.title")}
        value={text}
        onChange={(e) => edit(e.target.value)}
        readOnly={!canManage || busy}
        rows={6}
        className="font-mono"
      />
      <p aria-live="polite">
        {t("cp.modules.count", {
          count: preview.modules.length,
          external: preview.modules.filter((m) => m.external).length,
        })}
      </p>
      {canManage && (
        <label className="block">
          {t("cp.modules.merge")}
          <Input
            type="file"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void mergeFile(file);
            }}
          />
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        {canManage && (
          <Button
            type="button"
            disabled={!draft || busy || !!preview.error}
            onClick={() => {
              if (draft) mutation.mutate({ revision: draft.revision, modules: preview.modules });
            }}
          >
            {t("cp.modules.save")}
          </Button>
        )}
        {draft && (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={async () => {
              try {
                await reload();
                setDraft(null);
                setError("");
                mutation.reset();
              } catch (e) {
                setError(String(e));
              }
            }}
          >
            {t("cp.modules.reload")}
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          disabled={!!draft || !inventory.modules.some((m) => m.external)}
          onClick={download}
        >
          {t("cp.modules.export")}
        </Button>
      </div>
      {(error || preview.error || mutation.error) && (
        <p role="alert">{error || preview.error || mutation.error?.message}</p>
      )}
    </div>
  );
}

function NativeBuilds({
  inventory,
  agentId,
  canManage,
  scope,
}: {
  agentId: string;
  canManage: boolean;
  scope: readonly unknown[];
  inventory: ModuleInventory;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: [...scope, "native-builds"],
    queryFn: ({ signal }) => listNativeBuilds(agentId, signal),
    refetchInterval: (query) =>
      [...(query.state.data?.history ?? []), ...(query.state.data?.trials ?? [])].some(
        (h) => !["completed", "failed", "cancelled", "canceled"].includes(h.status),
      )
        ? 5000
        : false,
  });
  const pendingKey = JSON.stringify(["native-submit", ...scope]);
  type Intent = NativeTrialIntent | NativeBuildIntent;
  type Pending = { requestId: string; intent: Intent };
  const [pending, setPending] = useState<Pending | null>(() => {
    const saved = sessionStorage.getItem(pendingKey);
    return saved ? JSON.parse(saved) : null;
  });
  const refreshConflict = (error: Error) => {
    if (error instanceof CpApiError && error.status === 409)
      return qc.invalidateQueries({ queryKey: scope });
  };
  const run = useMutation({
    onError: refreshConflict,
    mutationFn: async (input: Intent | "resume") => {
      const stored = sessionStorage.getItem(pendingKey);
      const previous: Pending | null = stored ? JSON.parse(stored) : null;
      const intent = input === "resume" ? previous?.intent : input;
      if (!intent || (previous && JSON.stringify(intent) !== JSON.stringify(previous.intent)))
        throw new Error(t("cp.modules.resumeFirst"));
      const request = previous ?? { requestId: crypto.randomUUID(), intent };
      sessionStorage.setItem(pendingKey, JSON.stringify(request));
      setPending(request);
      try {
        const result =
          "jobId" in intent
            ? await runNativeTrial(agentId, intent, request.requestId)
            : await submitNativeBuild(agentId, intent, request.requestId);
        sessionStorage.removeItem(pendingKey);
        setPending(null);
        return result;
      } catch (error) {
        if (error instanceof CpApiError && [400, 403, 409, 422].includes(error.status)) {
          sessionStorage.removeItem(pendingKey);
          setPending(null);
        }
        throw error;
      }
    },
    retry: false,
    onSuccess: async () => {
      await Promise.all([
        q.refetch(),
        qc.invalidateQueries({ queryKey: [...scope, "trial-history"] }),
      ]);
    },
  });
  const apply = useMutation({
    onError: refreshConflict,
    mutationFn: (profile: CpNativeProfile) => applyNativeBuild(agentId, profile),
    onSuccess: async () => {
      await q.refetch();
      if (browse) await pages.refetch();
    },
  });
  const [browse, setBrowse] = useState(false),
    [offset, setOffset] = useState(0),
    [queue, setQueue] = useState(""),
    [verified, setVerified] = useState(false);
  const pages = useQuery({
    queryKey: [...scope, "native-history", offset, queue, verified],
    enabled: browse,
    queryFn: ({ signal }) => listNativeHistory(agentId, offset, queue, verified, signal),
  });
  if (q.error) return <p role="alert">{q.error.message}</p>;
  const history = q.data?.history ?? [];
  if (!q.data) return null;

  function upstreamChecks(plan: CpNativeBuild, baseJobId?: string) {
    if (!plan.trees?.length) return null;
    return (
      <fieldset key={plan.revision}>
        <legend>{t("cp.modules.upstream")}</legend>
        {plan.trees.map((tree) => (
          <Button
            key={tree}
            type="button"
            disabled={!baseJobId || !canManage || run.isPending}
            onClick={() =>
              baseJobId &&
              run.mutate({ spec: plan.spec, revision: plan.revision, upstream: tree, baseJobId })
            }
          >
            {tree}
          </Button>
        ))}
        {!baseJobId && <p>{t("cp.modules.baseFirst")}</p>}
      </fieldset>
    );
  }

  return (
    <section className="space-y-3">
      <h4>{t("cp.modules.native")}</h4>
      {pending && canManage && (
        <Button disabled={run.isPending} onClick={() => run.mutate("resume")}>
          {t("cp.modules.resumeSubmission")} ·{" "}
          {"jobId" in pending.intent ? pending.intent.sample : pending.intent.spec}
        </Button>
      )}
      {!q.data.items.length && <p>{t("cp.modules.noRecipes")}</p>}
      {canManage && (
        <NativeAccessForm
          agentId={agentId}
          records={(q.data.accessRequests ?? []).filter((r) => r.kind === "site")}
          refresh={() => void q.refetch()}
        />
      )}
      {q.data?.items.map((plan) => {
        const base = history.find(
          (h) =>
            h.verified && !h.upstream && h.revision === plan.revision && h.queueId === plan.queueId,
        );
        return (
          <details key={plan.revision}>
            <summary>
              {plan.spec} · {plan.queueId} {plan.grantTarget && ` · ${plan.grantTarget}`}
            </summary>
            <dl className="break-all">
              <dt>{t("cp.modules.release")}</dt>
              <dd>{plan.manifest}</dd>
              <dt>{t("cp.modules.lock")}</dt>
              <dd>{plan.lockDigest}</dd>
              <dt>{t("cp.modules.profile")}</dt>
              <dd>{plan.revision}</dd>
            </dl>
            <ul>
              {plan.files?.map((f) => (
                <li key={f.name} className="break-all">
                  {f.name} · {f.size.toLocaleString()} B · {f.sha256}
                </li>
              ))}
            </ul>
            <pre className="whitespace-pre-wrap break-all">
              {JSON.stringify(spackModulePackages(plan.modules ?? []), null, 2)}
            </pre>
            {canManage && (
              <Button
                type="button"
                disabled={run.isPending}
                onClick={() => run.mutate({ spec: plan.spec, revision: plan.revision })}
              >
                {t("cp.modules.approve")}
              </Button>
            )}
            {canManage && plan.acceptsRequests && (
              <NativeAccessForm
                agentId={agentId}
                base={plan.revision}
                records={(q.data.accessRequests ?? []).filter((r) => r.base === plan.revision)}
                refresh={() => void q.refetch()}
              />
            )}
            {!!plan.externalRoots?.length && canManage && (
              <ExternalChecksForm
                key={inventory.revision}
                agentId={agentId}
                scope={scope}
                modules={inventory.modules.filter(
                  (m) =>
                    m.external &&
                    plan.externalRoots.some((r) => allowedExternalPrefix(m.external?.prefix, r)),
                )}
                busy={run.isPending}
                submit={(externals) =>
                  run.mutate({ spec: plan.spec, revision: plan.revision, externals })
                }
              />
            )}
            {upstreamChecks(plan, base?.jobId)}
          </details>
        );
      })}
      <label>
        <input type="checkbox" checked={browse} onChange={(e) => setBrowse(e.target.checked)} />
        {t("cp.modules.browseHistory")}
      </label>
      {browse && (
        <fieldset>
          <label className="kq-form-field">
            {t("cp.modules.environmentQueue")}
            <select
              value={queue}
              onChange={(e) => {
                setQueue(e.target.value);
                setOffset(0);
              }}
            >
              <option value="">{t("cp.modules.allQueues")}</option>
              {(pages.data?.queues ?? (queue ? [queue] : [])).map((q) => (
                <option key={q}>{q}</option>
              ))}
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={verified}
              onChange={(e) => {
                setVerified(e.target.checked);
                setOffset(0);
              }}
            />
            {t("cp.modules.verified")}
          </label>
          <Button disabled={!offset} onClick={() => setOffset(offset - 50)}>
            {t("cp.modules.previousPage")}
          </Button>{" "}
          {1 + offset / 50}{" "}
          <Button disabled={!pages.data?.more} onClick={() => setOffset(offset + 50)}>
            {t("cp.modules.nextPage")}
          </Button>
          {pages.error && <p role="alert">{pages.error.message}</p>}
          {pages.isLoading && <p role="status">{t("cp.modules.loading")}</p>}
        </fieldset>
      )}
      {(browse ? (pages.data?.items ?? []) : history).map((h) => (
        <div key={h.jobId} className="space-y-1 border-t py-2">
          <Link to="/jobs/$jobId" params={{ jobId: h.jobId }}>
            {h.spec} · {h.queueId} · {h.schedulerJobId ?? h.jobId}
          </Link>
          <p>
            {h.status} ·{" "}
            {h.active
              ? t("cp.modules.active")
              : h.verified
                ? t("cp.modules.verified")
                : t("cp.modules.unverified")}
          </p>
          {h.verified && h.kind === "externals" && (
            <p>
              {t("cp.modules.moduleProbePassed")} · {h.bindings?.map(moduleKey).join(", ")}
            </p>
          )}
          {canManage &&
            h.verified &&
            h.samples?.map((label) => (
              <Button
                key={label}
                disabled={run.isPending}
                onClick={() => run.mutate({ jobId: h.jobId, sample: label })}
              >
                {t("cp.modules.trial")} ·{" "}
                {label === "activation" ? t("cp.modules.activation") : label}
              </Button>
            ))}
          <TrialHistory
            agentId={agentId}
            scope={scope}
            profile={h.jobId}
            recent={(q.data.trials ?? []).filter((r) => r.profile === h.jobId)}
          />
          {browse &&
            h.verified &&
            h.kind === "build" &&
            q.data?.items
              .filter((plan) => plan.queueId === h.queueId && plan.revision === h.revision)
              .map((plan) => upstreamChecks(plan, h.jobId))}
          {h.upstream && <p>{h.upstream}</p>}
          {h.verified && h.canApply === false && <p>{t("cp.modules.reverifyProfile")}</p>}
          {h.verified && h.canApply !== false && !h.active && canManage && (
            <Button disabled={apply.isPending} onClick={() => apply.mutate(h)}>
              {t("cp.modules.apply")}
            </Button>
          )}
          {h.activation && (
            <details>
              <summary>{t("cp.modules.use")}</summary>
              <pre className="whitespace-pre-wrap break-all">
                {JSON.stringify(
                  { nativeProfileJobId: h.jobId, schedulingStrategy: { queueId: h.queueId } },
                  null,
                  2,
                )}
              </pre>
              <pre className="whitespace-pre-wrap break-all">{h.activation}</pre>
            </details>
          )}
        </div>
      ))}
      {run.data && (
        <Link to="/jobs/$jobId" params={{ jobId: run.data.id }}>
          {t("cp.modules.job")} {run.data.id}
        </Link>
      )}
      {(run.error || apply.error) && <p role="alert">{(run.error ?? apply.error)?.message}</p>}
    </section>
  );
}

function TrialHistory({
  agentId,
  scope,
  profile,
  recent,
}: {
  agentId: string;
  scope: readonly unknown[];
  profile: string;
  recent: CpNativeTrial[];
}) {
  const { t } = useTranslation();
  const [offset, setOffset] = useState<number | null>(null);
  const history = useQuery({
    queryKey: [...scope, "trial-history", profile, offset],
    enabled: offset !== null,
    queryFn: ({ signal }) => listNativeTrials(agentId, profile, offset ?? 0, signal),
    refetchInterval: (query) =>
      query.state.data?.items.some(
        (r) => !["completed", "failed", "cancelled", "canceled"].includes(r.status),
      )
        ? 5000
        : false,
  });
  return (
    <>
      {(offset === null ? recent : (history.data?.items ?? [])).map((r) => (
        <div key={r.id}>
          <Link to="/jobs/$jobId" params={{ jobId: r.id }}>
            {t("cp.modules.trial")} · {r.slurm ?? r.id} · {r.status}
          </Link>
          {r.sample && (
            <div className="whitespace-pre-wrap break-all">
              <strong>
                {r.sample.sample === "activation" ? t("cp.modules.activation") : r.sample.sample}
              </strong>{" "}
              ·{" "}
              {t(
                r.sample.passed && r.status === "completed"
                  ? "cp.modules.passed"
                  : "cp.modules.notPassed",
              )}
              <p>
                {t("cp.modules.expected")} {r.sample.expected}
              </p>
              <p>
                {t("cp.modules.actual")} {r.sample.actual}
              </p>
            </div>
          )}
        </div>
      ))}
      <Button
        type="button"
        aria-expanded={offset !== null}
        onClick={() => setOffset(offset === null ? 0 : null)}
      >
        {t("cp.modules.trialHistory")}
      </Button>
      {offset !== null && (
        <div>
          {history.isLoading && <p role="status">{t("cp.modules.loading")}</p>}
          {history.error && <p role="alert">{history.error.message}</p>}
          {history.data && !history.data.items.length && <p>{t("cp.modules.noTrials")}</p>}
          {(offset > 0 || history.data?.more) && (
            <>
              <Button disabled={!offset} onClick={() => setOffset(offset - 50)}>
                {t("cp.modules.previousPage")}
              </Button>
              {1 + offset / 50}
              <Button disabled={!history.data?.more} onClick={() => setOffset(offset + 50)}>
                {t("cp.modules.nextPage")}
              </Button>
            </>
          )}
        </div>
      )}
    </>
  );
}

function ExternalChecksForm({
  agentId,
  scope,
  modules,
  busy,
  submit,
}: {
  agentId: string;
  scope: readonly unknown[];
  modules: EnvironmentModule[];
  busy: boolean;
  submit: (checks: (EnvironmentModule & { probe: string })[]) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [probes, setProbes] = useState<Record<string, string>>({});
  const probeKey = (m: EnvironmentModule) =>
    JSON.stringify([moduleKey(m), m.external?.spec, m.external?.prefix]);
  const selectedModule = modules.find((m) => probeKey(m) === name);
  const hints = useQuery({
    queryKey: [...scope, "inspect", name],
    enabled: !!selectedModule,
    queryFn: () => inspectModule(agentId, selectedModule?.name ?? "", selectedModule?.scope ?? []),
    retry: false,
  });
  const suggestions =
    hints.data?.hints.find((h) => h.prefix === selectedModule?.external?.prefix)?.probes ?? [];
  if (!modules.length) return <p>{t("cp.modules.noExternal")}</p>;
  const checks = modules
    .filter((m) => Object.hasOwn(probes, probeKey(m)))
    .map((m) => ({ ...m, probe: probes[probeKey(m)] ?? "" }));
  return (
    <fieldset className="space-y-2">
      <legend>{t("cp.modules.verifyExternal")}</legend>
      <select
        aria-label={t("cp.modules.verifyExternal")}
        value={name}
        onChange={(e) => {
          const selected = e.target.value;
          setName(selected);
          if (selected) setProbes({ ...probes, [selected]: probes[selected] ?? "" });
        }}
      >
        <option value="">{t("cp.modules.chooseExternal")}</option>
        {modules.map((m) => (
          <option key={moduleKey(m)} value={probeKey(m)}>
            {moduleKey(m)} · {m.external?.spec} · {m.external?.prefix}
          </option>
        ))}
      </select>
      {checks.map((c) => (
        <div key={moduleKey(c)}>
          <label className="kq-form-field">
            {moduleKey(c)} · {t("cp.modules.probe")}
            <Input
              value={c.probe}
              placeholder="bin/example"
              onChange={(e) => setProbes({ ...probes, [probeKey(c)]: e.target.value })}
            />
          </label>
          {probeKey(c) === name &&
            suggestions.map((probe) => (
              <Button
                key={probe}
                variant="outline"
                onClick={() => setProbes({ ...probes, [name]: probe })}
              >
                {probe}
              </Button>
            ))}
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              const next = { ...probes };
              delete next[probeKey(c)];
              setProbes(next);
              setName("");
            }}
          >
            {t("cp.modules.removeCheck")}
          </Button>
        </div>
      ))}
      <Button
        type="button"
        disabled={
          busy ||
          !checks.length ||
          checks.some((c) => !c.probe) ||
          new Set(checks.map((c) => c.name)).size !== checks.length
        }
        onClick={() => submit(checks)}
      >
        {t("cp.modules.verifyExternal")}
      </Button>
    </fieldset>
  );
}
