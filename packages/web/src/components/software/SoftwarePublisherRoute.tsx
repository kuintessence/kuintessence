import { Link } from "@tanstack/react-router";
import { ArrowLeft, RefreshCw, ShieldOff } from "lucide-react";
import { type ReactNode, useLayoutEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { getAuthState } from "../../lib/auth";
import { type SoftwareSection, softwareCatalogDestination } from "../../lib/software-navigation";
import { useSoftwarePublishingAccess } from "../../lib/software-publishing-access";
import { carryListReturn } from "../../lib/use-list-history";
import { Button } from "../ui/button";
import { PageHeader, PageShell } from "../ui/page";

export function SoftwarePublisherRoute({
  children,
  platformOnly = false,
  returnSection = "templates",
}: {
  children: ReactNode;
  platformOnly?: boolean;
  returnSection?: SoftwareSection;
}) {
  const { t } = useTranslation();
  const access = useSoftwarePublishingAccess();
  const [opened, setOpened] = useState(false);
  useLayoutEffect(() => {
    if (access.canPublish) setOpened(true);
  }, [access.canPublish]);
  if (!access.ready) return null;
  if (access.error) {
    return (
      <PageShell data-testid="software-publisher-capability-error">
        <PageHeader title={t("software.manage.publishAccessTitle")} />
        <div className="space-y-3 py-4" role="alert">
          <p className="text-sm text-status-failed">
            {t("workspace.capabilitiesFailedDescription")}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={access.retry}>
            <RefreshCw />
            {t("workspace.retryCapabilities")}
          </Button>
        </div>
      </PageShell>
    );
  }
  const role = getAuthState().role;
  const hasPlatformScope = role === "platform_admin" || role === "super_admin";
  const allowedScope = !platformOnly || hasPlatformScope;
  const keepDraft = opened && access.authorized && allowedScope && access.desktopRequired;
  const showEditor = access.canPublish && allowedScope;
  function notice() {
    return (
      <PageShell data-testid="software-publisher-denied">
        <PageHeader
          title={t("software.manage.publishAccessTitle")}
          subtitle={t(
            access.desktopRequired
              ? "software.manage.useDesktop"
              : "software.manage.publishAccessDenied",
          )}
        />
        <div className="flex items-start gap-2 border-border py-4 text-sm text-muted-foreground">
          <ShieldOff className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="space-y-3">
            {!access.desktopRequired && <p>{t("software.manage.publishAccessGuidance")}</p>}
            <Button asChild type="button" variant="outline" size="sm">
              <Link state={carryListReturn} {...softwareCatalogDestination(returnSection)}>
                <ArrowLeft />
                {t("software.manage.backToSoftware")}
              </Link>
            </Button>
          </div>
        </div>
      </PageShell>
    );
  }
  return (
    <>
      {(showEditor || keepDraft) && (
        <div
          className={showEditor ? "contents" : "hidden"}
          hidden={!showEditor}
          inert={!showEditor}
        >
          {children}
        </div>
      )}
      {!showEditor && notice()}
    </>
  );
}
