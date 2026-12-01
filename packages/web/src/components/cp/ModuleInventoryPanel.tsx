import {
  type EnvironmentModule,
  type ModuleInventory,
  parseModuleList,
  spackModulePackages,
} from "@kuintessence/shared/browser";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useMemo, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { useActiveOrganizationId } from "../../lib/active-organization";
import { getAuthState, subscribeAuthState } from "../../lib/auth";
import {
  type CpNativeBuild,
  getModuleInventory,
  listNativeBuilds,
  saveModuleInventory,
  submitNativeBuild,
} from "../../lib/cp-client";
import { Button } from "../ui/button";
import { Input, Textarea } from "../ui/input";

function lines(modules: EnvironmentModule[]) {
  return modules
    .map(({ name, external }) =>
      external ? [name, external.spec, external.prefix].join("\t") : name,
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
      <NativeBuilds agentId={agentId} canManage={canManage} scope={queryKey} />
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
      const merged = new Map(parseModuleList(text).map((row) => [row.name, row]));
      for (const row of parseModuleList(await file.text())) {
        if (row.external || !merged.has(row.name)) merged.set(row.name, row);
      }
      edit(lines([...merged.values()]));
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
  agentId,
  canManage,
  scope,
}: {
  agentId: string;
  canManage: boolean;
  scope: readonly unknown[];
}) {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: [...scope, "native-builds"],
    queryFn: ({ signal }) => listNativeBuilds(agentId, signal),
  });
  const run = useMutation({
    mutationFn: (plan: CpNativeBuild) => submitNativeBuild(agentId, plan),
    retry: false,
  });
  if (q.error) return <p role="alert">{q.error.message}</p>;
  if (!q.data?.items.length) return null;
  return (
    <div className="space-y-2">
      <p>{t("cp.modules.native")}</p>
      {q.data.items.map((plan) => (
        <Button
          type="button"
          key={plan.spec}
          variant="outline"
          disabled={!canManage || run.isPending}
          onClick={() => run.mutate(plan)}
        >
          {plan.spec} · {plan.queueId}
        </Button>
      ))}
      {run.error && <p role="alert">{run.error.message}</p>}
      {run.data && (
        <p>
          <Link to="/jobs/$jobId" params={{ jobId: run.data.id }}>
            {t("cp.modules.job")} {run.data.id}
          </Link>
        </p>
      )}
    </div>
  );
}
