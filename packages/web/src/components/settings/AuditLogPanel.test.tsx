import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

const apiGet = vi.hoisted(() => vi.fn());

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh" } }),
}));

vi.mock("../../lib/api-client", () => ({
  api: { get: apiGet },
}));

import { AuditLogPanel } from "./AuditLogPanel";

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("AuditLogPanel", () => {
  test("removing an exact target restores the keyword, while clearing all forgets it", async () => {
    apiGet.mockResolvedValue({
      total: 1,
      entries: [{ id: "log-1", action: "job.submit", actor: "Ada", target: "job-1" }],
    });
    render(<AuditLogPanel />, { wrapper });
    const input = await screen.findByRole("searchbox");
    fireEvent.change(input, { target: { value: "Ada" } });
    fireEvent.click(screen.getByRole("button", { name: "logViewer.searchButton" }));
    const selectTarget = async () => {
      fireEvent.click(await screen.findByRole("button", { name: /logViewer.sameTarget/ }));
      await waitFor(() => expect(input).toHaveProperty("value", ""));
    };
    await selectTarget();
    expect(apiGet).toHaveBeenLastCalledWith(
      "/audit-log?limit=25&offset=0&sameTarget=job-1",
      undefined,
      expect.any(AbortSignal),
    );
    fireEvent.click(await screen.findByRole("button", { name: /sameTarget.*clear/ }));
    expect(input).toHaveProperty("value", "Ada");
    await selectTarget();
    fireEvent.click(screen.getByRole("button", { name: "logViewer.clear" }));
    expect(input).toHaveProperty("value", "");
    expect(screen.queryByRole("button", { name: /sameTarget.*clear/ })).toBeNull();
  });

  test("shows the saved organization and zone before and after a move", async () => {
    apiGet.mockResolvedValue({
      total: 1,
      entries: [
        {
          id: "audit-b",
          action: "interconnect.cluster.update",
          target: "cluster",
          actor: "test",
          createdAt: "2026-08-11T00:00:00.000Z",
          diff: {
            before: { organizationName: "North", centerName: "Zone A", metadata: { name: "CPU" } },
            after: { organizationName: "North", centerName: "Zone B", metadata: { name: "CPU" } },
          },
        },
      ],
    });
    render(<AuditLogPanel />, { wrapper });
    expect(await screen.findByText("North / Zone A / CPU")).toBeTruthy();
    expect(screen.getByText("North / Zone B / CPU")).toBeTruthy();
  });
  test("formats a withdrawal total without claiming a quota decision", async () => {
    apiGet.mockResolvedValue({
      total: 1,
      entries: [
        {
          id: "audit-c",
          action: "storage.quota.request.cancelled",
          target: "request",
          actor: "test",
          createdAt: "2026-08-11T00:00:00.000Z",
          diff: {
            before: { status: "pending" },
            after: { status: "cancelled", requestedQuotaBytes: 53 * 1024 ** 3 },
          },
        },
      ],
    });
    render(<AuditLogPanel />, { wrapper });
    expect(await screen.findByText(/logViewer.requestedQuota 53 GiB/)).toBeTruthy();
    expect(screen.queryByText(/files.quota.beforeDecision/)).toBeNull();
  });
  test("loads the global audit feed and supports an explicit refresh", async () => {
    apiGet.mockResolvedValue({
      total: 1,
      entries: [
        {
          id: "audit-1",
          actor: "operator@example.com",
          action: "job.submit",
          target: "job-1",
          createdAt: "2026-08-11T00:00:00.000Z",
        },
      ],
    });

    render(<AuditLogPanel />, { wrapper });

    expect(await screen.findByTestId("log-viewer-records")).toBeTruthy();
    expect(apiGet).toHaveBeenCalledWith(
      "/audit-log?limit=25&offset=0",
      undefined,
      expect.any(AbortSignal),
    );

    fireEvent.click(screen.getByTestId("platform-audit-refresh"));
    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(2));
  });

  test("shows a stable error instead of an empty audit feed", async () => {
    apiGet.mockRejectedValue(new Error("audit unavailable"));

    render(<AuditLogPanel />, { wrapper });

    const error = await screen.findByTestId("platform-audit-error");
    expect(error.textContent).toContain("settings.operations.auditLog.loadFailed");
    expect(error.textContent).not.toContain("audit unavailable");
    expect(screen.queryByTestId("log-viewer-records")).toBeNull();
  });
});

test("platform log displays more than ten records", async () => {
  apiGet.mockResolvedValue({
    total: 25,
    entries: Array.from({ length: 25 }, (_, i) => ({
      id: `audit-${i}`,
      actor: "admin@example.test",
      action: "job.submit",
      target: `job-${i}`,
      createdAt: "2026-11-03T00:00:00Z",
    })),
  });
  render(<AuditLogPanel />, { wrapper });
  await screen.findByTestId("log-viewer-records");
  expect(screen.getAllByRole("row").slice(1)).toHaveLength(25);
});

test("hides old rows until an inverted date range is repaired", async () => {
  apiGet.mockResolvedValue({ entries: [], total: 0 });
  render(<AuditLogPanel />, { wrapper });
  await screen.findByTestId("log-viewer-records");
  fireEvent.change(screen.getByLabelText("logViewer.fromTime"), {
    target: { value: "2026-04-15T11:00" },
  });
  fireEvent.change(screen.getByLabelText("logViewer.toTime"), {
    target: { value: "2026-04-15T10:00" },
  });
  expect(screen.queryByTestId("log-viewer-records")).toBeNull();
  fireEvent.click(screen.getByText("logViewer.swapRange"));
  await screen.findByTestId("log-viewer-records");
  expect(screen.getByLabelText("logViewer.fromTime")).toHaveProperty("value", "2026-04-15T10:00");
});

test("search and date range are sent to the server and reset pagination", async () => {
  apiGet.mockResolvedValue({
    total: 51,
    entries: [
      {
        id: "audit",
        actor: "admin@example.test",
        action: "job.submit",
        target: "job-1",
        createdAt: "2026-11-03T00:00:00Z",
      },
    ],
  });
  render(<AuditLogPanel />, { wrapper });
  await screen.findByTestId("log-viewer-records");
  fireEvent.click(screen.getByRole("button", { name: "common.pagination.next" }));
  await waitFor(() =>
    expect(apiGet).toHaveBeenLastCalledWith(
      "/audit-log?limit=25&offset=25",
      undefined,
      expect.any(AbortSignal),
    ),
  );
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "job.submit" } });
  fireEvent.click(screen.getByRole("button", { name: "logViewer.searchButton" }));
  await waitFor(() =>
    expect(apiGet).toHaveBeenLastCalledWith(
      "/audit-log?limit=25&offset=0&search=job.submit",
      undefined,
      expect.any(AbortSignal),
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "logViewer.clear" }));
  await waitFor(() =>
    expect(apiGet).toHaveBeenLastCalledWith(
      "/audit-log?limit=25&offset=0",
      undefined,
      expect.any(AbortSignal),
    ),
  );
});

test("renders records with hidden fields and invalid dates without crashing", async () => {
  apiGet.mockResolvedValue({ total: 2, entries: [{}, { action: "job.submit", createdAt: "***" }] });
  render(<AuditLogPanel />, { wrapper });
  await screen.findByTestId("log-viewer-records");
  expect(screen.getAllByRole("row").slice(1)).toHaveLength(2);
  expect(screen.queryByText("Invalid Date")).toBeNull();
  expect(screen.getAllByText("—").length).toBeGreaterThan(0);
});
