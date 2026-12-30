import { createFileRoute, Link } from "@tanstack/react-router";
import { ShieldOff } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ProtectedRoute } from "../components/ProtectedRoute";
import { TerminalPage } from "../components/terminal/TerminalPage";

import { PageHeader, PageShell } from "../components/ui/page";
import { RefreshButton } from "../components/ui/refresh-button";
import { usePlatformCapability } from "../lib/platform-capabilities";

function TerminalRoutePage() {
  const { t } = useTranslation();
  const access = usePlatformCapability("terminal.open");
  if (!access.ready) return null;
  if (access.allowed) return <TerminalPage />;

  return (
    <PageShell>
      <PageHeader title={t("terminal.title")} />
      {access.error ? (
        <div className="space-y-3 py-4" role="alert">
          <p className="text-sm text-status-failed">
            {t("workspace.capabilitiesFailedDescription")}
          </p>
          <RefreshButton onClick={access.retry} label={t("workspace.retryCapabilities")} />
        </div>
      ) : (
        <div className="flex items-start gap-2 py-4 text-sm text-muted-foreground">
          <ShieldOff className="mt-0.5 size-4 shrink-0" />
          <div className="space-y-3">
            <p>{t("terminal.unauthorized")}</p>
            <Link to="/jobs/new" className="text-brand underline underline-offset-4">
              {t("agents.checkPlacement")}
            </Link>
          </div>
        </div>
      )}
    </PageShell>
  );
}

export const Route = createFileRoute("/terminal")({
  component: () => (
    <ProtectedRoute>
      <TerminalRoutePage />
    </ProtectedRoute>
  ),
});
