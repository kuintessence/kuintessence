import { isHpcScheduler, type workflowDsl } from "@kuintessence/shared/browser";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useActiveOrganizationId } from "../../lib/active-organization";
import { api } from "../../lib/api-client";
import { getAuthState } from "../../lib/auth";
import { parseVisibleQueues, queueEligibility } from "../../lib/queue-selection";
import { toUserFacingError } from "../../lib/user-facing-error";
import { NativeSelect } from "../ui/native-select";

type Node = Extract<workflowDsl.WorkflowNode, { type: "SoftwareUsecaseComputing" }>;
export function QueueEnvironmentFields({
  raw,
  onChange,
}: {
  raw: Node;
  onChange: (patch: Pick<Node, "nativeProfileJobId" | "schedulingStrategy">) => void;
}) {
  const { t } = useTranslation();
  const org = useActiveOrganizationId(),
    auth = getAuthState().revision;
  const queues = useQuery({
    queryKey: ["queues-visible", org, auth],
    queryFn: async () => parseVisibleQueues(await api.get<unknown>("/queues/visible")),
    retry: false,
  });
  const queue =
    raw.schedulingStrategy?.type === "Manual" ? (raw.schedulingStrategy.queues[0] ?? "") : "";
  const options = (queues.data ?? []).filter(
    (q) => isHpcScheduler(q.schedulerType) && !q.federation,
  );
  const available = options.some(
    (q) => q.queueId === queue && queueEligibility(q).state !== "blocked",
  );
  const current = useQuery({
    queryKey: ["queue-native-environment", org, auth, queue],
    enabled: available,
    queryFn: () =>
      api.get<{ environment: { id: string; spec: string } | null }>(
        `/queues/${encodeURIComponent(queue)}/native-environment`,
      ),
    retry: false,
  });
  const env = current.data?.environment;
  return (
    <fieldset>
      <legend>{t("cp.modules.environment")}</legend>
      <label className="kq-form-field">
        {t("cp.modules.environmentQueue")}
        <NativeSelect
          value={queue}
          onChange={(e) =>
            onChange({
              schedulingStrategy: e.target.value
                ? { type: "Manual", queues: [e.target.value] }
                : { type: "Auto" },
              nativeProfileJobId: undefined,
            })
          }
        >
          <option value="">
            {raw.schedulingStrategy?.type === "Prefer"
              ? raw.schedulingStrategy.queues.join(", ")
              : t("cp.modules.autoQueue")}
          </option>
          {queue && !options.some((q) => q.queueId === queue) && <option disabled>{queue}</option>}
          {options.map((q) => (
            <option
              key={q.queueId}
              disabled={queueEligibility(q).state === "blocked"}
              value={q.queueId}
            >
              {q.name} · {q.queueId}
            </option>
          ))}
        </NativeSelect>
      </label>
      {queue && (
        <label className="kq-form-field">
          {t("cp.modules.environment")}
          <NativeSelect
            value={raw.nativeProfileJobId ?? ""}
            onChange={(e) =>
              onChange({
                schedulingStrategy: raw.schedulingStrategy,
                nativeProfileJobId: e.target.value || undefined,
              })
            }
          >
            <option value="">{t("cp.modules.noEnvironment")}</option>
            {raw.nativeProfileJobId && raw.nativeProfileJobId !== env?.id && (
              <option disabled value={raw.nativeProfileJobId}>
                {t("cp.modules.changed")}
              </option>
            )}
            {available && env && <option value={env.id}>{env.spec}</option>}
          </NativeSelect>
        </label>
      )}
      {(queues.error || current.error) && (
        <p role="alert">{toUserFacingError(queues.error ?? current.error)}</p>
      )}
    </fieldset>
  );
}
