import {
  type MeCapabilities,
  MeCapabilitiesSchema,
  type PlatformCapability,
} from "@kuintessence/shared/browser";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect } from "react";
import { clearRevokedOrganization, useActiveOrganizationId } from "./active-organization";
import { api } from "./api-client";
import { getAuthState, syncAuthRole } from "./auth";
import { isLocalMode } from "./local-mode";
import { setMobileManagementPolicy } from "./mobile-management-policy";

export type CapabilityLoadState =
  | { status: "idle" | "loading"; data: null; error: null }
  | { status: "ready"; data: MeCapabilities; error: null }
  | { status: "error"; data: null; error: Error };

function hasReportAccess(data: MeCapabilities | undefined) {
  return data?.capabilities.some(
    (capability) =>
      capability === "workspace.audit.view" || capability === "workspace.provider.view",
  );
}

const REPORT_REFRESH_MS = 5_000;
const REPORT_ACCESS_MAX_AGE_MS = 10_000;

export function useMeCapabilities(enabled: boolean, report = false) {
  const auth = getAuthState();
  const identity = `${auth.email ?? "anonymous"}:${auth.revision ?? "legacy"}`;
  const activeOrganizationId = useActiveOrganizationId(enabled);
  const query = useQuery({
    queryKey: ["me", "capabilities", identity, activeOrganizationId ?? "all"],
    queryFn: async ({ signal }) => {
      const requestSignal = report
        ? AbortSignal.any([signal, AbortSignal.timeout(REPORT_ACCESS_MAX_AGE_MS)])
        : signal;
      const response = await api.get<unknown>("/me/capabilities", undefined, requestSignal);
      const data = MeCapabilitiesSchema.parse(response);
      // Grants may now describe a remaining organization. Drop the old scope
      // before those grants can expose its cached pages. Platform operators
      // can select organizations without being members.
      if (
        activeOrganizationId &&
        data.principal.userId &&
        !data.contexts.some(
          (context) =>
            context.type === "platform" ||
            (context.type === "organization" && context.organizationId === activeOrganizationId),
        )
      ) {
        requestSignal.throwIfAborted();
        clearRevokedOrganization(activeOrganizationId, auth.revision);
      }
      return data;
    },
    enabled,
    retry: false,
    // Report tabs can outlive a grant. Keep checking in the background and
    // stop exposing a previous grant if a refresh stalls or the tab is suspended.
    refetchInterval: (query) =>
      report && hasReportAccess(query.state.data) ? REPORT_REFRESH_MS : 15_000,
    refetchIntervalInBackground: report,
    staleTime: report ? REPORT_ACCESS_MAX_AGE_MS : 30_000,
    refetchOnWindowFocus: "always",
    refetchOnMount: "always",
    refetchOnReconnect: "always",
  });
  const expired = report && hasReportAccess(query.data) && (query.isPaused || query.isStale);

  useEffect(() => {
    if (enabled && query.data && !query.error && !expired) {
      syncAuthRole(query.data.principal.role, auth.revision);
    }
  }, [enabled, query.data, query.error, auth.revision, expired]);

  useEffect(() => {
    if (!auth.isAuthenticated || isLocalMode()) {
      setMobileManagementPolicy(false);
      return;
    }
    if (enabled && query.data) {
      setMobileManagementPolicy(query.data.devicePolicy.mobileMode === "observe-approve");
    }
  }, [auth.isAuthenticated, enabled, query.data]);

  const retry = useCallback(() => {
    void query.refetch();
  }, [query.refetch]);
  if (!enabled) return { status: "idle", data: null, error: null, retry } as const;
  if (query.isPending) return { status: "loading", data: null, error: null, retry } as const;
  if (query.error || expired) {
    return {
      status: "error",
      data: null,
      error: query.error instanceof Error ? query.error : new Error("Unable to load capabilities"),
      retry,
    } as const;
  }
  return { status: "ready", data: query.data, error: null, retry } as const;
}

export function toCapabilitySet(data: MeCapabilities | null): ReadonlySet<PlatformCapability> {
  return new Set(data?.capabilities ?? []);
}

export function usePlatformCapability(
  capability: PlatformCapability,
  report = false,
): {
  allowed: boolean;
  contexts: MeCapabilities["contexts"];
  ready: boolean;
  error: Error | null;
  retry: () => void;
} {
  const auth = getAuthState();
  const local = isLocalMode();
  const state = useMeCapabilities(auth.isAuthenticated && !local, report);
  return {
    allowed: !local && state.status === "ready" && toCapabilitySet(state.data).has(capability),
    contexts: state.data?.contexts ?? [],
    ready: local || state.status === "ready" || state.status === "error",
    error: state.error,
    retry: state.retry,
  };
}
