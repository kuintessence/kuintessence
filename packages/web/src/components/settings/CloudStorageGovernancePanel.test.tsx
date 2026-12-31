import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { nativeControl } from "../../lib/test-resource-field";
import { CloudStorageGovernancePanel } from "./CloudStorageGovernancePanel";

const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), post: vi.fn() }));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useBlocker: () => ({ status: "idle" }),
}));
vi.mock("../../lib/api-client", () => ({ api }));
const policy = {
  policy: null,
  effectivePolicy: {
    defaultQuotaBytes: 80 * 1024 ** 3,
    maxQuotaBytes: null,
    requestMode: "manual",
    autoApproveLimitBytes: null,
  },
};
function setup(failed: string | null) {
  let failure = failed;
  api.get.mockImplementation(async (path: string) => {
    if (path.includes(failure ?? "never-match")) throw new Error("unavailable");
    if (path.includes("/membership-options"))
      return {
        data: {
          users: [{ id: "user-1", email: "user@example.test", displayName: "Researcher" }],
          moreUsers: false,
        },
      };
    if (path.includes("/cloud-grant-context"))
      return { defaultQuotaBytes: 12 * 1024 ** 3, maxQuotaBytes: null, activePeriods: [] };
    if (path.includes("/policy")) return policy;
    if (path.includes("/overview"))
      return {
        usedBytes: 1024,
        fileCount: 1,
        uploadedBytes30d: 0,
        downloadedBytes30d: 0,
        storedByteHours30d: 0,
      };
    return { requests: [] };
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <CloudStorageGovernancePanel />
    </QueryClientProvider>,
  );
  return {
    ...view,
    client,
    recover: () => {
      failure = null;
    },
  };
}
afterEach(() => vi.clearAllMocks());
test.each(["/policy", "/overview", "/quota-requests"])(
  "failed %s reads cannot display fabricated zeros or save defaults; retry recovers",
  async (path) => {
    const { client, unmount, recover } = setup(path);
    await screen.findByRole("alert");
    expect(screen.queryByRole("button", { name: "保存策略" })).toBeNull();
    expect(screen.queryByText("当前没有待审批的配额申请。")).toBeNull();
    expect(screen.queryByText("0 KiB")).toBeNull();
    expect(api.put).not.toHaveBeenCalled();
    recover();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await screen.findByRole("button", { name: "保存策略" });
    expect(nativeControl(screen.getByLabelText("默认配额（GiB）"))).toHaveProperty("value", "80");
    unmount();
    client.clear();
  },
);
test("a cleared quota is not silently saved as zero", async () => {
  const { client, unmount } = setup(null);
  await screen.findByRole("button", { name: "保存策略" });
  fireEvent.change(nativeControl(screen.getByLabelText("默认配额（GiB）")), {
    target: { value: "" },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存策略" }));
  expect(api.put).not.toHaveBeenCalled();
  fireEvent.change(nativeControl(screen.getByLabelText("默认配额（GiB）")), {
    target: { value: "12" },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存策略" }));
  await waitFor(() =>
    expect(api.put).toHaveBeenCalledWith(
      "/admin/storage/policy",
      expect.objectContaining({ defaultQuotaBytes: 12 * 1024 ** 3 }),
    ),
  );
  unmount();
  client.clear();
});

test("quota assignment searches users and cannot submit a stale selection after searching again", async () => {
  const { client, unmount } = setup(null);
  await screen.findByRole("option", { hidden: true, name: "Researcher (user@example.test)" });
  fireEvent.change(nativeControl(screen.getByLabelText("分配给")), { target: { value: "user-1" } });
  await screen.findByText(/12 GiB/);
  fireEvent.change(nativeControl(screen.getByLabelText("总配额（GiB）")), {
    target: { value: "10" },
  });
  expect(screen.getByRole("button", { name: "分配配额" })).toHaveProperty("disabled", true);
  fireEvent.change(nativeControl(screen.getByLabelText("总配额（GiB）")), {
    target: { value: "20" },
  });
  const expiry = nativeControl(screen.getByLabelText("到期时间（可选）"));
  Object.defineProperty(expiry, "validity", { configurable: true, value: { badInput: true } });
  fireEvent.blur(expiry);
  const submit = screen.getByRole("button", { name: "分配配额" });
  expect(submit).toHaveProperty("disabled", true);
  fireEvent.click(submit);
  expect(api.post).not.toHaveBeenCalled();
  Object.defineProperty(expiry, "validity", { configurable: true, value: { badInput: false } });
  fireEvent.blur(expiry);
  fireEvent.click(screen.getByRole("button", { name: "分配配额" }));
  await waitFor(() =>
    expect(api.post).toHaveBeenCalledWith(
      "/admin/storage/grants",
      expect.objectContaining({ userId: "user-1", quotaBytes: 20 * 1024 ** 3 }),
    ),
  );
  await waitFor(() =>
    expect(nativeControl(screen.getByLabelText("分配给"))).toHaveProperty("value", ""),
  );
  fireEvent.change(nativeControl(screen.getByLabelText("分配给")), { target: { value: "user-1" } });
  fireEvent.change(nativeControl(screen.getByLabelText("总配额（GiB）")), {
    target: { value: "30" },
  });
  fireEvent.change(nativeControl(screen.getByLabelText("搜索用户")), {
    target: { value: "other" },
  });
  await waitFor(() =>
    expect(api.get).toHaveBeenCalledWith("/admin/authz/membership-options?user=other"),
  );
  expect(nativeControl(screen.getByLabelText("分配给"))).toHaveProperty("value", "");
  fireEvent.click(screen.getByRole("button", { name: "分配配额" }));
  expect(api.post).toHaveBeenCalledTimes(1);
  unmount();
  client.clear();
});
