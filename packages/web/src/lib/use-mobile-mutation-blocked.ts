import { useSyncExternalStore } from "react";
import {
  isMobileHighRiskMutationBlocked,
  MANAGEMENT_VIEWPORT,
  subscribeMobileManagementPolicy,
} from "./mobile-management-policy";
import { useMediaQuery } from "./use-media-query";

export function useMobileMutationBlocked(path: string): boolean {
  const compact = useMediaQuery(MANAGEMENT_VIEWPORT);
  return useSyncExternalStore(
    subscribeMobileManagementPolicy,
    () => compact && isMobileHighRiskMutationBlocked(path),
    () => false,
  );
}
