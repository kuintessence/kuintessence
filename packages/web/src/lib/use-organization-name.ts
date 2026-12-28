import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { getActiveOrganizationContext } from "./active-organization";
import { compactUuid } from "./format";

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
    (id: string) => {
      const organization = data?.organizations?.find((item) => item.orgId === id);
      if (!organization) return id;
      const duplicate = data?.organizations.some(
        (item) => item.orgId !== id && item.name === organization.name,
      );
      return duplicate ? `${organization.name} · ${compactUuid(id)}` : organization.name;
    },
    [data],
  );
}
