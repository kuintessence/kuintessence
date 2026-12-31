import { Avatar } from "@fluentui/react-components";
import { PLATFORM_BRANDING_ASSET_PATHS } from "@kuintessence/shared/browser";
import { Link, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  GitBranch,
  ListTodo,
  LogIn,
  LogOut,
  Menu,
  Monitor,
  Moon,
  Plus,
  Settings as SettingsIcon,
  Sun,
  User,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Toaster } from "sonner";
import { useActiveOrganizationId } from "../lib/active-organization";
import { refreshAuthSession } from "../lib/api-client";
import {
  clearAuth,
  clearServerAuthSession,
  getAuthState,
  setAuth,
  subscribeAuthState,
} from "../lib/auth";
import { redirectToLogin, takePostLoginRedirect } from "../lib/auth-redirect";
import { isLocalMode, useLocalCapabilities } from "../lib/local-mode";
import {
  applyPlatformBrandingDocument,
  PlatformBrandingContext,
  usePlatformBranding,
} from "../lib/platform-branding";
import { toCapabilitySet, useMeCapabilities } from "../lib/platform-capabilities";
import { resolveSoftwareSection, softwareCatalogDestination } from "../lib/software-navigation";
import { useMediaQuery } from "../lib/use-media-query";
import { useOnlineStatus } from "../lib/use-online-status";
import { cn } from "../lib/utils";

const toasterOptions = { classNames: { toast: "kq-motion--toast font-sans" } };

import { carryListReturn } from "../lib/use-list-history";
import { canCreateWorkflow } from "../lib/workflow-access";
import { CapabilityLoadingOverlay } from "./CapabilityLoadingOverlay";
import { FederationContext } from "./federation/FederationLayout";
import { NotificationBell } from "./NotificationBell";
import {
  SchedulingOrganizationRequired,
  SchedulingOrganizationSelector,
} from "./SchedulingOrganization";
import { useTheme } from "./ThemeProvider";
import { Button } from "./ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { WorkspaceSidebar } from "./WorkspaceSidebar";
import {
  canUseWorkspaceIdentity,
  getWorkspaceIdentity,
  inferWorkspaceIdentity,
  isWorkspaceNavItemActive,
  WORKSPACE_DOMAINS,
  WORKSPACE_IDENTITIES,
  type WorkspaceDomainId,
  type WorkspaceIdentity,
  type WorkspaceRoute,
} from "./workspace-navigation";

const SIDEBAR_KEY = "kq.sidebar-expanded";

interface ParentDestination {
  to: WorkspaceRoute;
  hash?: string;
}

