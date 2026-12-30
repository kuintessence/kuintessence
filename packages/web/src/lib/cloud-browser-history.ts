import { getStoredActiveOrganizationId } from "./active-organization";
import { getAuthSessionKey } from "./auth";

export interface CloudLocation {
  scope: string;
  prefix: string;
  query: string;
  selected?: string;
}

export interface DatasetLookup {
  scope: string;
  query: string;
  catalog?: "catalog" | "private";
  page?: number;
  selectedId?: string | null;
}

declare module "@tanstack/history" {
  interface HistoryState {
    cloudLocation?: CloudLocation;
    datasetLookup?: DatasetLookup;
  }
}

export function cloudHistoryScope() {
  return JSON.stringify([getAuthSessionKey(), getStoredActiveOrganizationId()]);
}

// Keep private names on the current history entry, out of shared URLs.
export function savedCloudLocation(): CloudLocation | undefined {
  if (window.location.pathname !== "/files") return;
  const saved: CloudLocation | undefined = window.history.state?.cloudLocation;
  return saved?.scope === cloudHistoryScope() ? saved : undefined;
}

export function saveCloudLocation(prefix: string, query: string) {
  if (window.location.pathname !== "/files") return;
  const cloudLocation: CloudLocation = { scope: cloudHistoryScope(), prefix, query };
  window.history.replaceState({ ...window.history.state, cloudLocation }, "");
}
