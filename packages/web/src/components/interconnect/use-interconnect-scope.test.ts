import { renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { useInterconnectScope } from "./use-interconnect-scope";

const state = vi.hoisted(() => ({
  active: null as string | null,
  router: {
    state: { location: { pathname: "/interconnect", searchStr: "?organizationId=linked" } },
    navigate: vi.fn(),
  },
}));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => state.router }));
vi.mock("../../lib/active-organization", () => ({ useActiveOrganizationId: () => state.active }));

test.each(["/cp/interconnect", "/interconnect"])(
  "replaces the directory scope on an explicit switch in %s",
  (pathname) => {
    state.router.state.location = { pathname, searchStr: "?organizationId=linked" };
    state.active = "home";
    state.router.navigate.mockClear();
    const hook = renderHook((requested: string) => useInterconnectScope(requested), {
      initialProps: "linked",
    });
    expect(hook.result.current).toBe("linked");
    expect(state.router.navigate).not.toHaveBeenCalled();
    state.active = "new";
    hook.rerender("linked");
    expect(hook.result.current).toBe("new");
    const options = state.router.navigate.mock.calls[0]?.[0];
    expect(options).toMatchObject({ to: pathname, hash: true, replace: true });
    expect(options.search({ organizationId: "linked", filter: "kept" })).toEqual({
      organizationId: "new",
      filter: "kept",
    });
    state.router.state.location.searchStr = "?organizationId=new";
    hook.rerender("new");
    state.active = null;
    hook.rerender("new");
    expect(hook.result.current).toBeUndefined();
  },
);
