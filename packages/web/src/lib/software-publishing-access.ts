import { getAuthState } from "./auth";
import { isLocalMode } from "./local-mode";
import { toCapabilitySet, useMeCapabilities } from "./platform-capabilities";
import { useMobileMutationBlocked } from "./use-mobile-mutation-blocked";

export function useSoftwarePublishingAccess(): {
  canPublish: boolean;
  authorized: boolean;
  desktopRequired: boolean;
  ready: boolean;
  error: Error | null;
  retry: () => void;
} {
  const auth = getAuthState();
  const local = isLocalMode();
  const desktopRequired = useMobileMutationBlocked("/software");
  const capabilityState = useMeCapabilities(auth.isAuthenticated && !local);
  const authorized =
    !local &&
    capabilityState.status === "ready" &&
    toCapabilitySet(capabilityState.data).has("software.publish");
  return {
    desktopRequired,
    authorized,
    canPublish: authorized && !desktopRequired,
    ready: local || capabilityState.status === "ready" || capabilityState.status === "error",
    error: capabilityState.error,
    retry: capabilityState.retry,
  };
}
