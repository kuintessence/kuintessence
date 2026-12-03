import {
  allowedExternalPrefix,
  type EnvironmentModule,
  EnvironmentModuleSchema,
  type ModuleInventory,
  moduleKey,
  reconcileModuleInventory,
} from "@kuintessence/shared/browser";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { inspectModule, listNativeBuilds, saveModuleInventory } from "../../lib/cp-client";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { NativeAccessForm } from "./NativeAccessForm";

export function ScannedExternal({
  agentId,
  modules,
  scope,
  inventory,
}: {
  agentId: string;
  modules: EnvironmentModule[];
  scope: readonly unknown[];
  inventory: ModuleInventory;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const selected = modules.find((m) => moduleKey(m) === name);
  return (
    <div className="space-y-2">
      <label>
        {t("cp.modules.discovered")}
        <select value={name} onChange={(e) => setName(e.target.value)}>
          <option value="">{t("cp.modules.chooseExternal")}</option>
          {modules.map((m) => (
            <option key={moduleKey(m)}>{moduleKey(m)}</option>
          ))}
        </select>
      </label>
      <BatchMappings
        key={JSON.stringify([inventory.revision, modules.map(moduleKey)])}
        {...{ agentId, modules, inventory, scope }}
      />
      {selected && (
        <Mapping
          key={JSON.stringify([name, inventory.revision])}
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
  agentId,
  binding,
  scope,
  inventory,
}: {
  agentId: string;
  binding: EnvironmentModule;
  scope: readonly unknown[];
  inventory: ModuleInventory;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { name } = binding;
  const initial = inventory.modules.find((m) => moduleKey(m) === moduleKey(binding))?.external;
  const hints = useQuery({
    queryKey: [...scope, "inspect", moduleKey(binding)],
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
        revision: inventory.revision,
        modules: reconcileModuleInventory(inventory.modules, [row.data]).modules,
      });
      qc.setQueryData(scope, saved);
    },
  });
  return (
    <fieldset className="space-y-2">
      <legend>{t(initial ? "cp.modules.registered" : "cp.modules.register")}</legend>
      <label>
        Spack spec
        <Input value={spec} onChange={(e) => setSpec(e.target.value)} />
      </label>
      <label>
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

function BatchMappings({
  agentId,
  modules,
  inventory,
  scope,
}: {
  agentId: string;
  modules: EnvironmentModule[];
  inventory: ModuleInventory;
  scope: readonly unknown[];
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const registered = new Set(inventory.modules.filter((m) => m.external).map(moduleKey));
  const pending = modules.filter((m) => !registered.has(moduleKey(m)));
  const [offset, setOffset] = useState(0);
  const [excluded, setExcluded] = useState<string[]>([]);
  const preview = useMutation({
    mutationFn: async () => {
      const occurrences = new Map<string, number>();
      for (const m of reconcileModuleInventory(inventory.modules, modules).modules) {
        const spec = m.external?.spec ?? inferredSpec(m.name);
        if (spec) {
          const key = moduleKey({ ...m, name: spec });
          occurrences.set(key, (occurrences.get(key) ?? 0) + 1);
        }
      }
      const results = [];
      for (const m of pending.slice(offset, offset + 20)) {
        try {
          const result = await inspectModule(agentId, m.name, m.scope ?? []);
          const spec = inferredSpec(m.name);
          const unique = !!spec && occurrences.get(moduleKey({ ...m, name: spec })) === 1;
          const hint = result.hints.length === 1 ? result.hints[0] : undefined;
          const row = EnvironmentModuleSchema.safeParse({
            ...m,
            external: { spec, prefix: hint?.prefix },
          });
          results.push({
            key: moduleKey(m),
            row: unique && row.success && hint?.probes.length ? row.data : null,
            reason:
              !unique && spec
                ? t("cp.modules.specConflict", { spec })
                : result.hints.map((h) => h.prefix).join(", "),
          });
        } catch (error) {
          results.push({
            key: moduleKey(m),
            row: null,
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return results;
    },
  });
  const selected = (preview.data ?? []).flatMap((r) =>
    r.row && !excluded.includes(r.key) ? [r.row] : [],
  );
  const save = useMutation({
    mutationFn: () =>
      saveModuleInventory(agentId, {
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
        disabled={preview.isPending || save.isPending}
        onClick={() => {
          setExcluded([]);
          preview.mutate();
        }}
      >
        {t("cp.modules.previewBatch")}
      </Button>
      {preview.data?.map((r) => (
        <div key={r.key}>
          {r.row ? (
            <label>
              <input
                type="checkbox"
                checked={!excluded.includes(r.key)}
                onChange={(e) =>
                  setExcluded(
                    e.target.checked ? excluded.filter((k) => k !== r.key) : [...excluded, r.key],
                  )
                }
              />{" "}
              {r.key} · {r.row.external?.spec} · {r.row.external?.prefix}
            </label>
          ) : (
            <span>
              {r.key} · {t("cp.modules.reviewMapping")} {r.reason}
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
            preview.reset();
            setExcluded([]);
            setOffset(offset + step);
          }}
        >
          {t(step < 0 ? "cp.modules.previousPage" : "cp.modules.nextPage")}
        </Button>
      ))}
      {save.error && <p role="alert">{save.error.message}</p>}
    </details>
  );
}
