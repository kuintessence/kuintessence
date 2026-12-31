import { createFileRoute, Outlet, useRouterState } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { CpLayout } from "../components/cp/CpLayout";
import { ProtectedRoute } from "../components/ProtectedRoute";
import { Button } from "../components/ui/button";
import { ErrorState, LoadingState } from "../components/ui/content-state";
import { useOrganizationContext } from "../lib/use-organization-name";

function CenterContent() {
  const { t } = useTranslation();
  const context = useOrganizationContext();
  // The selector can be collapsed on a phone. Resolve the same scope before
  // any page requests counts or resources for a provisional organization.
  if (context.isPending) return <LoadingState>{t("common.loading")}</LoadingState>;
  if (context.isError) {
    return (
      <ErrorState
        actions={
          <Button variant="outline" size="sm" onClick={() => void context.refetch()}>
            {t("cp.organizationSelector.retry")}
          </Button>
        }
      >
        {t("cp.organizationSelector.loadFailed")}
      </ErrorState>
    );
  }
  return <Outlet />;
}

function CenterRoute() {
  const report = useRouterState({
    select: ({ location }) =>
      location.pathname === "/cp/audit" ||
      (location.pathname === "/cp/metering" && location.hash !== "cost-rates"),
  });
  return (
    <ProtectedRoute>
      <CpLayout report={report}>
        <CenterContent />
      </CpLayout>
    </ProtectedRoute>
  );
}

export const Route = createFileRoute("/cp")({
  component: CenterRoute,
});
