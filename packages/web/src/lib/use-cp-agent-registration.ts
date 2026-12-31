import { useQuery } from "@tanstack/react-query";
import { useActiveOrganizationId } from "./active-organization";
import {
  type ActiveAgentRegistrationToken,
  type AgentRegistrationContext,
  type AgentRegistrationToken,
  type AgentRegistrationTokenCreate,
  createAgentRegistrationToken,
  getAgentRegistrationContext,
  listActiveAgentRegistrationTokens,
  revokeAgentRegistrationToken,
} from "./cp-client";
import { useFormMutation } from "./use-form-mutation";

export function useAgentRegistrationContext() {
  const activeOrganizationId = useActiveOrganizationId();
  return useQuery<AgentRegistrationContext, Error>({
    queryKey: ["cp", "agent-registration-context", activeOrganizationId ?? "all"],
    queryFn: getAgentRegistrationContext,
  });
}

export function useActiveAgentRegistrationTokens() {
  const activeOrganizationId = useActiveOrganizationId();
  return useQuery<ActiveAgentRegistrationToken[], Error>({
    queryKey: ["cp", "agent-registration-tokens", activeOrganizationId ?? "all"],
    queryFn: listActiveAgentRegistrationTokens,
  });
}

export function useCreateAgentRegistrationToken() {
  return useFormMutation<AgentRegistrationToken, AgentRegistrationTokenCreate>({
    mutationFn: (payload) => createAgentRegistrationToken(payload),
  });
}

export function useRevokeAgentRegistrationToken() {
  return useFormMutation<void, string>({
    mutationFn: (id) => revokeAgentRegistrationToken(id),
  });
}
