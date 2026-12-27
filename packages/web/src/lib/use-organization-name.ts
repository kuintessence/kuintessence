import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { getActiveOrganizationContext } from "./active-organization";

export function useOrganizationContext(enabled = true) {
  return useQuery({
    queryKey: ["me", "active-organization"],
    queryFn: getActiveOrganizationContext,
    staleTime: 60_000,
    enabled,
  });
}

export function useOrganizationName(enabled = true) {
  const { data } = useOrganizationContext(enabled);
  return useCallback(
    (id: string) => data?.organizations?.find((org) => org.orgId === id)?.name ?? id,
    [data],
  );
}
