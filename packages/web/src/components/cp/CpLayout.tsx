import { ShieldOff } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useActiveOrganizationId } from "../../lib/active-organization";
import { usePlatformCapability } from "../../lib/platform-capabilities";
import { CpCapabilityError } from "./CpCapabilityError";

export interface CpLayoutProps {
  children: ReactNode;
  report?: boolean;
}

export function CpLayout({ children, report = false }: CpLayoutProps) {
  const { t } = useTranslation();
  const organizationId = useActiveOrganizationId();
  const access = usePlatformCapability("workspace.provider.view", report);

  if (!access.ready) return null;

  if (access.error) {
    return <CpCapabilityError retry={access.retry} />;
  }

  if (!access.allowed) {
    return (
      <div
        className="flex items-start gap-2 border-border py-4 text-sm text-muted-foreground"
        data-testid="cp-rbac-denied"
      >
        <ShieldOff className="mt-0.5 h-4 w-4 shrink-0" />
        <span>{t("cp.access.viewRequired")}</span>
      </div>
    );
  }

  // Center access can survive a change in audit or organization scope. Reset
  // only report results in that case, keeping unrelated form drafts intact.
  const reportScope = report
    ? access.contexts
        .map((context) =>
          context.type === "organization" ? `${context.id}:${context.membershipRole}` : context.id,
        )
        .sort()
    : null;
  return (
    <div className="kq-ops space-y-4" data-testid="cp-layout">
      <Fragment key={JSON.stringify([organizationId, reportScope])}>{children}</Fragment>
    </div>
  );
}
