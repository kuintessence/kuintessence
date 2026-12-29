import { createFileRoute, useRouterState } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { CpCapabilityError } from "../components/cp/CpCapabilityError";
import { SoftwarePolicyTable } from "../components/cp/SoftwarePolicyTable";
import { RecipeRepositoriesPanel } from "../components/software/RecipeRepositoriesPanel";
import { SpackMaterialsPanel } from "../components/software/SpackMaterialsPanel";
import { usePlatformCapability } from "../lib/platform-capabilities";
import { useMobileMutationBlocked } from "../lib/use-mobile-mutation-blocked";

export function CpSoftwarePage({
  agentId,
  onViewChange,
}: {
  agentId?: string;
  onViewChange?: (view: string) => void;
}) {
  const hash = useRouterState({ select: (state) => state.location.hash });
  const view = hash === "runtime" || hash === "preview" ? hash : "clusters";
  const { t } = useTranslation();
  const mobileReadOnly = useMobileMutationBlocked("/cp/software");
  const management = usePlatformCapability("workspace.provider.manage");
  if (!management.ready) return null;
  if (management.error) return <CpCapabilityError retry={management.retry} />;
  return (
    <div className="space-y-4">
      <SoftwarePolicyTable
        key={agentId}
        initialAgentId={agentId}
        showPendingReviews={hash === "preinstalled-reviews"}
        canManage={management.allowed}
        view={view}
        onViewChange={onViewChange}
      />
      <details
        open={!mobileReadOnly}
        className="border-b border-border"
        data-testid="cp-software-material-details"
      >
        <summary className="cursor-pointer py-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">
          {t("software.materialManagement")}
        </summary>
        <div className="space-y-4 py-4">
          <RecipeRepositoriesPanel canManage={management.allowed} />
          <SpackMaterialsPanel canManage={management.allowed} />
        </div>
      </details>
    </div>
  );
}

export const Route = createFileRoute("/cp/software")({
  validateSearch: (search: Record<string, unknown>): { agentId?: string } => ({
    agentId: typeof search.agentId === "string" ? search.agentId : undefined,
  }),
  component: function SoftwareRoute() {
    const navigate = Route.useNavigate();
    return (
      <CpSoftwarePage
        agentId={Route.useSearch().agentId}
        onViewChange={(view) => {
          void navigate({
            hash: view === "clusters" ? "" : view,
            search: true,
            resetScroll: false,
          });
        }}
      />
    );
  },
});
