import { ApiError, type PlatformCapability } from "@kuintessence/shared/browser";
import { focusManager, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

const apiGet = vi.hoisted(() => vi.fn());

vi.mock("./api-client", () => ({ api: { get: apiGet } }));

import { setMobileManagementPolicy } from "./mobile-management-policy";
import { useMeCapabilities } from "./platform-capabilities";
import { createQueryClient } from "./query-client";

const organizationA = "00000000-0000-4000-8000-00000000000a";
const organizationB = "00000000-0000-4000-8000-00000000000b";

function capabilities(values: PlatformCapability[], organizationId?: string) {
  const context = organizationId
    ? {
        id: `organization:${organizationId}`,
        type: "organization",
        organizationId,
        membershipRole: values.includes("workspace.provider.manage") ? "admin" : "operator",
      }
    : { id: "personal", type: "personal" };
  return {
    principal: {
      userId: "00000000-0000-4000-8000-000000000001",
      email: "provider@test.local",
      role: "user",
    },
    capabilities: values,
    contexts: [context],
    activeContextId: context.id,
    devicePolicy: {
      highRiskMutations: "desktop-only",
      mobileMode: "observe-approve",
    },
  } as const;
}

function wrapper(client = createQueryClient()) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

afterEach(() => {
  vi.useRealTimers();
  focusManager.setFocused(undefined);
  apiGet.mockReset();
  localStorage.clear();
});

describe("useMeCapabilities", () => {
  test("a disabled observer preserves the active session policy and sign-out clears it", () => {
    localStorage.setItem("kq_session", "cookie");
    setMobileManagementPolicy(true);
    const { rerender, unmount } = renderHook(() => useMeCapabilities(false), {
      wrapper: wrapper(),
    });
    expect(sessionStorage.getItem("kq.mobile-management-policy")).toBe("observe-approve");
    localStorage.removeItem("kq_session");
    rerender();
    expect(sessionStorage.getItem("kq.mobile-management-policy")).toBeNull();
    unmount();
  });

  test("refreshes on window return and stops checking when disabled", async () => {
    vi.useFakeTimers();
    apiGet.mockResolvedValue(capabilities(["workspace.provider.view"]));
    const { result, rerender, unmount } = renderHook((enabled) => useMeCapabilities(enabled), {
      initialProps: true,
      wrapper: wrapper(),
    });
    await act(() => vi.advanceTimersByTimeAsync(1));
    act(() => focusManager.setFocused(false));
    apiGet.mockResolvedValue(capabilities([]));
    act(() => focusManager.setFocused(true));
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(result.current.data?.capabilities).toEqual([]);
    rerender(false);
    apiGet.mockClear();
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(apiGet).not.toHaveBeenCalled();
    expect(result.current.status).toBe("idle");
    unmount();
  });

  test("updates an open page on grants and revocations and fails closed on refresh errors", async () => {
    vi.useFakeTimers();
    apiGet.mockResolvedValue(capabilities(["workspace.provider.view"]));
    const { result, unmount } = renderHook(() => useMeCapabilities(true), { wrapper: wrapper() });
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(result.current.data?.capabilities).not.toContain("workspace.provider.manage");

    apiGet.mockResolvedValue(
      capabilities(["workspace.provider.view", "workspace.provider.manage"]),
    );
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(result.current.data?.capabilities).toContain("workspace.provider.manage");

    apiGet.mockResolvedValue(capabilities(["workspace.provider.view"]));
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(result.current.data?.capabilities).not.toContain("workspace.provider.manage");

    apiGet.mockRejectedValue(new Error("network unavailable"));
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(result.current.status).toBe("error");
    expect(result.current.data).toBeNull();
    unmount();
  });

  test("fails closed while capabilities reload for a new active organization", async () => {
    localStorage.setItem("kq_email", "provider@test.local");
    localStorage.setItem("kq_session", "cookie");
    localStorage.setItem("kq_auth_revision", "session-1");
    localStorage.setItem("kq_active_organization_id", organizationA);

    let resolveOperator: ((value: unknown) => void) | undefined;
    const operatorResponse = new Promise((resolve) => {
      resolveOperator = resolve;
    });
    apiGet
      .mockResolvedValueOnce(
        capabilities(["workspace.provider.view", "workspace.provider.manage"], organizationA),
      )
      .mockReturnValue(operatorResponse);

    const { result } = renderHook(() => useMeCapabilities(true), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.data?.capabilities).toContain("workspace.provider.manage");

    localStorage.setItem("kq_active_organization_id", organizationB);
    window.dispatchEvent(new Event("kq:active-organization-change"));

    await waitFor(() => expect(result.current.status).toBe("loading"));
    expect(result.current.data).toBeNull();

    resolveOperator?.(capabilities(["workspace.provider.view"], organizationB));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.data?.capabilities).not.toContain("workspace.provider.manage");
  });

  test("rechecks a 403 and drops a removed organization even if management survives elsewhere", async () => {
    localStorage.setItem("kq_active_organization_id", organizationA);
    const grants: PlatformCapability[] = ["workspace.provider.view", "workspace.provider.manage"];
    apiGet.mockResolvedValue(capabilities(grants, organizationA));
    const client = createQueryClient();
    const { result, unmount } = renderHook(() => useMeCapabilities(true), {
      wrapper: wrapper(client),
    });
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(localStorage.getItem("kq_active_organization_id")).toBe(organizationA);

    apiGet.mockResolvedValue(capabilities(grants, organizationB));
    const denied = new ApiError(403, "ACTIVE_ORGANIZATION_FORBIDDEN", "Membership removed");
    const listAgents = vi.fn().mockRejectedValue(denied);
    await act(async () => {
      await expect(
        client.fetchQuery({ queryKey: ["cp", "agents", organizationA], queryFn: listAgents }),
      ).rejects.toBe(denied);
    });
    await waitFor(() => expect(localStorage.getItem("kq_active_organization_id")).toBeNull());
    expect(listAgents).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(result.current.data?.activeContextId).toBe(`organization:${organizationB}`),
    );
    unmount();
  });

  test("a resource denial cannot remove a platform operator's valid organization selection", async () => {
    localStorage.setItem("kq_active_organization_id", organizationA);
    apiGet.mockResolvedValue({
      ...capabilities(["workspace.platform.view", "workspace.platform.operate"]),
      contexts: [{ id: "platform", type: "platform" }],
      activeContextId: "platform",
    });
    const client = createQueryClient();
    const { result, unmount } = renderHook(() => useMeCapabilities(true), {
      wrapper: wrapper(client),
    });
    await waitFor(() => expect(result.current.status).toBe("ready"));
    const denied = new ApiError(403, "FORBIDDEN", "Resource unavailable");
    await expect(
      client.fetchQuery({
        queryKey: ["cp", "agents", organizationA],
        queryFn: () => Promise.reject(denied),
      }),
    ).rejects.toBe(denied);
    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(2));
    expect(result.current.status).toBe("ready");
    expect(localStorage.getItem("kq_active_organization_id")).toBe(organizationA);
    unmount();
  });
});
