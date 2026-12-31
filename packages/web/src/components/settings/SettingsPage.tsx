import type { PlatformCapability } from "@kuintessence/shared/browser";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { ExternalLink, Loader2, LogOut, Monitor, Moon, Sun } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { api } from "../../lib/api-client";
import { clearServerAuthSession, getAuthState, setAuth, subscribeAuthState } from "../../lib/auth";
import { isLocalMode } from "../../lib/local-runtime";
import { usePlatformCapability } from "../../lib/platform-capabilities";
import { toUserFacingError } from "../../lib/user-facing-error";
import { cn } from "../../lib/utils";
import { FederationPageTitle } from "../federation/FederationLayout";
import { FunctionMaps } from "../function-maps/FunctionMaps";
import { MapPreferencesPanel } from "../function-maps/MapPreferencesPanel";
import { LanguageSelect } from "../LanguageSelect";
import { type ThemePreference, useTheme } from "../ThemeProvider";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { PageHeader, PageShell } from "../ui/page";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { AgentCertsPanel } from "./AgentCertsPanel";
import { AuthzAdminPanel } from "./AuthzAdminPanel";
import { ClusterFileRootsPanel } from "./ClusterFileRootsPanel";
import { CostRatesForm } from "./CostRatesForm";
import { DesensitizeAdminPanel } from "./DesensitizeAdminPanel";
import { FederationClustersPanel } from "./FederationClustersPanel";
import { FederationPermissionsPanel } from "./FederationPermissionsPanel";
import { FederationStoragePanel } from "./FederationStoragePanel";
import { FederationTrustPanel } from "./FederationTrustPanel";
import { NotificationsPanel } from "./NotificationsPanel";
import {
  canAccessOperation,
  canAccessOperationsLink,
  OPERATIONS_AREAS,
  OPERATIONS_LINKS,
  type OperationsArea,
  type OperationsLink,
  operationsHrefForRole,
} from "./operations-capabilities";
import { PlatformBrandingForm } from "./PlatformBrandingForm";
import { SandboxAccountMappingsPanel } from "./SandboxAccountMappingsPanel";
import { SandboxSecurityPanel } from "./SandboxSecurityPanel";
import { SSOConfigForm } from "./SSOConfigForm";
import { SshActiveSessions } from "./SshActiveSessions";
import { SshCredentialsForm } from "./SshCredentialsForm";
import { SshRecordingPlayer } from "./SshRecordingPlayer";

const SECURITY_SECTIONS = [
  "authz",
  "sso",
  "sandbox-security",
  "desensitize",
  "ssh-vault",
  "agent-certs",
  "federation-trust",
  "federation-clusters",
  "federation-permissions",
  "federation-storage",
  "ssh-sessions",
  "ssh-recordings",
];
const SECURITY_SECTION_MAPS: Record<string, string[]> = {
  authz: ["G12"],
  "ssh-vault": ["G14"],
  "agent-certs": ["G30"],
  "federation-clusters": ["G20", "T06"],
  "federation-trust": ["T05"],
};
const INFRASTRUCTURE_SECTIONS = ["cluster-file-roots", "cost-rates"];

const ROLES = ["user", "org_admin", "operator", "platform_admin", "super_admin"] as const;

