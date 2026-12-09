import { expect, test } from "vitest";
import { parseWorkflowYaml } from "../../lib/workflow-parser";

const examples = import.meta.glob<string>("../../../../../examples/workflows/*.yaml", {
  query: "?raw",
  import: "default",
  eager: true,
});

test.each(Object.entries(examples))("parses the published example %s", (_path, yaml) => {
  const result = parseWorkflowYaml(yaml);
  if (!result.ok) throw new Error(result.message);
  expect(result.workflow.spec.nodeDrafts.length).toBeGreaterThan(0);
});
