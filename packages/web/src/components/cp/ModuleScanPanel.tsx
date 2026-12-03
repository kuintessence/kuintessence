import { type ModuleInventory, type ModuleScanView, moduleKey } from "@kuintessence/shared/browser";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getModuleScan, requestModuleScan, saveModuleScan } from "../../lib/cp-client";
import { Button } from "../ui/button";
import { Input, Textarea } from "../ui/input";

import { ScannedExternal } from "./ScannedExternal";

export function ModuleScanPanel({
  agentId,
  canManage,
  scope,
  inventory,
}: {
  agentId: string;
  canManage: boolean;
  scope: readonly unknown[];
  inventory: ModuleInventory;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const key = [...scope, "scan"];
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => getModuleScan(agentId, signal),
    enabled: open,
    refetchInterval: open ? 5000 : false,
  });
  const last = q.data?.lastAttempt;
  const lastSeen = useRef<string | null>(null);
  useEffect(() => {
    if (last && lastSeen.current !== last) {
      lastSeen.current = last;
      void qc.invalidateQueries({ queryKey: scope, exact: true });
    }
  }, [last, qc, scope]);
  const run = useMutation({
    mutationFn: () => requestModuleScan(agentId),
    onSuccess: (s) => qc.setQueryData(key, s),
  });
  const save = useMutation({
    mutationFn: (options: { hours: number; text: string; revision: number }) =>
      saveModuleScan(agentId, {
        revision: options.revision,
        intervalHours: options.hours,
        scopes: options.text
          .trim()
          .split(/\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .map((l) => l.split(/\s+/)),
      }),
    onSuccess: (s) => qc.setQueryData(key, s),
  });
  const result = q.data;
  const discovered = (result?.observations ?? [])
    .filter((o) => !o.error)
    .flatMap((o) => o.names.map((name) => (o.scope.length ? { name, scope: o.scope } : { name })));
  const observed = new Set(discovered.map(moduleKey));
  const missing =
    result?.observations.length && result.observations.every((o) => !o.error)
      ? inventory.modules.filter((row) => !observed.has(moduleKey(row)))
      : [];
  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{t("cp.modules.scan")}</summary>
      {q.error && <p role="alert">{q.error.message}</p>}
      {result && (
        <div className="space-y-2">
          <p role="status">
            {result.capability === "upgrade"
              ? t("cp.modules.upgrade")
              : result.running
                ? t("cp.modules.running")
                : result.pending
                  ? t("cp.modules.pending")
                  : result.lastAttempt
                    ? new Date(result.lastAttempt).toLocaleString()
                    : t("cp.modules.uncollected")}
          </p>
          {result.observations.map((o) => (
            <p key={JSON.stringify(o.scope)}>
              {o.scope.join(" + ") || t("cp.modules.baseScope")} · {o.names.length} ·{" "}
              {o.error || (o.observedAt && new Date(o.observedAt).toLocaleString())}
            </p>
          ))}
          {!!missing.length && (
            <details>
              <summary>{t("cp.modules.missing", { count: missing.length })}</summary>
              {missing.map((m) => (
                <div key={moduleKey(m)}>{moduleKey(m)}</div>
              ))}
            </details>
          )}
          {canManage && (
            <>
              <Button
                disabled={run.isPending || result.running || result.capability === "upgrade"}
                onClick={() => run.mutate()}
              >
                {t("cp.modules.scanNow")}
              </Button>
              <ScannedExternal
                agentId={agentId}
                modules={discovered}
                scope={scope}
                inventory={inventory}
              />
              <ScanSettings
                key={result.revision}
                data={result}
                disabled={result.running || save.isPending}
                submit={(hours, text) => save.mutate({ hours, text, revision: result.revision })}
              />
            </>
          )}
          {(run.error || save.error) && <p role="alert">{(run.error ?? save.error)?.message}</p>}
        </div>
      )}
    </details>
  );
}

function ScanSettings({
  data,
  disabled,
  submit,
}: {
  data: ModuleScanView;
  disabled: boolean;
  submit: (hours: number, text: string) => void;
}) {
  const { t } = useTranslation();
  const [hours, setHours] = useState(String(data.intervalHours));
  const [text, setText] = useState(data.scopes.map((s) => s.join(" ")).join("\n"));
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit(Number(hours), text);
      }}
      className="space-y-2"
    >
      <label>
        {t("cp.modules.interval")}
        <Input
          type="number"
          min={0}
          max={720}
          required
          value={hours}
          onChange={(e) => setHours(e.target.value)}
        />
      </label>
      <label>
        {t("cp.modules.scopes")}
        <Textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <Button disabled={disabled} type="submit">
        {t("cp.modules.saveSchedule")}
      </Button>
    </form>
  );
}
