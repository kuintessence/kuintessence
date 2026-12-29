import { createFileRoute, Outlet, useRouterState } from "@tanstack/react-router";
import { OrganizationQueryScope } from "../components/OrganizationQueryScope";
import { ProtectedRoute } from "../components/ProtectedRoute";
import { SoftwarePage } from "../components/software/SoftwarePage";

function SoftwareRouteComponent() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  return (
    <ProtectedRoute>
      {pathname === "/software" ? (
        <OrganizationQueryScope>
          <SoftwarePage />
        </OrganizationQueryScope>
      ) : (
        <Outlet />
      )}
    </ProtectedRoute>
  );
}

export const Route = createFileRoute("/software")({
  component: SoftwareRouteComponent,
});
