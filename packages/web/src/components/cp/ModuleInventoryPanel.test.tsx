import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, test, vi } from "vitest";
import { submitNativeBuild } from "../../lib/cp-client";
import { ModuleInventoryPanel } from "./ModuleInventoryPanel";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../lib/cp-client", async (load) => ({
  ...(await load<typeof import("../../lib/cp-client")>()),
  getModuleInventory: async () => ({ revision: 1, modules: [] }),
  listNativeBuilds: async () => ({
    items: [{ spec: "example@1", queueId: "cpu", revision: "a".repeat(64) }],
    history: [],
  }),
  submitNativeBuild: vi.fn(),
}));

test("recover a lost native submission response after refreshing the cluster page", async () => {
  sessionStorage.clear();
  vi.mocked(submitNativeBuild)
    .mockRejectedValueOnce(new TypeError("connection lost"))
    .mockResolvedValueOnce({ id: "original-job" });
  const mount = () =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ModuleInventoryPanel agentId="site" canManage />
      </QueryClientProvider>,
    );
  const first = mount();
  fireEvent.click(await screen.findByText("example@1 · cpu"));
  fireEvent.click(screen.getByText("cp.modules.approve"));
  await screen.findByText("connection lost");
  first.unmount();
  mount();
  fireEvent.click(await screen.findByText(/cp.modules.resumeSubmission/));
  await screen.findByText(/original-job/);
  const calls = vi.mocked(submitNativeBuild).mock.calls;
  expect(calls).toHaveLength(2);
  expect(calls[1]).toEqual(calls[0]);
  expect(calls[0]?.[2]).toMatch(/^[a-f0-9-]{36}$/);
  await waitFor(() => expect(screen.queryByText(/cp.modules.resumeSubmission/)).toBeNull());
});
