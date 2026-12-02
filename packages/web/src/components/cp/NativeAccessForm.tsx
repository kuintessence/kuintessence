import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { getAuthState } from "../../lib/auth";
import { type NativeAccessRow, nativeAccess } from "../../lib/cp-client";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

export function NativeAccessForm({
  agentId,
  base,
  initialTarget = "",
  records,
  refresh,
}: {
  agentId: string;
  base: string;
  initialTarget?: string;
  records: NativeAccessRow[];
  refresh: () => void;
}) {
  const { t } = useTranslation();
  const [kind, setKind] = useState<NativeAccessRow["kind"]>("directory");
  const [target, setTarget] = useState(initialTarget);
  const canReview = ["super_admin", "platform_admin"].includes(getAuthState().role ?? "");
  const mutation = useMutation({
    mutationFn: (
      request:
        | { kind: NativeAccessRow["kind"]; target: string; base: string }
        | { id: string; decision: "approved" | "rejected" },
    ) => nativeAccess(agentId, request),
    onSuccess: () => {
      setTarget("");
      refresh();
    },
  });
  return (
    <details>
      <summary>{t("cp.modules.requestAccess")}</summary>
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate({ kind, target: target.trim(), base });
        }}
      >
        <label>
          {t("cp.modules.requestType")}
          <select value={kind} onChange={(e) => setKind(e.target.value as NativeAccessRow["kind"])}>
            {(["directory", "upstream", "recipe"] as const).map((k) => (
              <option key={k} value={k}>
                {t(`cp.modules.accessKind.${k}`)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t(kind === "recipe" ? "cp.modules.signedRecipe" : "cp.modules.path")}
          <Input value={target} required onChange={(e) => setTarget(e.target.value)} />
        </label>
        <Button disabled={mutation.isPending}>{t("cp.modules.requestAccess")}</Button>
      </form>
      {records.map((r) => (
        <div className="break-all" key={r.id}>
          {t(`cp.modules.accessKind.${r.kind}`)} · {r.target} ·{" "}
          {t(`cp.modules.reviewState.${r.state}`)}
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
      {mutation.error && <p role="alert">{mutation.error.message}</p>}
    </details>
  );
}
