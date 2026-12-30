import {
  EMPTY_PLATFORM_BRANDING,
  PLATFORM_BRANDING_ASSET_PATHS,
  type PlatformBranding,
  type PlatformCapability,
} from "@kuintessence/shared/browser";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Link } from "@tanstack/react-router";
import {
  ChevronDown,
  CircleHelp,
  ExternalLink,
  Headphones,
  PanelLeftClose,
  PanelLeftOpen,
} from "lucide-react";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import type { LocalCapabilities } from "../lib/local-mode";
import { resolveBrandingForLanguage, resolveImageSource } from "../lib/platform-branding";
import { useMediaQuery } from "../lib/use-media-query";
import { cn } from "../lib/utils";
import { ProviderOrganizationSelector } from "./cp/ProviderOrganizationSelector";
import {
  canAccessOperationsLink,
  OPERATIONS_AREAS,
  OPERATIONS_LINKS,
  operationsHrefForRole,
} from "./settings/operations-capabilities";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "./ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import {
  canUseWorkspaceNavItem,
  WORKSPACE_DOMAINS,
  type WorkspaceDomainId,
  type WorkspaceIdentity,
  type WorkspaceNavItem,
} from "./workspace-navigation";

const DEFAULT_DOCS_URL = "https://kuintessence.github.io/kuintessence/";

export function resolveDocsUrl(configuredUrl: string | undefined): string {
  return configuredUrl?.trim() || DEFAULT_DOCS_URL;
}

interface WorkspaceSidebarProps {
  fluent?: boolean;
  expanded: boolean;
  identity: WorkspaceIdentity;
  branding?: PlatformBranding;
  identities: ReadonlyArray<WorkspaceIdentity>;
  role: string | null;
  local: boolean;
  capabilities: LocalCapabilities | null;
  serverCapabilities?: ReadonlySet<PlatformCapability>;
  collapseOnNavigate: boolean;
  isNavItemActive: (item: WorkspaceNavItem) => boolean;
  onNavigate: () => void;
  onSelectDomain: (domain: WorkspaceDomainId) => void;
  onToggle: () => void;
}

