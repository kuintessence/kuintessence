import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { QueueEnvironmentFields } from "../QueueEnvironmentFields";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../../lib/api-client", () => ({
  api: {
    get: async (path: string) =>
      path === "/queues/cn/native-environment"
        ? { environment: { id: "id", spec: "blas@1" } }
        : {
            queues: ["cn", "other"].map((queueId) => ({
              queueId,
              name: queueId,
              agentId: "agent",
              providerOrgId: "11111111-1111-4111-8111-111111111111",
              schedulerType: queueId === "cn" ? "pbs-pro" : "slurm",
              visibleOrgIds: [],
              queueName: queueId,
              qos: null,
              enabled: true,
              policyTags: [],
              createdAt: "2026-01-01T00:00:00Z",
              updatedAt: "2026-01-01T00:00:00Z",
            })),
          },
  },
}));
test("select a verified queue profile and drop the pin when changing queues", async () => {
  const onChange = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <QueueEnvironmentFields
        raw={{
          type: "SoftwareUsecaseComputing",
          id: "n",
          name: "node",
          schedulingStrategy: { type: "Manual", queues: ["cn"] },
        }}
        onChange={onChange}
      />
    </QueryClientProvider>,
  );
  await screen.findByRole("option", { name: "blas@1" });
  fireEvent.change(screen.getByRole("combobox", { name: "cp.modules.environment" }), {
    target: { value: "id" },
  });
  expect(onChange).toHaveBeenCalledWith({
    nativeProfileJobId: "id",
    schedulingStrategy: { type: "Manual", queues: ["cn"] },
  });
  fireEvent.change(screen.getByRole("combobox", { name: "cp.modules.environmentQueue" }), {
    target: { value: "other" },
  });
  expect(onChange).toHaveBeenLastCalledWith({
    nativeProfileJobId: undefined,
    schedulingStrategy: { type: "Manual", queues: ["other"] },
  });
});
