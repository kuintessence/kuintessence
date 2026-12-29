import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ list: vi.fn(), review: vi.fn(), organization: "org-a" }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../lib/active-organization", () => ({
  useActiveOrganizationId: () => mocks.organization,
  getStoredActiveOrganizationId: () => mocks.organization,
}));
vi.mock("../../lib/sandbox-client", () => ({
  listSandboxMappingReviewQueue: mocks.list,
  reviewSandboxAccountMapping: mocks.review,
}));

import { SandboxMappingReviewPanel } from "./SandboxMappingReviewPanel";

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}
const row = {
  mapping: { id: "mapping-a", userId: "internal-user-id", status: "pending" },
  account: { displayName: "科研账号", agentId: "slurm", backendType: "unix" },
  applicant: { displayName: "张三", email: "zhang@example.test" },
  canReview: true,
};
beforeEach(() => {
  mocks.organization = "org-a";
  mocks.list.mockReset();
  mocks.review.mockReset().mockResolvedValue(undefined);
});

test("identifies the applicant by name and email and removes a reviewed request", async () => {
  mocks.list.mockResolvedValueOnce([row]).mockResolvedValue([]);
  render(<SandboxMappingReviewPanel />, { wrapper: wrapper() });
  expect(await screen.findByText(/张三/)).toBeTruthy();
  expect(screen.getByText(/zhang@example\.test/)).toBeTruthy();
  expect(screen.queryByText(/internal-user-id/)).toBeNull();
  fireEvent.click(screen.getByText("settings.review.open"));
  expect(mocks.review).not.toHaveBeenCalled();
  expect((screen.getByLabelText("settings.review.permanent") as HTMLInputElement).checked).toBe(
    true,
  );
  fireEvent.click(await screen.findByText("settings.review.approve"));
  await waitFor(() =>
    expect(mocks.review).toHaveBeenCalledWith(row.mapping, "approved", undefined),
  );
  expect(await screen.findByText("settings.review.empty")).toBeTruthy();
});

test("shows completed decisions and their deadline by account without exposing approval actions", async () => {
  mocks.list.mockResolvedValue([
    {
      ...row,
      siteName: "Research site",
      mapping: { ...row.mapping, status: "approved", expiresAt: "2099-04-12T18:15:00Z" },
      canReview: false,
    },
  ]);
  render(<SandboxMappingReviewPanel />, { wrapper: wrapper() });
  await screen.findByText("settings.review.empty");
  expect(mocks.list).toHaveBeenCalledWith("all");
  fireEvent.change(screen.getByLabelText("settings.review.statusFilter"), {
    target: { value: "approved" },
  });
  expect(await screen.findByText(/Research site/)).toBeTruthy();
  expect(screen.getByText(/sandbox.accounts.validUntil/)).toBeTruthy();
  fireEvent.click(screen.getByText("settings.review.view"));
  expect(screen.queryByText("settings.review.approve")).toBeNull();
  expect(screen.queryByText("sandbox.accounts.delegationRequired")).toBeNull();
  expect(mocks.review).not.toHaveBeenCalled();
  window.history.replaceState(null, "", "/");
});

test("checks a custom deadline in local time and sends the selected instant", async () => {
  mocks.list.mockResolvedValue([row]);
  render(<SandboxMappingReviewPanel />, { wrapper: wrapper() });
  fireEvent.click(await screen.findByText("settings.review.open"));
  fireEvent.click(screen.getByLabelText("settings.review.setExpiry"));
  const approve = screen.getByText("settings.review.approve").closest("button");
  const deadline = screen.getByLabelText("settings.review.expiresAt");
  expect(approve?.disabled).toBe(true);
  fireEvent.change(deadline, { target: { value: "2020-01-01T10:00" } });
  expect(screen.getByText("settings.review.invalidExpiry")).toBeTruthy();
  expect(approve?.disabled).toBe(true);
  expect(screen.getByText("settings.review.reject").closest("button")?.disabled).toBe(false);
  const localTime = "2099-04-12T18:15";
  fireEvent.change(deadline, { target: { value: localTime } });
  expect(screen.getByText("settings.review.approvalSummary")).toBeTruthy();
  fireEvent.click(screen.getByText("settings.review.approve"));
  await waitFor(() =>
    expect(mocks.review).toHaveBeenCalledWith(
      row.mapping,
      "approved",
      new Date(localTime).toISOString(),
    ),
  );
});

test("cannot review without delegation and switches the cached queue with the organization", async () => {
  mocks.list.mockResolvedValueOnce([{ ...row, canReview: false }]).mockResolvedValue([]);
  const { rerender } = render(<SandboxMappingReviewPanel />, { wrapper: wrapper() });
  await screen.findByText(/张三/);
  expect(screen.getByText("settings.review.open").closest("button")?.disabled).toBe(true);
  expect(screen.getByText("sandbox.accounts.delegationRequired")).toBeTruthy();
  expect(mocks.review).not.toHaveBeenCalled();
  mocks.organization = "org-b";
  rerender(<SandboxMappingReviewPanel />);
  expect(await screen.findByText("settings.review.empty")).toBeTruthy();
  expect(screen.queryByText(/张三/)).toBeNull();
  expect(mocks.list).toHaveBeenCalledTimes(2);
});
