import type { CpSoftwareOverview } from "../../lib/cp-client";

export function pendingSoftwareReviews(overview: CpSoftwareOverview) {
  return overview.agents.flatMap((agent) =>
    agent.preinstalledMappings
      .filter((mapping) => mapping.auditedAt == null)
      .map((mapping) => ({
        agentId: agent.agentId,
        cluster: agent.cluster,
        mappingId: mapping.id,
        localSpec: mapping.localSpec,
      })),
  );
}
