import { createHash } from "node:crypto";
import {
  planSandboxPlacement,
  type SandboxPlannerRequest,
} from "../packages/server/src/scheduler/sandbox-planner";

// Run with bun scripts/benchmark-global-planner.ts. Only planner calls are timed.
function workflow(nodeCount: number, candidateCount: number): SandboxPlannerRequest {
  const nodes = Array.from({ length: nodeCount }, (_, index) => ({
    id: `step-${index}`,
    candidates: Array.from({ length: candidateCount }, (_, agent) => ({
      agentId: `agent-${agent}`,
      siteId: `site-${agent % 2}`,
      clusterId: `cluster-${agent}`,
      computeCost: 1 + ((index + agent) % 3),
      queueWaitCost: 0,
      wallTimeCost: 1,
      runtimeCached: true,
      runtimeMissCost: 0,
      failureRiskCost: 0,
      preferenceCost: 0,
      networkCostBySite: {},
    })),
  }));
  return {
    mode: "Global",
    nodes,
    edges: nodes.slice(1).map((node, index) => ({
      from: `step-${Math.floor(index / 2)}`,
      to: node.id,
      bytes: 100 + index,
    })),
  };
}

for (const [nodes, candidates, batch] of [
  [4, 2, 50],
  [32, 4, 1],
  [64, 6, 1],
] as const) {
  const request = workflow(nodes, candidates);
  for (let i = 0; i < 3; i++) planSandboxPlacement(request);
  const samples: number[] = [];
  for (let i = 0; i < 9; i++) {
    const start = performance.now();
    for (let j = 0; j < batch; j++) planSandboxPlacement(request);
    samples.push((performance.now() - start) / batch);
  }
  samples.sort((a, b) => a - b);
  const digest = createHash("sha256")
    .update(JSON.stringify(planSandboxPlacement(request)))
    .digest("hex");
  console.log({ nodes, candidates, medianMs: samples[4], resultSha256: digest });
}
