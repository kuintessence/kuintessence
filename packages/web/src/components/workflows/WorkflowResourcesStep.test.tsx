import { describe, expect, test } from "vitest";
import { isWorkflowQueueSelectable } from "./WorkflowResourcesStep";

describe("isWorkflowQueueSelectable", () => {
  test("accepts registry IDs and honors queue availability", () => {
    expect(isWorkflowQueueSelectable({ queueId: "88888888-8888-4888-8888-888888888301" })).toBe(
      true,
    );
    expect(isWorkflowQueueSelectable({ queueId: "torque-workq" })).toBe(true);
    expect(isWorkflowQueueSelectable({ queueId: "x".repeat(256) })).toBe(false);
    expect(
      isWorkflowQueueSelectable({
        queueId: "maintenance",
        submitEligibility: {
          state: "blocked",
          reason: "queue_not_accepting",
          retryable: true,
        },
      }),
    ).toBe(false);
  });
});
