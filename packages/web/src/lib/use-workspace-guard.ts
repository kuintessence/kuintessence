import { useCallback, useLayoutEffect, useRef } from "react";
import { getStoredActiveOrganizationId } from "./active-organization";
import { getAuthSessionKey } from "./auth";

// A submit can finish after navigation or even after switching away and back.
// Check both the original view and its scope before applying side effects.
export function useWorkspaceGuard() {
  const session = getAuthSessionKey();
  const organizationId = getStoredActiveOrganizationId();
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  return useCallback(
    () =>
      mounted.current &&
      getAuthSessionKey() === session &&
      getStoredActiveOrganizationId() === organizationId,
    [session, organizationId],
  );
}
