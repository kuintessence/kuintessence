import type { SandboxAccountMappingView } from "./sandbox-client";

export function mappingRefreshInterval(rows: SandboxAccountMappingView[] = []): number {
  const now = Date.now();
  let delay = 15_000;
  for (const { mapping } of rows) {
    if (mapping.status !== "approved" || !mapping.expiresAt) continue;
    const remaining = Date.parse(mapping.expiresAt) - now;
    if (remaining > 0) delay = Math.min(delay, remaining + 100);
  }
  return delay;
}
