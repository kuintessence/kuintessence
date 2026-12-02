import {
  allowedExternalPrefix,
  EnvironmentModuleSchema,
  type ModuleInventory,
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
  names,
  scope,
  inventory,
}: {
  agentId: string;
  names: string[];
  scope: readonly unknown[];
  inventory: ModuleInventory;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  return (
    <div className="space-y-2">
      <label>
        {t("cp.modules.discovered")}
        <select value={name} onChange={(e) => setName(e.target.value)}>
          <option value="">{t("cp.modules.chooseExternal")}</option>
          {names.map((n) => (
            <option key={n}>{n}</option>
          ))}
        </select>
      </label>
      {names.includes(name) && (
        <Mapping
          key={JSON.stringify([name, inventory.revision])}
          {...{ agentId, scope, inventory, name }}
        />
      )}
    </div>
  );
}

function Mapping({
  agentId,
  name,
  scope,
  inventory,
}: {
  agentId: string;
  name: string;
  scope: readonly unknown[];
  inventory: ModuleInventory;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const initial = inventory.modules.find((m) => m.name === name)?.external;
  const hints = useQuery({
    queryKey: [...scope, "inspect", name],
    queryFn: () => inspectModule(agentId, name),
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
              m.name === name &&
              m.external?.spec === initial.spec &&
              m.external.prefix === initial.prefix,
          ),
      )
      .map((h) => h.queueId),
  );
  const candidates = hints.data?.hints ?? [];
  const [prefix, setPrefix] = useState<string | undefined>(initial?.prefix);
  const [spec, setSpec] = useState(
    initial?.spec ?? name.replace(/^([a-z0-9-]+)\/(\d[\d.]*).*$/, "$1@$2"),
  );
  const selected = prefix ?? (candidates.length === 1 ? candidates[0]?.prefix : "") ?? "";
  const row = EnvironmentModuleSchema.safeParse({ name, external: { spec, prefix: selected } });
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
