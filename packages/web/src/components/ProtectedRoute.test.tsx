import { createMemoryHistory, createRootRoute, createRouter } from "@tanstack/react-router";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ProtectedRoute } from "./ProtectedRoute";

const location = vi.hoisted(() => ({ href: "/", pathname: "/", searchStr: "", hash: "" }));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useRouterState: ({ select }: { select: (state: { location: typeof location }) => unknown }) =>
    select({ location }),
  Navigate: ({ search }: { search?: { redirect?: string } }) => <output>{search?.redirect}</output>,
}));
vi.mock("../lib/api-client", () => ({ refreshAuthSession: async () => false }));
afterEach(cleanup);

test.each(["/settings#personal/appearance", "/settings?scope=demo#personal/appearance"])(
  "preserves the protected deep link %s as the login destination",
  async (entry) => {
    const router = createRouter({
      routeTree: createRootRoute(),
      history: createMemoryHistory({ initialEntries: [entry] }),
    });
    Object.assign(location, router.latestLocation);
    render(<ProtectedRoute>Settings</ProtectedRoute>);
    expect((await screen.findByRole("status")).textContent).toBe(entry);
  },
);
