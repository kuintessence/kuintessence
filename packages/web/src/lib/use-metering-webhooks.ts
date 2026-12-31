import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api-client";
import { useFormMutation } from "./use-form-mutation";

export interface MeteringWebhook {
  id: string;
  orgId: string;
  url: string;
  enabled: boolean;
  events: string[];
  failures: number;
  createdAt: string;
}

export interface CreateWebhookInput {
  url: string;
  secret: string;
  events: string[];
  enabled: boolean;
}

export function useMeteringWebhooks(organizationId: string | null = null) {
  return useQuery<MeteringWebhook[]>({
    queryKey: ["metering", "webhooks", organizationId],
    gcTime: 0,
    refetchOnMount: "always",
    retry: false,
    queryFn: async ({ signal }) =>
      (await api.get<{ items: MeteringWebhook[] }>("/metering/webhook", undefined, signal)).items,
  });
}

export function useCreateWebhook() {
  const qc = useQueryClient();
  return useFormMutation({
    mutationFn: (input: CreateWebhookInput) => api.post<{ id: string }>("/metering/webhook", input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["metering", "webhooks"] }),
  });
}

export function useDeleteWebhook() {
  const qc = useQueryClient();
  return useFormMutation({
    mutationFn: (id: string) =>
      api.delete<{ ok: boolean }>(`/metering/webhook/${encodeURIComponent(id)}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["metering", "webhooks"] }),
  });
}
