import type { SiteBlockers } from "@kuintessence/shared/browser";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useActiveOrganizationId } from "../../lib/active-organization";
import { api } from "../../lib/api-client";
import { getAuthState } from "../../lib/auth";
import { Button } from "../ui/button";

interface Diagnostic {
  lastHeartbeat: string | null;
  computeHealthObservedAt: string | null;
  evidence: {
    connected: boolean;
    observedAt: string | null;
    report: SiteBlockers | null;
    platform: { id: string; status: string }[];
  };
}
export function MaintenanceEvidence({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const path = `/agents/${encodeURIComponent(agentId)}/maintenance-evidence`;
  const key = ["maintenance-evidence", agentId, useActiveOrganizationId(), getAuthState().revision];
  const q = useQuery({ queryKey: key, enabled: open, queryFn: () => api.get<Diagnostic>(path) });
  const refresh = useMutation({
    mutationFn: () => api.post<Diagnostic>(path, {}),
    onSuccess: (r) => qc.setQueryData(key, r),
  });
  const permit = useMutation({
    mutationFn: (jobId: string) => api.post(`${path}/rejections`, { jobId }),
  });
  const data = q.data,
    evidence = data?.evidence,
    report = evidence?.report;
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{t("cp.modules.maintenance")}</summary>
      {data && (
        <p>
          {t("cp.modules.heartbeat")} {data.lastHeartbeat ?? "—"} · {t("cp.modules.schedulerProbe")}{" "}
          {data.computeHealthObservedAt ?? "—"}
        </p>
      )}
      {evidence && !evidence.connected && <p>{t("cp.modules.offlineReason")}</p>}
      <Button disabled={!evidence?.connected || refresh.isPending} onClick={() => refresh.mutate()}>
        {t("cp.modules.reconcile")}
      </Button>
      {report && (
        <div>
          <p>
            {t("cp.modules.boundHost")} {report.boundHost ?? "—"} · {evidence?.observedAt}
          </p>
          {Object.entries(report.counts)
            .filter(([, n]) => n > 0)
            .map(([ledger, count]) => (
              <p key={ledger}>
                {ledger} · {count}
              </p>
            ))}
          {!report.records.length && <p>{t("cp.modules.noBlockers")}</p>}
          {report.records
            .filter((r) => r.id)
            .map((r) => (
              <div key={`${r.ledger}-${r.id}-${r.slurm}`}>
                {r.ledger} · {r.id ?? "—"} · KQ{" "}
                {evidence?.platform.find((x) => x.id === r.id)?.status ?? "—"} · Slurm{" "}
                {r.slurm ?? "—"} {r.schedulerState ?? "—"}
                {r.ledger === "active_remote_jobs" &&
                  r.id &&
                  !r.slurm &&
                  evidence?.connected &&
                  evidence.platform.some(
                    (p) => p.id === r.id && ["failed", "cancelled"].includes(p.status),
                  ) && (
                    <Button disabled={permit.isPending} onClick={() => r.id && permit.mutate(r.id)}>
                      {t("cp.modules.authorizeRejection")}
                    </Button>
                  )}
                {permit.isSuccess &&
                  permit.variables === r.id &&
                  r.ledger === "active_remote_jobs" && (
                    <p>
                      {t("cp.modules.rejectionCommand")}{" "}
                      <code>
                        maintain reconcile-rejection --job {r.id} --evidence /path/to/rejection.json
                      </code>
                    </p>
                  )}
              </div>
            ))}
        </div>
      )}
      <p>{t("cp.modules.recoveryHelp")}</p>
      <pre className="whitespace-pre-wrap">
        {"tmux ls\n" +
          'tmux new-session -d -s kq-tunnel bash "$KQ_LOCAL/run-tunnel.sh"\n' +
          'tmux new-session -d -s kq-agent bash -l "$KQ_LOCAL/run-agent.sh"'}
      </pre>
      {(permit.error || refresh.error || q.error) && (
        <p role="alert">{(permit.error ?? refresh.error ?? q.error)?.message}</p>
      )}
    </details>
  );
}
