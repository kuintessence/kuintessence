import { expect, test, vi } from "vitest";
import { api } from "./api-client";
import { listSandboxMappingReviewQueue } from "./sandbox-client";

vi.mock("./api-client", () => ({ api: { get: vi.fn() } }));

test("keeps the dashboard pending count separate from the review page history", async () => {
  vi.mocked(api.get).mockResolvedValue({ success: true, data: [] });
  await listSandboxMappingReviewQueue();
  await listSandboxMappingReviewQueue("all");
  expect(api.get).toHaveBeenNthCalledWith(1, "/sandbox/account-mapping-review-queue");
  expect(api.get).toHaveBeenNthCalledWith(
    2,
    "/sandbox/account-mapping-review-queue?includeReviewed=true",
  );
});
