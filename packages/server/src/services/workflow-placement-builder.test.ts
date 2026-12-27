import { expect, test } from "bun:test";
import {
  agents,
  type PgDb,
  sandboxRuntimeProfiles,
  scriptExecutionStats,
  workflowArtifacts,
  workflowExecutionJobs,
} from "@kuintessence/db";
import { WorkflowPlacementConfigSchema, workflowDsl } from "@kuintessence/shared";
import { createWorkflowPlacementBuilder } from "./workflow-placement-builder";

const profileId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";

function placementBuilder(
  readHistory: () => { sampleCount: number; averageOutputBytes: number }[],
  producers: { jobId: string; path: string; bytes: number }[] = [],
) {
  const db = {
    select: () => ({
      from(table: unknown) {
        if (table === workflowExecutionJobs) return { where: async () => producers };
        if (table === workflowArtifacts) {
          return {
            where: async () =>
              producers.map(({ jobId, bytes }) => ({
                id: jobId,
                producerJobId: jobId,
                producerNodeId: "mesh",
                sizeBytes: bytes,
              })),
          };
        }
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
              limit: async () => readHistory(),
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
  return createWorkflowPlacementBuilder(db);
}

test.each([1, 4, 64])("reads each of %i script histories once per placement", async (sources) => {
  let reads = 0;
  let history: { sampleCount: number; averageOutputBytes: number }[] = [];
  const build = placementBuilder(() => {
    reads++;
    return history;
  });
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

test("keeps the plan, dependencies and constraints of nested scripts in their own scope", async () => {
  const build = placementBuilder(
    () => [],
    [
      { jobId: "outer", path: JSON.stringify(["node", "mesh"]), bytes: 240 },
      {
        jobId: "inner",
        path: JSON.stringify([
          "node",
          "cases",
          "iteration",
          1,
          "node",
          "solve",
          "subworkflow",
          "node",
          "mesh",
        ]),
        bytes: 30,
      },
    ],
  );
  const script = {
    id: "mesh",
    name: "Mesh",
    type: "Script",
    source: { type: "Inline", language: "python", content: "print(1)" },
    runtimeProfileId: profileId,
  };
  const workflow = workflowDsl.WorkflowSchema.parse({
    name: "Nested",
    spec: {
      nodeDrafts: [
        script,
        {
          id: "cases",
          name: "Cases",
          type: "Loop",
          mode: "ForEach",
          maxIterations: 2,
          over: { expr: "[1,2]" },
          body: {
            nodeDrafts: [
              {
                id: "solve",
                name: "Solve",
                type: "SubWorkflow",
                maxDepth: 1,
                ref: {
                  kind: "Inline",
                  body: {
                    nodeDrafts: [script, { ...script, id: "output" }, { ...script, id: "check" }],
                    nodeRelations: [{ fromId: "mesh", toId: "output", slotRelations: [] }],
                  },
                },
              },
            ],
          },
        },
      ],
    },
  });
  const config = WorkflowPlacementConfigSchema.parse({
    nodeConstraints: {
      mesh: { siteIds: ["outer"] },
      "cases/solve/output": { siteIds: ["nested"] },
      check: { siteIds: ["legacy"] },
    },
  });
  const plan = await build("run", "workflow-submit", { workflow, config });
  expect(plan.request.nodes.map((node) => [node.id, node.constraint?.siteIds])).toEqual([
    ["mesh", ["outer"]],
    ["cases/solve/mesh", undefined],
    ["cases/solve/output", ["nested"]],
    ["cases/solve/check", ["legacy"]],
  ]);
  expect(plan.request.edges).toEqual([
    { from: "cases/solve/mesh", to: "cases/solve/output", bytes: 0 },
  ]);
  expect(plan.executionIdentities?.["cases/solve/mesh"]).toEqual({ type: "MappedAuto" });
  expect(plan.request.nodes.find((node) => node.id === "cases/solve/output")?.inputs).toEqual([
    { bytes: 30, replicaSiteIds: [] },
  ]);
});