function ThemeRow() {
  const { t } = useTranslation();
  const { theme, setTheme } = useTheme();
  const items: Array<{ value: ThemePreference; labelKey: string; icon: typeof Sun }> = [
    { value: "light", labelKey: "settings.themeLight", icon: Sun },
    { value: "dark", labelKey: "settings.themeDark", icon: Moon },
    { value: "system", labelKey: "settings.themeSystem", icon: Monitor },
  ];
  return (
    <ToggleGroup
      type="single"
      role="radiogroup"
      value={theme}
      onValueChange={(value) => {
        if (value) setTheme(value as ThemePreference);
      }}
      aria-label={t("settings.personalSections.appearance.title")}
      data-testid="settings-theme"
    >
      {items.map(({ value, labelKey, icon: Icon }) => (
        <ToggleGroupItem key={value} value={value} data-testid={`settings-theme-${value}`}>
          <Icon className="h-3.5 w-3.5" />
          {t(labelKey)}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

interface RoleRowProps {
  email: string | null;
  role: string | null;
}

function RoleRow({ email, role }: RoleRowProps) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState<string | null>(null);
  // Role switching uses the Server's development-only login endpoint.
  if (!email) return null;
  return (
    <div className="space-y-1.5" data-testid="settings-role">
      <div className="text-xs uppercase tracking-wide text-muted-foreground">
        {t("settings.roleDev")}
      </div>
      <div className="flex flex-wrap gap-2">
        {ROLES.map((r) => (
          <button
            key={r}
            type="button"
            data-testid={`settings-role-${r}`}
            disabled={busy !== null}
            onClick={async () => {
              setBusy(r);
              try {
                const res = await api.post<{ token: string; expiresIn: number }>("/auth/login", {
                  email,
                  role: r,
                });
                setAuth({ token: res.token, email, expiresIn: res.expiresIn, role: r });
                toast.success(t("settings.roleSwitched", { role: r }));
              } catch (err) {
                toast.error(toUserFacingError(err, t("settings.roleSwitchFailed")));
              } finally {
                setBusy(null);
              }
            }}
            className={cn(
              "flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs",
              role === r
                ? "border-brand bg-brand-soft"
                : "border-border text-muted-foreground hover:bg-muted/60",
            )}
          >
            {busy === r ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
            {r}
          </button>
        ))}
      </div>
      <p className="text-[11px] text-muted-foreground">{t("settings.roleNote")}</p>
    </div>
  );
}

interface ExpiryRowProps {
  expiresAt: number | null;
}

function ExpiryRow({ expiresAt }: ExpiryRowProps) {
  const { t } = useTranslation();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(id);
  }, []);

  if (expiresAt == null) {
    return (
      <div className="text-xs text-muted-foreground" data-testid="settings-expiry-unknown">
        {t("settings.tokenExpiryUnknown")}
      </div>
    );
  }

  const remaining = expiresAt - now;
  return (
    <div
      data-testid="settings-expiry"
      className="flex flex-wrap items-baseline gap-2 text-xs text-muted-foreground"
    >
      <span>{t("settings.tokenExpiresIn")}</span>
      <span className="font-mono tabular-nums" data-testid="settings-expiry-value">
        {remaining <= 0
          ? t("settings.sessionExpired")
          : t("settings.sessionMinutes", { count: Math.ceil(remaining / 60_000) })}
      </span>
    </div>
  );
}

interface OperationsMapProps {
  role: string | null;
  areas?: ReadonlyArray<OperationsArea>;
  capabilities?: ReadonlySet<PlatformCapability>;
}

export function OperationsMap({
  role,
  areas = OPERATIONS_AREAS,
  capabilities,
}: OperationsMapProps) {
  const { t } = useTranslation();
  const focused = areas.length === 1;
  return (
    <Card data-testid="settings-operations-map">
      <CardHeader>
        <CardTitle>{t("settings.operations.title")}</CardTitle>
      </CardHeader>
      <CardContent className={cn("grid grid-cols-1 gap-4", !focused && "xl:grid-cols-4")}>
        {areas.map((area) => (
          <div
            key={area}
            id={focused ? undefined : area}
            data-testid={`operations-area-${area}`}
            className="min-w-0 scroll-mt-4 space-y-2"
          >
            {!focused && (
              <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                {t(`settings.operations.area.${area}`)}
              </div>
            )}
            <div
              className={cn(
                "grid min-w-0 grid-cols-1 gap-2",
                focused && "md:grid-cols-2 xl:grid-cols-3",
              )}
            >
              {OPERATIONS_LINKS.filter((item) => item.area === area).map((item) => (
                <OperationLink key={item.key} item={item} role={role} capabilities={capabilities} />
              ))}
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

interface OperationLinkProps {
  item: OperationsLink;
  role: string | null;
  capabilities?: ReadonlySet<PlatformCapability>;
}

function OperationLink({ item, role, capabilities }: OperationLinkProps) {
  const { t } = useTranslation();
  const allowed = canAccessOperationsLink(role, item, capabilities);
  const Icon = item.icon;
  const content = (
    <>
      <div className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center">
        <Icon className="h-4 w-4" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium [overflow-wrap:anywhere]">
          {t(`settings.operations.link.${item.key}.title`)}
        </div>
        <div className="mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {t(`settings.operations.link.${item.key}.description`)}
        </div>
        {!allowed ? (
          <Badge variant="outline" className="mt-1">
            {t("settings.operations.requiresRole", { role: item.requiredRole })}
          </Badge>
        ) : null}
      </div>
      {allowed ? <ExternalLink className="h-3.5 w-3.5 shrink-0 text-muted-foreground" /> : null}
    </>
  );

  if (!allowed) {
    return <div className="flex min-w-0 items-start gap-2 py-3 opacity-70">{content}</div>;
  }

  return (
    <a
      href={operationsHrefForRole(role, item, capabilities)}
      target="_blank"
      rel="noreferrer"
      className="flex min-w-0 items-start gap-2 border-b border-border py-3 transition-colors hover:text-brand"
      data-testid={`settings-ops-link-${item.key}`}
    >
      {content}
    </a>
  );
}

export function SettingsPage() {
  const { t } = useTranslation();
  const [, setAuthRevision] = useState(0);
  const auth = getAuthState();
  const canManagePlatform = auth.role === "platform_admin" || auth.role === "super_admin";
  const canManageCost = auth.role === "super_admin";
  const navigate = useNavigate();
  const locationHash = useRouterState({ select: (state) => state.location.hash ?? "" }).replace(
    /^#/,
    "",
  );
  const focusSync = canManagePlatform && locationHash === "security/authz/sync";
  const [requestedTab, requestedSection] = locationHash.split("/");
  const requestedPlatformTab =
    requestedTab === "branding" || locationHash === "security/branding"
      ? "branding"
      : requestedTab === "security" || requestedTab === "infrastructure"
        ? requestedTab
        : null;
  const restrictedCost =
    requestedPlatformTab === "infrastructure" &&
    requestedSection === "cost-rates" &&
    !canManageCost;
  const restrictedPlatformPage =
    requestedPlatformTab !== null && (!canManagePlatform || restrictedCost);
  const invalidSection =
    requestedSection &&
    (requestedPlatformTab === "infrastructure" || requestedPlatformTab === "security") &&
    !(
      requestedPlatformTab === "infrastructure" ? INFRASTRUCTURE_SECTIONS : SECURITY_SECTIONS
    ).includes(requestedSection);
  const activeTab = canManagePlatform && requestedPlatformTab ? requestedPlatformTab : "personal";
  const personalSection =
    (!isLocalMode() &&
      (requestedSection === "notifications" || requestedSection === "execution-accounts")) ||
    requestedSection === "appearance"
      ? requestedSection
      : "account";
  const sections = (activeTab === "security" ? SECURITY_SECTIONS : INFRASTRUCTURE_SECTIONS).filter(
    (section) => section !== "cost-rates" || canManageCost,
  );
  const selectedSection = sections.includes(requestedSection ?? "")
    ? requestedSection
    : sections[0];
  const federationSection = selectedSection?.startsWith("federation-") ?? false;
  const showClusterFileRoots =
    activeTab === "infrastructure" &&
    selectedSection === "cluster-file-roots" &&
    canAccessOperation(auth.role, "org_admin");
  const mapIds: string[] = [];
  if (activeTab === "personal" && personalSection === "account") mapIds.push("D05");
  if (activeTab === "security") {
    if (!requestedSection) mapIds.push("G13");
    if (selectedSection) mapIds.push(...(SECURITY_SECTION_MAPS[selectedSection] ?? []));
  }
  if (showClusterFileRoots) mapIds.push("G15");

  const pageTitle =
    activeTab === "personal"
      ? t(`settings.personalSections.${personalSection}.title`)
      : federationSection || activeTab === "infrastructure"
        ? t(`settings.sections.${selectedSection}`)
        : t(`settings.tabs.${activeTab}`);
  useEffect(() => subscribeAuthState(() => setAuthRevision((value) => value + 1)), []);

  useEffect(() => {
    if (focusSync || !requestedSection || activeTab !== requestedPlatformTab) return;
    // Each deep link shows a single section. Keep its title and section navigation in view.
    const frame = window.requestAnimationFrame(() => {
      document.getElementById("settings-page")?.scrollIntoView({ block: "start" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeTab, requestedPlatformTab, requestedSection, focusSync]);
  if (!canManagePlatform && locationHash === "security/ssh-recordings") {
    return <AuditRecordings />;
  }
  return (
    <PageShell
      id="settings-page"
      data-testid="settings-page"
      className="scroll-mt-[var(--page-top)]"
    >
      {restrictedPlatformPage || invalidSection ? (
        <div data-testid="settings-restricted-deep-link" className="space-y-4">
          <PageHeader
            title={t(
              !restrictedPlatformPage
                ? "settings.restrictedDeepLink.missing"
                : "settings.restrictedDeepLink.title",
            )}
            subtitle={
              !restrictedPlatformPage
                ? undefined
                : t(
                    restrictedCost
                      ? "settings.restrictedDeepLink.cost"
                      : "settings.restrictedDeepLink.description",
                  )
            }
          />
          <section>
            <CardContent className="flex flex-wrap items-center justify-between gap-3 py-4">
              <p className="text-sm text-muted-foreground">
                {t(
                  restrictedCost
                    ? "settings.restrictedDeepLink.costGuidance"
                    : "settings.restrictedDeepLink.guidance",
                )}
              </p>
              <Button type="button" variant="outline" onClick={() => navigate({ to: "/settings" })}>
                {t("settings.restrictedDeepLink.returnToAccessible")}
              </Button>
            </CardContent>
          </section>
        </div>
      ) : (
        <>
          <PageHeader
            title={pageTitle}
            mapAction={mapIds.length > 0 ? <FunctionMaps ids={mapIds} /> : null}
          />

          {activeTab === "personal" ? (
            <div className="space-y-4">
              {personalSection === "account" ? (
                <section>
                  <CardHeader>
                    <CardTitle>{t("settings.account")}</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <dl className="grid min-w-0 grid-cols-1 gap-x-3 gap-y-2 text-sm sm:grid-cols-[120px_minmax(0,1fr)]">
                      <dt className="text-muted-foreground">{t("settings.signedInAs")}</dt>
                      <dd className="min-w-0 break-all font-mono">{auth.email ?? "—"}</dd>
                      <dt className="text-muted-foreground">{t("settings.role")}</dt>
                      <dd className="min-w-0 break-all font-mono">{auth.role ?? "user"}</dd>
                    </dl>
                    {isLocalMode() ? (
                      <p className="text-sm text-muted-foreground">{t("common.localSession")}</p>
                    ) : (
                      <>
                        <ExpiryRow expiresAt={auth.expiresAt} />
                        <Button
                          variant="outline"
                          size="sm"
                          data-testid="settings-logout"
                          onClick={async () => {
                            void clearServerAuthSession();
                            navigate({ to: "/login" });
                          }}
                        >
                          <LogOut className="h-3.5 w-3.5" />
                          {t("common.signOut")}
                        </Button>
                      </>
                    )}
                  </CardContent>
                </section>
              ) : null}

              {personalSection === "notifications" ? (
                <NotificationsPanel key={auth.email} account={auth.email ?? ""} />
              ) : null}

              {personalSection === "execution-accounts" ? <SandboxAccountMappingsPanel /> : null}

              {personalSection === "appearance" ? (
                <section>
                  <CardHeader>
                    <CardTitle>{t("settings.appearance")}</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-6">
                    <ThemeRow />
                    <LanguageSelect />
                    <MapPreferencesPanel key={auth.email} />
                  </CardContent>
                </section>
              ) : null}

              {personalSection === "account" && import.meta.env.DEV ? (
                <section data-testid="settings-developer-card">
                  <CardHeader>
                    <CardTitle>{t("settings.developer")}</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <RoleRow email={auth.email} role={auth.role} />
                    <div className="text-xs text-muted-foreground">
                      {t("settings.serverUrl")}:{" "}
                      <code>{import.meta.env.VITE_SERVER_URL ?? window.location.origin}</code>
                    </div>
                  </CardContent>
                </section>
              ) : null}
            </div>
          ) : null}

          {activeTab === "security" && !federationSection ? (
            <nav
              aria-label={pageTitle}
              className="flex flex-wrap gap-1.5"
              data-testid="settings-section-navigation"
            >
              {sections
                .filter((section) => !section.startsWith("federation-"))
                .map((section) => (
                  <Button
                    key={section}
                    variant={selectedSection === section ? "secondary" : "ghost"}
                    size="sm"
                    aria-current={selectedSection === section ? "page" : undefined}
                    onClick={() => navigate({ to: "/settings", hash: `${activeTab}/${section}` })}
                  >
                    {t(`settings.sections.${section}`)}
                  </Button>
                ))}
            </nav>
          ) : null}

          {activeTab === "security" ? (
            <div className="space-y-4">
              {selectedSection === "federation-clusters" ? (
                <section
                  id="federation-clusters"
                  data-flow-target="t06.n1"
                  tabIndex={-1}
                  className="federation-settings min-w-0 scroll-mt-4"
                >
                  <FederationPageTitle value={pageTitle}>
                    <FederationClustersPanel />
                  </FederationPageTitle>
                </section>
              ) : null}
              {selectedSection === "federation-permissions" ? (
                <section
                  id="federation-permissions"
                  className="federation-settings min-w-0 scroll-mt-4"
                >
                  <FederationPageTitle value={pageTitle}>
                    <FederationPermissionsPanel />
                  </FederationPageTitle>
                </section>
              ) : null}
              {selectedSection === "federation-storage" ? (
                <section
                  id="federation-storage"
                  className="federation-settings min-w-0 scroll-mt-4"
                >
                  <FederationPageTitle value={pageTitle}>
                    <FederationStoragePanel />
                  </FederationPageTitle>
                </section>
              ) : null}
              {selectedSection === "federation-trust" ? (
                <section id="federation-trust" className="federation-settings min-w-0 scroll-mt-4">
                  <FederationPageTitle value={pageTitle}>
                    <FederationTrustPanel />
                  </FederationPageTitle>
                </section>
              ) : null}
              {canManagePlatform ? (
                <section
                  id="sandbox-security"
                  hidden={selectedSection !== "sandbox-security"}
                  className="min-w-0 scroll-mt-4"
                >
                  <SandboxSecurityPanel />
                </section>
              ) : null}
              {canManagePlatform ? (
                <section
                  id="authz"
                  hidden={selectedSection !== "authz"}
                  className="min-w-0 scroll-mt-4"
                >
                  <AuthzAdminPanel
                    showBreakGlass={auth.role === "super_admin"}
                    focusSync={focusSync}
                  />
                </section>
              ) : null}
              {canManagePlatform && selectedSection === "sso" ? (
                <section id="sso" className="min-w-0 scroll-mt-4">
                  <SSOConfigForm />
                </section>
              ) : null}
              {canManagePlatform ? (
                <section
                  id="desensitize"
                  hidden={selectedSection !== "desensitize"}
                  className="min-w-0 scroll-mt-4"
                >
                  <DesensitizeAdminPanel />
                </section>
              ) : null}
              {canManagePlatform ? (
                <section
                  id="ssh-vault"
                  data-flow-target="g14.n1"
                  tabIndex={-1}
                  hidden={selectedSection !== "ssh-vault"}
                  className="min-w-0 scroll-mt-4"
                >
                  <SshCredentialsForm />
                </section>
              ) : null}
              {canManagePlatform ? (
                <section
                  id="agent-certs"
                  hidden={selectedSection !== "agent-certs"}
                  className="min-w-0 scroll-mt-4"
                >
                  <AgentCertsPanel />
                </section>
              ) : null}
              {canManagePlatform ? (
                <section
                  id="ssh-sessions"
                  data-flow-target="g14.n3"
                  tabIndex={-1}
                  hidden={selectedSection !== "ssh-sessions"}
                  className="min-w-0 scroll-mt-4"
                >
                  <SshActiveSessions />
                </section>
              ) : null}
              {canManagePlatform ? (
                <section
                  id="ssh-recordings"
                  data-flow-target="g14.n4"
                  tabIndex={-1}
                  hidden={selectedSection !== "ssh-recordings"}
                  className="min-w-0 scroll-mt-4"
                >
                  {selectedSection === "ssh-recordings" && <RecordingAccess readOnly={false} />}
                </section>
              ) : null}
            </div>
          ) : null}

          {activeTab === "branding" && (
            <section id="branding" className="min-w-0">
              <PlatformBrandingForm standalone />
            </section>
          )}

          {activeTab === "infrastructure" ? (
            <div className="space-y-4">
              {showClusterFileRoots ? (
                <section id="cluster-file-roots" className="min-w-0 scroll-mt-4">
                  <ClusterFileRootsPanel />
                </section>
              ) : null}
              {selectedSection === "cost-rates" && canManageCost ? (
                <section id="cost-rates" className="min-w-0 scroll-mt-4">
                  <CostRatesForm showHeading={false} />
                </section>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </PageShell>
  );
}

function AuditRecordings() {
  const { t } = useTranslation();
  return (
    <PageShell id="settings-page">
      <PageHeader title={t("settings.sections.ssh-recordings")} />
      <RecordingAccess readOnly />
    </PageShell>
  );
}

function RecordingAccess({ readOnly }: { readOnly: boolean }) {
  const { t } = useTranslation();
  const access = usePlatformCapability("audit.recording.view", true);
  if (access.error) {
    return <Button onClick={access.retry}>{t("common.retry")}</Button>;
  }
  if (!access.ready) return <p role="status">{t("common.loading")}</p>;
  if (!access.allowed) return <p role="alert">{t("settings.restrictedDeepLink.title")}</p>;
  return <SshRecordingPlayer readOnly={readOnly} />;
}