export function WorkspaceSidebar({
  fluent = false,
  expanded,
  identity,
  branding = EMPTY_PLATFORM_BRANDING,
  identities,
  role,
  local,
  capabilities,
  serverCapabilities,
  collapseOnNavigate,
  isNavItemActive,
  onNavigate,
  onSelectDomain,
  onToggle,
}: WorkspaceSidebarProps) {
  const { i18n, t } = useTranslation();
  const revealActiveLink = useCallback((link: HTMLAnchorElement | null) => {
    const navigation = link?.closest("nav");
    if (!link || !navigation || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const item = link.getBoundingClientRect();
      const viewport = navigation.getBoundingClientRect();
      if (item.top < viewport.top || item.bottom > viewport.bottom) {
        navigation.scrollTop += item.top - viewport.top - (viewport.height - item.height) / 2;
      }
    });
    observer.observe(navigation);
    return () => observer.disconnect();
  }, []);
  const brandingLanguage = i18n?.resolvedLanguage ?? i18n?.language ?? "zh";
  const localizedBranding = resolveBrandingForLanguage(branding, brandingLanguage);
  const customLogo = resolveImageSource(localizedBranding.logoUrl, "");
  const availableDomains = WORKSPACE_DOMAINS.filter((domain) =>
    identities.some((item) => item.domain === domain.id),
  );
  const activeDomain = availableDomains.find((domain) => domain.id === identity.domain);
  const contextSections = identities
    .filter((item) => item.domain === identity.domain)
    .flatMap((item) => item.sections.map((section) => ({ identityId: item.id, section })));

  const footer = (
    <div
      className={cn(
        "flex w-full flex-col items-center gap-1 border-t border-sidebar-border py-2",
        expanded && !fluent && "xl:flex-row xl:flex-wrap xl:justify-center",
        fluent && expanded && "flex-row justify-between border-0 px-3 pb-4",
        fluent &&
          expanded &&
          localizedBranding.support &&
          "grid grid-cols-[minmax(0,1fr)_auto] justify-items-start",
      )}
    >
      <Button
        asChild
        variant="ghost"
        size={fluent && expanded ? "default" : "icon"}
        className="fluent:px-2"
      >
        <a
          href={resolveDocsUrl(
            brandingLanguage.startsWith("en") && import.meta.env.VITE_DOCS_URL_EN
              ? import.meta.env.VITE_DOCS_URL_EN
              : import.meta.env.VITE_DOCS_URL,
          )}
          target="_blank"
          rel="noreferrer"
          aria-label={t("workspace.help")}
          title={t("workspace.help")}
          data-testid="workspace-help-link"
        >
          <CircleHelp />
          {fluent && expanded && (
            <>
              {t("workspace.helpShort")}
              <ExternalLink aria-hidden className="size-3.5" />
            </>
          )}
        </a>
      </Button>
      {localizedBranding.support && (
        <Dialog>
          <DialogTrigger asChild>
            <Button
              variant="ghost"
              size={expanded ? "default" : "icon"}
              className={cn(
                expanded && fluent && "col-start-1 px-2",
                expanded &&
                  !fluent &&
                  "h-auto w-full flex-col gap-1 whitespace-normal px-1 text-[11px] [overflow-wrap:anywhere]",
              )}
              aria-label={t("workspace.support")}
              title={t("workspace.support")}
            >
              <Headphones />
              {expanded && t("workspace.support")}
            </Button>
          </DialogTrigger>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>{t("workspace.support")}</DialogTitle>
              <DialogDescription className="select-text [overflow-wrap:anywhere]">
                {localizedBranding.support}
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              <p className="text-sm text-muted-foreground">{t("workspace.supportHint")}</p>
            </DialogBody>
          </DialogContent>
        </Dialog>
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={expanded ? t("topbar.collapseSidebar") : t("topbar.expandSidebar")}
        title={expanded ? t("topbar.collapseSidebar") : t("topbar.expandSidebar")}
        data-testid="sidebar-toggle"
        onClick={onToggle}
      >
        {expanded ? <PanelLeftClose /> : <PanelLeftOpen />}
      </Button>
    </div>
  );
  const sidebar = (
    <aside
      id="workspace-navigation"
      data-testid="sidebar"
      data-expanded={expanded}
      className={cn(
        "fixed inset-y-0 left-0 fluent:lg:bg-transparent fluent:lg:border-r-0 z-40 flex flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground motion-safe:transition-[width,transform] duration-200",
        expanded
          ? "w-64 translate-x-0 xl:w-72 fluent:lg:w-52"
          : "invisible -translate-x-full lg:visible lg:w-16 lg:translate-x-0",
      )}
      aria-label={t("workspace.navigation")}
    >
      {collapseOnNavigate ? (
        <DialogPrimitive.Title className="sr-only">
          {t("workspace.navigation")}
        </DialogPrimitive.Title>
      ) : null}
      <div className="flex h-14 w-full shrink-0 border-b border-sidebar-border fluent:border-transparent fluent:bg-background/55">
        <div
          className={cn(
            "flex w-16 shrink-0 items-center justify-center border-r border-sidebar-border bg-sidebar/95 motion-safe:transition-[width] duration-200",
            expanded && "xl:w-24 fluent:w-14",
            "fluent:border-0 fluent:bg-transparent",
          )}
        >
          <img
            src={customLogo || PLATFORM_BRANDING_ASSET_PATHS.logo}
            alt={localizedBranding.name}
            className={cn("h-7 w-7", !customLogo && "dark:invert kq-brand-symbol")}
          />
        </div>
        {expanded ? (
          <div
            data-display-text
            className="kq-wordmark flex min-w-0 flex-1 items-center px-4 text-base font-semibold tracking-tight fluent:pl-0"
            title={localizedBranding.name}
          >
            <span className="truncate">{localizedBranding.name}</span>
          </div>
        ) : null}
      </div>

      <div className="flex min-h-0 flex-1">
        {!fluent ? (
          <div
            className={cn(
              "flex w-16 shrink-0 flex-col items-center overflow-y-auto border-r border-sidebar-border bg-sidebar/95 motion-safe:transition-[width] duration-200",
              expanded && "xl:w-24",
            )}
          >
            <nav className="flex w-full flex-1 flex-col items-center gap-1.5 px-2 py-3">
              {availableDomains.map((domain) => {
                const Icon = domain.icon;
                const active = identity.domain === domain.id;
                const label = t(domain.labelKey);
                return (
                  <button
                    key={domain.id}
                    type="button"
                    data-testid={`workspace-domain-${domain.id}`}
                    aria-label={label}
                    aria-current={active ? "page" : undefined}
                    title={label}
                    className={cn(
                      "relative flex h-10 w-10 items-center justify-center rounded-lg text-muted-foreground motion-safe:transition-colors hover:bg-muted hover:text-foreground",
                      expanded && "xl:h-auto xl:min-h-16 xl:w-full xl:flex-col xl:gap-1 xl:py-2",
                      active && "bg-sidebar-active text-brand",
                    )}
                    onClick={() => onSelectDomain(domain.id)}
                  >
                    <Icon className={cn("h-5 w-5 shrink-0", expanded && "xl:h-6 xl:w-6")} />
                    {expanded ? (
                      <span className="hidden w-full min-w-0 break-words text-center text-[11px] font-medium leading-tight xl:block">
                        {label}
                      </span>
                    ) : null}
                    {active ? (
                      <span
                        className="absolute left-0 h-5 w-[3px] rounded-full bg-brand"
                        aria-hidden
                      />
                    ) : null}
                  </button>
                );
              })}
            </nav>
            {footer}
          </div>
        ) : null}

        {expanded || fluent ? (
          <div className="flex min-w-0 flex-1 flex-col">
            {expanded && (
              <div className="@container space-y-3 border-b border-sidebar-border p-3 empty:hidden">
                {activeDomain && (!fluent || activeDomain.id === "platform") ? (
                  <WorkspaceContextHeader
                    domain={activeDomain}
                    role={role}
                    serverCapabilities={serverCapabilities}
                  />
                ) : null}
                {!local &&
                (identity.domain === "provider" ||
                  (identity.domain === "platform" &&
                    serverCapabilities?.has("workspace.platform.operate"))) ? (
                  <ProviderOrganizationSelector />
                ) : null}
              </div>
            )}

            <nav
              className="min-h-0 flex-1 overflow-y-auto px-3 py-4 fluent:pt-6"
              data-testid="context-navigation"
            >
              {contextSections.map(({ identityId, section }) => {
                const items = section.items.filter((item) =>
                  canUseWorkspaceNavItem(item, role, local, capabilities, serverCapabilities),
                );
                if (items.length === 0) return null;
                return (
                  <section key={`${identityId}:${section.labelKey}`} className="mb-5 last:mb-0">
                    <h2
                      className={
                        expanded
                          ? "mb-1.5 px-2 fluent:px-3 text-xs font-medium text-muted-foreground"
                          : "sr-only"
                      }
                    >
                      {t(section.labelKey)}
                    </h2>
                    <div className="space-y-1">
                      {items.map((item) => {
                        const Icon = item.icon;
                        const active = isNavItemActive(item);
                        return (
                          <Link
                            key={`${item.to}:${item.hash ?? ""}`}
                            to={item.to}
                            hash={item.hash}
                            title={expanded ? undefined : t(item.labelKey)}
                            activeOptions={{ exact: true, includeHash: !!item.hash }}
                            ref={active ? revealActiveLink : undefined}
                            aria-current={active ? "page" : undefined}
                            data-testid={`workspace-nav-${item.labelKey.replace(/\./g, "-")}`}
                            onClick={() => {
                              if (collapseOnNavigate) onNavigate();
                            }}
                            className={cn(
                              "relative flex min-h-9 fluent:min-h-10 fluent:text-base items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors",
                              !expanded && "justify-center px-0",
                              active
                                ? "kq-nav-active bg-sidebar-active font-semibold text-sidebar-active-foreground"
                                : "text-sidebar-foreground hover:bg-muted/65",
                            )}
                          >
                            <Icon className="h-4 w-4 shrink-0 fluent:size-[18px]" />
                            <span
                              className={
                                expanded ? "min-w-0 flex-1 break-words leading-snug" : "sr-only"
                              }
                            >
                              {t(item.labelKey)}
                            </span>
                          </Link>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </nav>
            {fluent && footer}
          </div>
        ) : null}
      </div>
    </aside>
  );
  if (!collapseOnNavigate) return sidebar;
  return (
    <DialogPrimitive.Root
      open={expanded}
      onOpenChange={(open) => {
        if (!open) onNavigate();
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          className="fixed inset-0 z-30 bg-black/40"
          data-testid="sidebar-backdrop"
        />
        <DialogPrimitive.Content
          asChild
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            if (!fluent || !(event.target instanceof HTMLElement)) return;
            const navigation = event.target.querySelector("nav");
            const current =
              navigation?.querySelector<HTMLAnchorElement>('a[aria-current="page"]') ??
              navigation?.querySelector("a");
            if (current) {
              event.preventDefault();
              current.focus();
            }
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            document.getElementById("workspace-navigation-toggle")?.focus({ preventScroll: true });
          }}
        >
          {sidebar}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function WorkspaceContextHeader({
  domain,
  role,
  serverCapabilities,
}: {
  domain: (typeof WORKSPACE_DOMAINS)[number];
  role: string | null;
  serverCapabilities?: ReadonlySet<PlatformCapability>;
}) {
  const { t } = useTranslation();
  const roomBesideSidebar = useMediaQuery("(min-width: 1024px)");
  const Icon = domain.icon;
  const content = (
    <>
      <span className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-md bg-brand-soft text-brand @min-[11rem]:flex">
        <Icon className="h-5 w-5" />
      </span>
      <span className="min-w-0 flex-1 text-left">
        <span className="block break-words text-sm font-semibold leading-snug">
          {t(domain.labelKey)}
        </span>
      </span>
    </>
  );

  if (domain.id === "platform") {
    return (
      <div className="flex w-full items-center gap-2.5 px-2 py-1 fluent:gap-1.5 fluent:px-0">
        {content}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-testid="workspace-platform-capabilities-trigger"
              aria-label={t("settings.operations.title")}
              className="group flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
            >
              <ChevronDown
                className="size-4 transition-transform group-data-[state=open]:rotate-180"
                aria-hidden="true"
              />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            side={roomBesideSidebar ? "right" : "bottom"}
            align="start"
            sticky="always"
            className="max-h-[min(38rem,var(--radix-dropdown-menu-content-available-height))] w-[min(44rem,calc(100vw-2rem))] overflow-y-auto p-3"
            data-testid="workspace-platform-capabilities-menu"
          >
            <div className="mb-2 px-1">
              <div className="text-sm font-semibold">{t("settings.operations.title")}</div>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">
                {t("settings.operations.popupSubtitle")}
              </p>
            </div>
            <DropdownMenuSeparator />
            <div className="grid gap-3 md:grid-cols-2">
              {OPERATIONS_AREAS.map((area) => (
                <div key={area}>
                  <DropdownMenuLabel>{t(`settings.operations.area.${area}`)}</DropdownMenuLabel>
                  <div className="space-y-1">
                    {OPERATIONS_LINKS.filter((item) => item.area === area).map((item) => {
                      const ItemIcon = item.icon;
                      const allowed = canAccessOperationsLink(role, item, serverCapabilities);
                      const itemContent = (
                        <>
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border bg-background">
                            <ItemIcon className="h-4 w-4" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block whitespace-normal break-words font-medium">
                              {t(`settings.operations.link.${item.key}.title`)}
                            </span>
                            <span className="block whitespace-normal break-words text-[11px] text-muted-foreground">
                              {allowed
                                ? t(`settings.operations.link.${item.key}.description`)
                                : t("settings.operations.requiresRole", {
                                    role: item.requiredRole,
                                  })}
                            </span>
                          </span>
                          {allowed ? (
                            <ExternalLink className="h-3.5 w-3.5 text-muted-foreground" />
                          ) : null}
                        </>
                      );
                      return allowed ? (
                        <DropdownMenuItem key={item.key} asChild>
                          <a
                            href={operationsHrefForRole(role, item, serverCapabilities)}
                            target="_blank"
                            rel="noreferrer"
                            data-testid={`platform-capability-${item.key}`}
                            className="min-h-12"
                          >
                            {itemContent}
                          </a>
                        </DropdownMenuItem>
                      ) : (
                        <DropdownMenuItem key={item.key} disabled className="min-h-12">
                          {itemContent}
                        </DropdownMenuItem>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    );
  }

  return (
    <div
      data-testid="workspace-context-header"
      className="flex w-full items-center gap-2.5 px-2 py-1"
    >
      {content}
    </div>
  );
}
