import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { getAuthState } from "../../lib/auth";
import { type NativeAccessRow, nativeAccess } from "../../lib/cp-client";
import { Button } from "../ui/button";
import { Input, Textarea } from "../ui/input";

export function NativeAccessForm({
  agentId,
  base,
  initialTarget = "",
  records,
  refresh,
}: {
  agentId: string;
  base?: string;
  initialTarget?: string;
  records: NativeAccessRow[];
  refresh: () => void;
}) {
  const { t } = useTranslation();
  const [kind, setKind] = useState<Exclude<NativeAccessRow["kind"], "site">>("directory");
  const [target, setTarget] = useState(initialTarget);
  const canReview = ["super_admin", "platform_admin"].includes(getAuthState().role ?? "");
  const mutation = useMutation({
    mutationFn: (request: Parameters<typeof nativeAccess>[1]) => nativeAccess(agentId, request),
    onSuccess: () => {
      setTarget("");
      refresh();
    },
  });
  const [binding, setBinding] = useState(
    JSON.stringify(
      {
        queueId: "",
        siteEnv: "",
        releaseRoot: "",
        workRoot: "",
        store: "",
        resources: { cpus: 1, memoryMb: 4096 },
      },
      null,
      2,
    ),
  );
  const [inputError, setInputError] = useState("");
  return (
    <details>
      <summary>{t(base ? "cp.modules.requestAccess" : "cp.modules.firstPlan")}</summary>
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          setInputError("");
          if (base) mutation.mutate({ kind, target: target.trim(), base });
          else {
            try {
              mutation.mutate({
                kind: "site",
                target: target.trim(),
                siteBinding: JSON.parse(binding),
              });
            } catch {
              setInputError(t("cp.modules.invalidSiteJson"));
            }
          }
        }}
      >
        {base ? (
          <label className="kq-form-field">
            {t("cp.modules.requestType")}
            <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
              {(["directory", "upstream", "recipe"] as const).map((k) => (
                <option key={k} value={k}>
                  {t(`cp.modules.accessKind.${k}`)}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label className="kq-form-field">
            {t("cp.modules.siteBinding")}
            <Textarea
              rows={12}
              required
              value={binding}
              onChange={(e) => setBinding(e.target.value)}
            />
          </label>
        )}
        <label className="kq-form-field">
          {t(!base || kind === "recipe" ? "cp.modules.signedRecipe" : "cp.modules.path")}
          <Input value={target} required onChange={(e) => setTarget(e.target.value)} />
        </label>
        <Button disabled={mutation.isPending}>
          {t(base ? "cp.modules.requestAccess" : "cp.modules.firstPlan")}
        </Button>
      </form>
      {records.map((r) => (
        <div className="break-all" key={r.id}>
          {t(`cp.modules.accessKind.${r.kind}`)} · {r.target} ·{" "}
          {t(`cp.modules.reviewState.${r.state}`)}
          {r.kind === "site" && (
            <pre className="whitespace-pre-wrap">{JSON.stringify(r.siteBinding, null, 2)}</pre>
          )}
          {canReview &&
            r.state === "pending" &&
            (["approved", "rejected"] as const).map((decision) => (
              <Button
                key={decision}
                disabled={mutation.isPending}
                onClick={() => mutation.mutate({ id: r.id, decision })}
              >
                {t(`cp.modules.decision.${decision}`)}
              </Button>
            ))}
        </div>
      ))}
      {inputError && <p role="alert">{inputError}</p>}
      {mutation.error && <p role="alert">{mutation.error.message}</p>}
    </details>
  );
}