function getParentDestination(pathname: string, hash: string): ParentDestination | null {
  if (pathname === "/") return null;
  const section = hash.replace(/^#/, "");
  if (pathname === "/operations" && section && section !== "overview") {
    return { to: "/operations", hash: "overview" };
  }
  if (pathname === "/interconnect" || pathname === "/providers") {
    return { to: "/operations", hash: "overview" };
  }
  if (pathname.startsWith("/software/")) {
    const section = resolveSoftwareSection(pathname, "");
    if (section) return softwareCatalogDestination(section);
  }
  if (pathname.startsWith("/cp/") && pathname !== "/cp/") return { to: "/cp" };
  if (pathname.startsWith("/agents/")) return { to: "/agents" };
  if (pathname.startsWith("/workflows/")) {
    return { to: "/workflows" };
  }
  if (pathname.startsWith("/jobs/")) return { to: "/jobs" };
  return { to: "/" };
}

function readStoredExpanded(): boolean {
  if (typeof window === "undefined") return true;
  return window.localStorage.getItem(SIDEBAR_KEY) !== "false";
}

function persistExpanded(next: boolean) {
  try {
    window.localStorage.setItem(SIDEBAR_KEY, next ? "true" : "false");
  } catch {
    // localStorage unavailable — ignore
  }
}

/**
 * Picks up OIDC callback metadata once on mount, persists display/session
 * state via setAuth, then strips auth params from the URL.
 *
 * Runs synchronously inside the first render via a module-level guard so
 * other hooks (e.g. `getAuthState()` in the same component) see the
 * persisted session immediately.
 */
let oidcLandingHandled = false;
function consumeOidcLanding(): void {
  if (oidcLandingHandled) return;
  if (typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.search);
  const token = params.get("token");
  const cookieSession = params.get("session") === "cookie";
  if (!token && !cookieSession) return;
  oidcLandingHandled = true;
  const expiresIn = Number.parseInt(params.get("expiresIn") ?? "0", 10) || undefined;
  const email = params.get("email") ?? "";
  const role = cookieSession ? undefined : (params.get("role") ?? undefined);
  setAuth({ token: cookieSession ? null : (token ?? undefined), email, expiresIn, role });
  // Strip the auth params from the URL — preserve other params + hash.
  for (const k of ["token", "session", "expiresIn", "email", "role"]) params.delete(k);
  const next = params.toString();
  const cleanedUrl = `${window.location.pathname}${next ? `?${next}` : ""}${window.location.hash}`;
  const redirect = takePostLoginRedirect();
  if (redirect && redirect !== cleanedUrl) {
    window.location.replace(redirect);
    return;
  }
  window.history.replaceState({}, "", cleanedUrl);
}

export function AppShell() {
  consumeOidcLanding();
  const [, setAuthRevision] = useState(0);
  const collapseSidebarOnNavigate = useMediaQuery("(max-width: 1023px)");
  const [desktopExpanded, setDesktopExpanded] = useState<boolean>(() => readStoredExpanded());
  const [mobileExpanded, setMobileExpanded] = useState(false);
  const expanded = collapseSidebarOnNavigate ? mobileExpanded : desktopExpanded;
  const setExpanded = collapseSidebarOnNavigate ? setMobileExpanded : setDesktopExpanded;
  const auth = getAuthState();
  const online = useOnlineStatus();
  const compact = useMediaQuery("(max-width: 767px)");
  const navigate = useNavigate();
  const { i18n, t } = useTranslation();
  const { theme, setTheme, resolved, fluent } = useTheme();
  const location = useRouterState({
    select: (state) => ({ pathname: state.location.pathname, hash: state.location.hash }),
  });
  const matchPath = location.pathname;
  const matchHash = location.hash ?? "";
  const listPage =
    fluent && ["/jobs", "/workflows", "/files", "/agents", "/data-market"].includes(matchPath);
  const parentDestination =
    fluent && matchPath === "/jobs/new" ? null : getParentDestination(matchPath, matchHash);
  const local = isLocalMode();
  const capabilities = useLocalCapabilities();
  const platformBranding = usePlatformBranding(
    auth.isAuthenticated && !local && matchPath !== "/login",
  );
  const { branding } = platformBranding;
  const brandingLanguage = i18n?.resolvedLanguage ?? i18n?.language ?? "zh";
  const capabilityState = useMeCapabilities(
    auth.isAuthenticated && !local && matchPath !== "/login",
  );
  const serverCapabilities = toCapabilitySet(capabilityState.data);
  const organizationId = useActiveOrganizationId();
  const memberships =
    capabilityState.data?.contexts?.filter((item) => item.type === "organization") ?? [];
  const multipleOrganizations =
    serverCapabilities.has("workspace.consumer.access") &&
    !serverCapabilities.has("workspace.platform.operate") &&
    memberships.length > 1;
  const pagePath = matchPath.replace(/\/+$/, "");
  const schedulingPage =
    ["/jobs", "/jobs/new", "/workflows", "/workflows/new", "/agents"].includes(pagePath) ||
    (pagePath === "/settings" && matchHash === "personal/execution-accounts");
  const selectionRequired =
    multipleOrganizations &&
    (!organizationId || capabilityState.data?.activeContextId !== `organization:${organizationId}`);
  const availableIdentities = WORKSPACE_IDENTITIES.filter((identity) =>
    canUseWorkspaceIdentity(identity, auth.role, local, capabilities, serverCapabilities),
  );
  const routeIdentityId = inferWorkspaceIdentity(matchPath, matchHash);
  const activeIdentity =
    availableIdentities.find((identity) => identity.id === routeIdentityId) ??
    availableIdentities[0] ??
    getWorkspaceIdentity("consumer");

  const activeSection = activeIdentity.sections.find((section) =>
    section.items.some((item) => isWorkspaceNavItemActive(item, matchPath, matchHash)),
  );

  useEffect(() => {
    persistExpanded(desktopExpanded);
  }, [desktopExpanded]);

  useEffect(() => {
    applyPlatformBrandingDocument(branding, brandingLanguage, PLATFORM_BRANDING_ASSET_PATHS.logo);
  }, [branding, brandingLanguage]);

  useEffect(() => {
    const refreshAuthState = () => setAuthRevision((value) => value + 1);
    return subscribeAuthState(refreshAuthState);
  }, []);

  useEffect(() => {
    if (!auth.isAuthenticated) return;
    let cancelled = false;
    const remaining = auth.expiresAt === null ? Infinity : auth.expiresAt - Date.now();
    // A final, short-lived cookie is capped by the absolute session deadline.
    // Wait for expiry instead of repeatedly rotating it in its last seconds.
    const refreshAheadMs = remaining > 15_000 ? Math.min(60_000, remaining / 5) : 0;
    const delay = auth.role
      ? Math.max(1_000, (auth.expiresAt ?? Date.now() + 300_000) - Date.now() - refreshAheadMs)
      : 0;
    const timer = window.setTimeout(
      () => {
        const renewBeforeExpiry =
          auth.role && auth.expiresAt && refreshAheadMs > 0 ? auth.expiresAt : undefined;
        refreshAuthSession(renewBeforeExpiry).then((refreshed) => {
          if (cancelled || auth.revision !== getAuthState().revision) return;
          if (refreshed) {
            setAuthRevision((value) => value + 1);
            return;
          }
          if (auth.expiresAt !== null && auth.expiresAt <= Date.now()) {
            clearAuth("expired");
            redirectToLogin(true);
          }
        });
      },
      Math.min(delay, 2_147_000_000),
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [auth.expiresAt, auth.isAuthenticated, auth.role, auth.revision]);

  if (matchPath === "/login") {
    return (
      <div className="min-h-screen bg-background text-foreground">
        <Outlet />
        <Toaster
          position={compact ? "top-center" : "bottom-right"}
          theme={resolved}
          richColors
          closeButton
          toastOptions={toasterOptions}
        />
      </div>
    );
  }

  const selectIdentity = (identity: WorkspaceIdentity) => {
    setExpanded(!fluent || !collapseSidebarOnNavigate);
    navigate(identity.entry);
  };

  const selectDomain = (domain: WorkspaceDomainId) => {
    const target = availableIdentities.find((identity) => identity.domain === domain);
    if (target) selectIdentity(target);
  };

  return (
    <div className="kq-workspace min-h-screen overflow-x-clip text-foreground">
      <button
        type="button"
        className="sr-only focus:fixed focus:top-2 focus:left-4 focus:z-50 focus:not-sr-only focus:rounded-md focus:bg-card focus:px-4 focus:py-2 focus:text-sm focus:font-medium"
        onClick={() => document.getElementById("main-content")?.focus()}
      >
        {t("workspace.skipToMain")}
      </button>
      <WorkspaceSidebar
        fluent={fluent}
        expanded={expanded}
        identity={activeIdentity}
        branding={branding}
        identities={availableIdentities}
        role={auth.role}
        local={local}
        capabilities={capabilities}
        serverCapabilities={serverCapabilities}
        collapseOnNavigate={collapseSidebarOnNavigate}
        isNavItemActive={(item) => isWorkspaceNavItemActive(item, matchPath, matchHash)}
        onNavigate={() => setExpanded(false)}
        onSelectDomain={selectDomain}
        onToggle={() => setExpanded((value) => !value)}
      />

      <div
        className={cn(
          "flex min-h-screen flex-col motion-safe:transition-[padding] duration-200",
          expanded ? "lg:pl-64 xl:pl-72 fluent:lg:pl-52" : "lg:pl-16",
        )}
      >
        <Topbar
          domainMenu={
            fluent && (
              <DomainMenu
                identity={activeIdentity}
                identities={availableIdentities}
                onSelect={selectDomain}
              />
            )
          }
          showNotifications={
            auth.isAuthenticated &&
            !local &&
            availableIdentities.some((identity) => identity.id === "personal")
          }
          listPage={listPage}
          workspaceLabel={t(activeSection?.labelKey ?? activeIdentity.labelKey)}
          localJobOnly={
            local &&
            capabilities?.submit === true &&
            !capabilities.workflows &&
            !["/jobs", "/jobs/new"].includes(matchPath)
          }
          canCreateWorkflow={
            (!local || capabilities?.workflows === true) &&
            canCreateWorkflow(local, serverCapabilities) &&
            !(fluent && ["/jobs", "/jobs/new", "/workflows", "/workflows/new"].includes(matchPath))
          }
          canGoBack={parentDestination !== null}
          sidebarExpanded={expanded}
          onBack={() => {
            if (!parentDestination) return;
            const returning =
              parentDestination.to === "/software" || parentDestination.to === "/workflows";
            navigate(
              returning ? { ...parentDestination, state: carryListReturn } : parentDestination,
            );
          }}
          onOpenSidebar={() => setExpanded(true)}
          theme={theme}
          onThemeChange={setTheme}
          resolved={resolved}
          auth={auth}
          onOpenPersonal={() => selectIdentity(getWorkspaceIdentity("personal"))}
          onLogout={async () => {
            void clearServerAuthSession();
            navigate({ to: "/login" });
          }}
        />
        {!online && (
          <div role="alert" className="border-b bg-card px-4 py-2 text-sm">
            {t("common.offlineNotice")}
          </div>
        )}
        <main
          id="main-content"
          tabIndex={-1}
          className="kq-page-width kq-canvas flex min-w-0 flex-1 flex-col pb-6"
        >
          <FederationContext.Provider value={capabilityState.data}>
            <PlatformBrandingContext.Provider value={platformBranding}>
              <SchedulingOrganizationRequired.Provider
                value={
                  selectionRequired ||
                  capabilityState.status === "loading" ||
                  capabilityState.status === "error"
                }
              >
                {multipleOrganizations && schedulingPage && (
                  <SchedulingOrganizationSelector
                    memberIds={memberships.map((membership) => membership.organizationId)}
                  />
                )}
                <Outlet />
              </SchedulingOrganizationRequired.Provider>
            </PlatformBrandingContext.Provider>
          </FederationContext.Provider>
        </main>
      </div>

      <Toaster
        position={compact ? "top-center" : "bottom-right"}
        theme={resolved}
        richColors
        closeButton
        toastOptions={toasterOptions}
      />
      {!local ? (
        <CapabilityLoadingOverlay
          state={capabilityState}
          branding={branding}
          onRetry={capabilityState.retry}
        />
      ) : null}
    </div>
  );
}

interface TopbarProps {
  domainMenu: ReactNode;
  listPage: boolean;
  workspaceLabel: string;
  showNotifications: boolean;
  localJobOnly: boolean;
  canCreateWorkflow: boolean;
  canGoBack: boolean;
  sidebarExpanded: boolean;
  onBack: () => void;
  onOpenSidebar: () => void;
  theme: "light" | "dark" | "system";
  onThemeChange: (next: "light" | "dark" | "system") => void;
  resolved: "light" | "dark";
  auth: ReturnType<typeof getAuthState>;
  onOpenPersonal: () => void;
  onLogout: () => void;
}

function Topbar({
  domainMenu,
  listPage,
  workspaceLabel,
  showNotifications,
  localJobOnly,
  canCreateWorkflow,
  canGoBack,
  sidebarExpanded,
  onBack,
  onOpenSidebar,
  theme,
  onThemeChange,
  resolved,
  auth,
  onOpenPersonal,
  onLogout,
}: TopbarProps) {
  const { t } = useTranslation();
  return (
    <header className="sticky top-0 z-20 flex h-14 items-center bg-background/90 backdrop-blur-md fluent:bg-background/55">
      <div className="kq-page-width flex items-center gap-1 sm:gap-3 fluent:max-w-none fluent:lg:pl-3">
        <Button
          variant="ghost"
          size="icon"
          className={cn(domainMenu && !canGoBack && "hidden", listPage && "md:hidden")}
          data-testid="navigate-parent"
          aria-label={t("topbar.backToParent")}
          title={t("topbar.backToParent")}
          disabled={!canGoBack}
          onClick={onBack}
        >
          <ArrowLeft />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="fluent:-order-1 lg:hidden"
          id="workspace-navigation-toggle"
          aria-controls="workspace-navigation"
          data-testid="mobile-sidebar-open"
          aria-label={t("topbar.expandSidebar")}
          aria-expanded={sidebarExpanded}
          onClick={onOpenSidebar}
        >
          <Menu />
        </Button>

        {domainMenu ? (
          <div className="min-w-0 flex-1 @container">{domainMenu}</div>
        ) : (
          <span className="hidden truncate text-sm font-medium text-muted-foreground sm:block">
            {workspaceLabel}
          </span>
        )}
        <div className="ml-auto flex items-center gap-1 sm:gap-2">
          {localJobOnly && (
            <Button asChild size="sm" variant="outline">
              <Link to="/jobs/new">
                <Plus />
                {t("jobs.submitJobTitle")}
              </Link>
            </Button>
          )}
          {canCreateWorkflow ? <SubmitMenu /> : null}
          {showNotifications && <NotificationBell account={auth.email ?? ""} />}
          <ThemeMenu theme={theme} onThemeChange={onThemeChange} resolved={resolved} />
          <UserMenu auth={auth} onOpenPersonal={onOpenPersonal} onLogout={onLogout} />
        </div>
      </div>
    </header>
  );
}

function DomainMenu({
  identity,
  identities,
  onSelect,
}: {
  identity: WorkspaceIdentity;
  identities: WorkspaceIdentity[];
  onSelect: (domain: WorkspaceDomainId) => void;
}) {
  const { t } = useTranslation();
  const domains = WORKSPACE_DOMAINS.filter((domain) =>
    identities.some((item) => item.domain === domain.id),
  );
  const active = domains.find((domain) => domain.id === identity.domain);
  if (!active) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          className="min-w-0 max-w-full px-2 font-medium"
          title={t(active.labelKey)}
          aria-label={t(active.labelKey)}
          data-testid="workspace-switcher"
        >
          <active.icon className="@min-[10rem]:hidden @min-[13rem]:block" />
          <span className="hidden truncate @min-[10rem]:block">{t(active.labelKey)}</span>
          <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {domains.map((domain) => (
          <DropdownMenuItem
            key={domain.id}
            onSelect={() => onSelect(domain.id)}
            data-testid={`workspace-domain-${domain.id}`}
          >
            <domain.icon />
            {t(domain.labelKey)}
            {domain === active && <Check className="ml-auto text-brand" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SubmitMenu() {
  const { t } = useTranslation();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="sm"
          variant="outline"
          aria-label={t("topbar.submit")}
          data-testid="submit-menu"
          className="group px-3 sm:px-4"
        >
          <Plus />
          <span className="hidden sm:inline">{t("topbar.submit")}</span>
          <ChevronRight className="hidden h-3 w-3 rotate-90 opacity-70 motion-safe:transition-transform group-data-[state=open]:-rotate-90 sm:block" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>{t("topbar.new")}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link to="/jobs/new">
            <ListTodo />
            <span>{t("topbar.job")}</span>
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link to="/workflows/new">
            <GitBranch />
            <span>{t("topbar.workflow")}</span>
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface ThemeMenuProps {
  theme: "light" | "dark" | "system";
  onThemeChange: (next: "light" | "dark" | "system") => void;
  resolved: "light" | "dark";
}

function ThemeMenu({ theme, onThemeChange, resolved }: ThemeMenuProps) {
  const { t } = useTranslation();
  const { fluent, setFluent } = useTheme();
  const Icon = resolved === "dark" ? Moon : Sun;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" data-testid="theme-menu" aria-label={t("topbar.theme")}>
          <Icon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>{t("topbar.theme")}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <ThemeItem current={theme} value="light" onSelect={onThemeChange}>
          <Sun /> <span>{t("topbar.themeLight")}</span>
        </ThemeItem>
        <ThemeItem current={theme} value="dark" onSelect={onThemeChange}>
          <Moon /> <span>{t("topbar.themeDark")}</span>
        </ThemeItem>
        <ThemeItem current={theme} value="system" onSelect={onThemeChange}>
          <Monitor /> <span>{t("topbar.themeSystem")}</span>
        </ThemeItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>{t("topbar.appearance")}</DropdownMenuLabel>
        <DropdownMenuItem aria-current={fluent} onSelect={() => setFluent(true)}>
          <Check className={fluent ? undefined : "invisible"} />
          Fluent 2
        </DropdownMenuItem>
        <DropdownMenuItem aria-current={!fluent} onSelect={() => setFluent(false)}>
          <Check className={fluent ? "invisible" : undefined} />
          {t("topbar.classic")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ThemeItem({
  current,
  value,
  onSelect,
  children,
}: {
  current: string;
  value: "light" | "dark" | "system";
  onSelect: (next: "light" | "dark" | "system") => void;
  children: ReactNode;
}) {
  return (
    <DropdownMenuItem
      data-testid={`theme-${value}`}
      onSelect={() => onSelect(value)}
      className={current === value ? "bg-muted/60" : undefined}
    >
      {children}
    </DropdownMenuItem>
  );
}

interface UserMenuProps {
  auth: ReturnType<typeof getAuthState>;
  onOpenPersonal: () => void;
  onLogout: () => void;
}

function UserMenu({ auth, onOpenPersonal, onLogout }: UserMenuProps) {
  const { t } = useTranslation();
  if (!auth.isAuthenticated) {
    return (
      <Button asChild variant="outline" size="sm" data-testid="login-link">
        <Link to="/login">
          <LogIn />
          {t("common.login")}
        </Link>
      </Button>
    );
  }
  const username = auth.email?.split("@", 1)[0]?.trim() || "User";
  const initials = username.slice(0, 2).toUpperCase();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          data-testid="user-menu"
          aria-label={t("topbar.accountMenu", { username })}
          className="gap-2"
        >
          <Avatar size={28} color="brand" name={username} initials={initials} aria-hidden />
          <span className="hidden max-w-40 truncate text-xs lg:block">{username}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        collisionPadding={8}
        className="max-w-[min(24rem,calc(100vw-1rem))]"
      >
        <DropdownMenuLabel className="flex items-start gap-2">
          <User className="h-3.5 w-3.5 shrink-0" />
          <span className="grid min-w-0 gap-0.5 [overflow-wrap:anywhere]">
            <span>{username}</span>
            <span className="font-normal text-xs text-muted-foreground">{auth.email}</span>
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onOpenPersonal} data-testid="user-settings">
          <SettingsIcon /> <span>{t("workspace.domain.personal")}</span>
        </DropdownMenuItem>
        {isLocalMode() ? (
          <DropdownMenuLabel className="max-w-64 text-xs font-normal text-muted-foreground">
            {t("common.localSession")}
          </DropdownMenuLabel>
        ) : (
          <DropdownMenuItem onSelect={onLogout} data-testid="logout">
            <LogOut /> <span>{t("common.signOut")}</span>
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
