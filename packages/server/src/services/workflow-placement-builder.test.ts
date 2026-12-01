import { expect, test } from "bun:test";
import { agents, type PgDb, sandboxRuntimeProfiles, scriptExecutionStats } from "@kuintessence/db";
import { WorkflowPlacementConfigSchema, workflowDsl } from "@kuintessence/shared";
import { createWorkflowPlacementBuilder } from "./workflow-placement-builder";

const profileId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";

test.each([1, 4, 64])("reads each of %i script histories once per placement", async (sources) => {
  let reads = 0;
  let history: { sampleCount: number; averageOutputBytes: number }[] = [];
  const db = {
    select: () => ({
      from(table: unknown) {
        if (table === agents) {
          return [
            {
              agentId: "agent",
              siteId: "site",
              clusterId: "cluster",
              status: "online",
              schedulerType: "slurm",
              queueDepth: 0,
              historicalP95WaitSec: 0,
              sandboxReadiness: "ready",
              sandboxRuntimeCache: [{ digest: "sif", signatureVerified: true }],
            },
          ];
        }
        if (table === scriptExecutionStats) {
          return {
            where: () => ({
              limit: async () => {
                reads++;
                return history;
              },
            }),
          };
        }
        const rows =
          table === sandboxRuntimeProfiles
            ? [{ id: profileId, lifecycle: "active", adapters: ["slurm"], sifDigest: "sif" }]
            : [];
        return Object.assign(Promise.resolve(rows), {
          where: async () => rows,
          innerJoin: () => ({ where: async () => [] }),
        });
      },
    }),
  } as unknown as PgDb;
  const build = createWorkflowPlacementBuilder(db);
  const sizes = Array.from({ length: 64 }, (_, i) => 100 + i * 4);
  const workflow = workflowDsl.WorkflowSchema.parse({
    name: "history",
    spec: {
      nodeDrafts: sizes.map((bytes, i) => ({
        id: `step_${i}`,
        name: `Step ${i}`,
        type: "Script",
        source: { type: "Inline", language: "python", content: `print(${i % sources})` },
        runtimeProfileId: profileId,
        outputs: { result: { type: "File", sizeHint: { type: "FixedBytes", bytes } } },
      })),
    },
  });
  const context = { workflow, config: WorkflowPlacementConfigSchema.parse({}) };
  const first = await build("run", "workflow-submit", context);
  expect(first.request.nodes.every((node) => node.candidates.length === 1)).toBe(true);
  expect(first.request.nodes.map((node) => node.outputs?.[0]?.bytes)).toEqual(sizes);
  expect(reads).toBe(sources);
  history = [{ sampleCount: 20, averageOutputBytes: 1000 }];
  const next = await build("run", "replan", context);
  expect(next.request.nodes.map((node) => node.outputs?.[0]?.bytes)).toEqual(
    sizes.map((bytes) => bytes * 0.25 + 750),
  );
  expect(reads).toBe(2 * sources);
});
