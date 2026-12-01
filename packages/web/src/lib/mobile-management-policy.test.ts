import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  isMobileHighRiskMutationBlocked,
  setMobileManagementPolicy,
} from "./mobile-management-policy";

afterEach(() => {
  sessionStorage.clear();
  vi.restoreAllMocks();
});

import { useMobileMutationBlocked } from "./use-mobile-mutation-blocked";

test("updates mounted controls when the device policy or viewport changes", () => {
  const media = Object.assign(new EventTarget(), { matches: true });
  vi.spyOn(window, "matchMedia").mockReturnValue(media as MediaQueryList);
  setMobileManagementPolicy(false);
  const { result, unmount } = renderHook(() =>
    useMobileMutationBlocked("/admin/authz/memberships"),
  );
  expect(result.current).toBe(false);
  act(() => setMobileManagementPolicy(true));
  expect(result.current).toBe(true);
  act(() => {
    media.matches = false;
    media.dispatchEvent(new Event("change"));
  });
  expect(result.current).toBe(false);
  act(() => {
    media.matches = true;
    media.dispatchEvent(new Event("change"));
  });
  expect(result.current).toBe(true);
  act(() => setMobileManagementPolicy(false));
  expect(result.current).toBe(false);
  unmount();
  vi.restoreAllMocks();
});

describe("mobile management policy", () => {
  test("blocks high-risk administration changes on compact screens", () => {
    vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList);
    setMobileManagementPolicy(true);
    expect(isMobileHighRiskMutationBlocked("/admin/sso")).toBe(true);
    expect(isMobileHighRiskMutationBlocked("/federation/agreements/approve")).toBe(true);
    expect(isMobileHighRiskMutationBlocked("/federation/market/operations")).toBe(true);
    expect(
      isMobileHighRiskMutationBlocked("/federation/evidence-cases/id/arbitration-decision"),
    ).toBe(true);
    expect(isMobileHighRiskMutationBlocked("/federation/case-publications/id/approve")).toBe(true);
    expect(isMobileHighRiskMutationBlocked("/federation/market/operations/id/retry")).toBe(true);
    expect(isMobileHighRiskMutationBlocked("/federation/commercial-agreements/approve")).toBe(true);
    expect(
      isMobileHighRiskMutationBlocked("/federation/commercial-agreements/revision/counterparty"),
    ).toBe(true);
    expect(
      isMobileHighRiskMutationBlocked(
        "/federation/commercial-agreements/revision/submissions/id/retry",
      ),
    ).toBe(true);
    expect(isMobileHighRiskMutationBlocked("/federation/agreements/revision/state")).toBe(true);
    expect(isMobileHighRiskMutationBlocked("/preferences/global")).toBe(true);
    expect(isMobileHighRiskMutationBlocked("/preferences/user")).toBe(false);
    expect(isMobileHighRiskMutationBlocked("/interconnect/provider/centers")).toBe(true);
    expect(isMobileHighRiskMutationBlocked("/interconnect/operator/default-view")).toBe(false);
    expect(isMobileHighRiskMutationBlocked("/cp/queues/q1")).toBe(true);
    expect(isMobileHighRiskMutationBlocked("/software/workflow-templates")).toBe(true);
  });

  test("keeps approval actions and desktop changes available", () => {
    const media = vi.spyOn(window, "matchMedia");
    media.mockReturnValue({ matches: true } as MediaQueryList);
    setMobileManagementPolicy(true);
    expect(isMobileHighRiskMutationBlocked("/admin/access-requests/r1/approve")).toBe(false);
    expect(isMobileHighRiskMutationBlocked("/cp/software/preinstalled/r1/review")).toBe(false);
    media.mockReturnValue({ matches: false } as MediaQueryList);
    expect(isMobileHighRiskMutationBlocked("/admin/sso")).toBe(false);
    expect(isMobileHighRiskMutationBlocked("/federation/agreements/approve")).toBe(false);
  });
});
