import {
  allowedExternalPrefix,
  type EnvironmentModule,
  EnvironmentModuleSchema,
  type ModuleInventory,
  moduleKey,
  reconcileModuleInventory,
} from "@kuintessence/shared/browser";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { inspectModule, listNativeBuilds, saveModuleInventory } from "../../lib/cp-client";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { NativeAccessForm } from "./NativeAccessForm";

export function ScannedExternal({
  agentId,
  modules,
  observedAt,
  scope,
  inventory,
}: {
  agentId: string;
  modules: EnvironmentModule[];
  observedAt?: string | null;
  scope: readonly unknown[];
  inventory: ModuleInventory;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const selected = modules.find((m) => moduleKey(m) === name);
  return (
    <div className="space-y-2">
      <label className="kq-form-field">
        {t("cp.modules.discovered")}
        <select value={name} onChange={(e) => setName(e.target.value)}>
          <option value="">{t("cp.modules.chooseExternal")}</option>
          {modules.map((m) => (
            <option key={moduleKey(m)}>{moduleKey(m)}</option>
          ))}
        </select>
      </label>
      <BatchMappings
        key={JSON.stringify([scope, observedAt])}
        observedAt={observedAt ?? null}
        {...{ agentId, modules, inventory, scope }}
      />
      {selected && (
        <Mapping
          key={JSON.stringify([name, inventory.revision, observedAt])}
          observedAt={observedAt}
          {...{ agentId, scope, inventory, binding: selected }}
        />
      )}
    </div>
  );
}

function inferredSpec(name: string) {
  const match = /^([a-z0-9][a-z0-9-]*)\/(\d+(?:\.\d+)*)(?:_[\w.-]+)?$/.exec(name);
  return match ? `${match[1]}@${match[2]}` : undefined;
}

function Mapping({
  observedAt,
  agentId,
  binding,
  scope,
  inventory,
}: {
  agentId: string;
  binding: EnvironmentModule;
  observedAt?: string | null;
  scope: readonly unknown[];
  inventory: ModuleInventory;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { name } = binding;
  const initial = inventory.modules.find((m) => moduleKey(m) === moduleKey(binding))?.external;
  const hints = useQuery({
    queryKey: [...scope, "inspect", moduleKey(binding), observedAt],
    queryFn: () => inspectModule(agentId, name, binding.scope ?? []),
    retry: false,
  });
  const catalog = useQuery({
    queryKey: [...scope, "native-builds"],
    queryFn: () => listNativeBuilds(agentId),
  });
  const verified = new Set(
    catalog.data?.history
      ?.filter(
        (h) =>
          initial &&
          h.verified &&
          h.kind === "externals" &&
          h.bindings?.some(
            (m) =>
              moduleKey(m) === moduleKey(binding) &&
              m.external?.spec === initial.spec &&
              m.external.prefix === initial.prefix,
          ),
      )
      .map((h) => h.queueId),
  );
  const candidates = hints.data?.hints ?? [];
  const [prefix, setPrefix] = useState<string | undefined>(initial?.prefix);
  const [spec, setSpec] = useState(initial?.spec ?? inferredSpec(name) ?? name);
  const selected = prefix ?? (candidates.length === 1 ? candidates[0]?.prefix : "") ?? "";
  const row = EnvironmentModuleSchema.safeParse({
    ...binding,
    external: { spec, prefix: selected },
  });
  const mutation = useMutation({
    mutationFn: async () => {
      if (!row.success) throw new Error(t("cp.modules.invalidMapping"));
      const saved = await saveModuleInventory(agentId, {
        scanAttempt: observedAt ?? undefined,
        revision: inventory.revision,
        modules: reconcileModuleInventory(inventory.modules, [row.data]).modules,
      });
      qc.setQueryData(scope, saved);
    },
  });
  return (
    <fieldset className="space-y-2">
      <legend>{t(initial ? "cp.modules.registered" : "cp.modules.register")}</legend>
      <label className="kq-form-field">
        Spack spec
        <Input value={spec} onChange={(e) => setSpec(e.target.value)} />
      </label>
      <label className="kq-form-field">
        {t("cp.modules.prefix")}
        <Input value={selected} onChange={(e) => setPrefix(e.target.value)} />
      </label>
      {candidates.map((c) => (
        <Button key={c.prefix} variant="outline" onClick={() => setPrefix(c.prefix)}>
          {c.prefix} · {c.evidence}
        </Button>
      ))}
      {hints.isLoading && <p role="status">{t("cp.modules.loading")}</p>}
      {hints.error && <p role="alert">{hints.error.message}</p>}
      <Button
        disabled={
          !row.success ||
          mutation.isPending ||
          (spec === initial?.spec && selected === initial.prefix)
        }
        onClick={() => mutation.mutate()}
      >
        {t("cp.modules.save")}
      </Button>
      {verified.size > 0 && (
        <p>
          {t("cp.modules.verified")} · {[...verified].join(", ")}
        </p>
      )}
      {initial &&
        catalog.data?.items
          .filter(
            (plan) =>
              plan.acceptsRequests &&
              !catalog.data.items.some(
                (other) =>
                  other.queueId === plan.queueId &&
                  other.externalRoots?.some((root) => allowedExternalPrefix(initial.prefix, root)),
              ),
          )
          .map((plan) => (
            <div key={plan.revision}>
              {plan.spec} · {plan.queueId}
              <NativeAccessForm
                initialTarget={initial.prefix}
                agentId={agentId}
                base={plan.revision}
                records={(catalog.data.accessRequests ?? []).filter(
                  (r) => r.base === plan.revision && r.target === initial.prefix,
                )}
                refresh={() => void catalog.refetch()}
              />
            </div>
          ))}
      {mutation.error && <p role="alert">{mutation.error.message}</p>}
    </fieldset>
  );
}

type Inspection = {
  row: EnvironmentModule | null;
  reason: string;
  detail?: string;
};
type Progress = {
  observedAt: string | null;
  offset: number;
  inspected: Record<string, Inspection>;
  excluded: string[];
};

function BatchMappings({
  agentId,
  modules,
  inventory,
  observedAt,
  scope,
}: {
  agentId: string;
  modules: EnvironmentModule[];
  inventory: ModuleInventory;
  observedAt: string | null;
  scope: readonly unknown[];
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const registered = new Set(inventory.modules.filter((m) => m.external).map(moduleKey));
  const pending = modules.filter((m) => !registered.has(moduleKey(m)));
  const storageKey = JSON.stringify(["external-review", agentId, ...scope]);
  const [progress, setProgress] = useState<Progress>(() => {
    const empty: Progress = { observedAt, offset: 0, inspected: {}, excluded: [] };
    const raw = sessionStorage.getItem(storageKey);
    if (!raw) return empty;
    try {
      const parsed: Progress = JSON.parse(raw);
      return parsed.observedAt === observedAt &&
        parsed.inspected &&
        Array.isArray(parsed.excluded) &&
        Number.isSafeInteger(parsed.offset) &&
        parsed.offset >= 0
        ? parsed
        : empty;
    } catch {
      return empty;
    }
  });
  const latest = useRef(progress);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [storageError, setStorageError] = useState(false);
  function persist(change: Partial<Progress>) {
    const next = { ...latest.current, ...change };
    latest.current = next;
    setProgress(next);
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(next));
      setStorageError(false);
    } catch {
      setStorageError(true);
    }
  }
  const occurrences = new Map<string, number>();
  for (const m of reconcileModuleInventory(inventory.modules, modules).modules) {
    const spec = m.external?.spec ?? inferredSpec(m.name);
    if (spec) {
      const key = moduleKey({ ...m, name: spec });
      occurrences.set(key, (occurrences.get(key) ?? 0) + 1);
    }
  }
  const offset = Math.min(Math.floor(Math.max(0, pending.length - 1) / 20) * 20, progress.offset);
  const page = pending.slice(offset, offset + 20);
  function result(m: EnvironmentModule): Inspection | undefined {
    if (!Object.hasOwn(progress.inspected, moduleKey(m))) return undefined;
    const inspected = progress.inspected[moduleKey(m)];
    if (!inspected) return undefined;
    const spec = inferredSpec(m.name);
    if (spec && occurrences.get(moduleKey({ ...m, name: spec })) !== 1)
      return { row: null, reason: "specConflict", detail: spec };
    return inspected;
  }
  const preview = useMutation({
    mutationFn: async (retry: boolean) => {
      for (const m of page) {
        if (!mounted.current) return;
        const old = result(m);
        if (retry ? !old || old.row : !!old) continue;
        let item: Inspection;
        try {
          const { hints } = await inspectModule(agentId, m.name, m.scope ?? []);
          const spec = inferredSpec(m.name);
          const hint = hints.length === 1 ? hints[0] : undefined;
          const row = EnvironmentModuleSchema.safeParse({
            ...m,
            external: { spec, prefix: hint?.prefix },
          });
          item =
            row.success && hint?.probes.length
              ? { row: row.data, reason: "" }
              : {
                  row: null,
                  reason: !spec
                    ? "missingVersion"
                    : !hints.length
                      ? "missingPrefix"
                      : hints.length > 1
                        ? "manyPrefixes"
                        : !hint?.probes.length
                          ? "missingProbe"
                          : "invalidMapping",
                  detail: hints.map((h) => h.prefix).join(", "),
                };
        } catch (error) {
          item = {
            row: null,
            reason: "inspectFailed",
            detail: error instanceof Error ? error.message : String(error),
          };
        }
        if (!mounted.current) return;
        persist({ inspected: { ...latest.current.inspected, [moduleKey(m)]: item } });
      }
    },
  });
  const results = page.flatMap((m) => {
    const inspection = result(m);
    return inspection ? [{ key: moduleKey(m), ...inspection }] : [];
  });
  const excluded = progress.excluded;
  const selected = results.flatMap((r) => (r.row && !excluded.includes(r.key) ? [r.row] : []));
  const save = useMutation({
    mutationFn: () =>
      saveModuleInventory(agentId, {
        scanAttempt: observedAt ?? undefined,
        revision: inventory.revision,
        modules: reconcileModuleInventory(inventory.modules, selected).modules,
      }),
    onSuccess: (r) => qc.setQueryData(scope, r),
  });
  if (!pending.length) return null;
  return (
    <details>
      <summary>{t("cp.modules.bulk")}</summary>
      <p>
        {offset + 1}–{Math.min(offset + 20, pending.length)} / {pending.length}
      </p>
      <Button
        disabled={preview.isPending || save.isPending || results.length === page.length}
        onClick={() => preview.mutate(false)}
      >
        {t("cp.modules.previewBatch")}
      </Button>
      {results.some((r) => !r.row) && (
        <Button disabled={preview.isPending || save.isPending} onClick={() => preview.mutate(true)}>
          {t("cp.modules.retryReview")}
        </Button>
      )}
      {storageError && <p role="alert">{t("cp.modules.reviewStorageFull")}</p>}
      {results.map((r) => (
        <div key={r.key}>
          {r.row ? (
            <label>
              <input
                type="checkbox"
                checked={!excluded.includes(r.key)}
                onChange={(e) =>
                  persist({
                    excluded: e.target.checked
                      ? excluded.filter((k) => k !== r.key)
                      : [...excluded, r.key],
                  })
                }
              />{" "}
              {r.key} · {r.row.external?.spec} · {r.row.external?.prefix}
            </label>
          ) : (
            <span>
              {r.key} · {t("cp.modules.reviewMapping")} ·{" "}
              {t(`cp.modules.${r.reason}`, { spec: r.detail })}{" "}
              {r.reason !== "specConflict" && r.detail}
            </span>
          )}
        </div>
      ))}
      <Button
        disabled={!selected.length || preview.isPending || save.isPending}
        onClick={() => save.mutate()}
      >
        {t("cp.modules.confirmBatch", { count: selected.length })}
      </Button>
      {[-20, 20].map((step) => (
        <Button
          key={step}
          disabled={
            preview.isPending ||
            save.isPending ||
            offset + step < 0 ||
            offset + step >= pending.length
          }
          onClick={() => {
            persist({ offset: offset + step });
          }}
        >
          {t(step < 0 ? "cp.modules.previousPage" : "cp.modules.nextPage")}
        </Button>
      ))}
      {save.error && <p role="alert">{save.error.message}</p>}
    </details>
  );
}
