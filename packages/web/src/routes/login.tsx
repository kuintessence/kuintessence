import { Button } from "@fluentui/react-components";
import type { PlatformBranding } from "@kuintessence/shared/browser";
import { PLATFORM_BRANDING_ASSET_PATHS } from "@kuintessence/shared/browser";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { AlertCircle, ChevronDown, Loader2, LogIn, ShieldCheck } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { LanguageSelect } from "../components/LanguageSelect";
import { Card, CardContent } from "../components/ui/card";
import { Input } from "../components/ui/input";
import { NativeSelect } from "../components/ui/native-select";
import { api } from "../lib/api-client";
import {
  getAuthState,
  logoutPending,
  retryPendingLogout,
  sessionExpired,
  setAuth,
  subscribeAuthState,
} from "../lib/auth";
import { readLoginRedirect, savePostLoginRedirect } from "../lib/auth-redirect";
import {
  applyPlatformBrandingDocument,
  normalizePlatformBranding,
  resolveBrandingForLanguage,
  resolveImageSource,
} from "../lib/platform-branding";
import { platformApiUrl } from "../lib/platform-paths";
import { useOnlineStatus } from "../lib/use-online-status";
import { toUserFacingError } from "../lib/user-facing-error";

interface SsoPublicConfig {
  enabled: boolean;
  providerName: string;
  welcomeMessage?: {
    zh: string;
    en: string;
  };
  branding?: PlatformBranding;
}

type SsoState =
  | { status: "loading" }
  | { status: "enabled"; config: SsoPublicConfig }
  | { status: "disabled"; config: SsoPublicConfig }
  | { status: "error" };

interface LoginProps {
  devLoginAvailable?: boolean;
}

const DEV_LOGIN_ROLES = ["user", "org_admin", "operator", "platform_admin", "super_admin"] as const;
type DevLoginRole = (typeof DEV_LOGIN_ROLES)[number];

export function shouldExposeDevLogin(devMode: boolean, previewMode = false): boolean {
  return devMode || previewMode;
}

export function Login({
  devLoginAvailable = shouldExposeDevLogin(
    import.meta.env.DEV,
    import.meta.env.VITE_PREVIEW_LOGIN === "true",
  ),
}: LoginProps = {}) {
  const { i18n, t } = useTranslation();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<DevLoginRole | "">("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [ssoState, setSsoState] = useState<SsoState>({ status: "loading" });
  const [devLoginExpanded, setDevLoginExpanded] = useState(false);
  const online = useOnlineStatus();
  const pendingLogout = useSyncExternalStore(subscribeAuthState, logoutPending, () => false);
  const showDevLogin =
    !pendingLogout && devLoginAvailable && (ssoState.status === "disabled" || devLoginExpanded);
  const expired =
    useSyncExternalStore(subscribeAuthState, sessionExpired, () => false) ||
    new URLSearchParams(window.location.search).get("expired") === "1";
  const redirect = readLoginRedirect();
  const ssoError = new URLSearchParams(window.location.search).get("ssoError");

  const loadSsoConfig = useCallback(async () => {
    setDevLoginExpanded(false);
    setSsoState({ status: "loading" });
    try {
      const config = await api.get<SsoPublicConfig>("/auth/oidc/config-public");
      setSsoState({ status: config.enabled ? "enabled" : "disabled", config });
    } catch {
      setSsoState({ status: "error" });
    }
  }, []);

  useEffect(() => {
    if (getAuthState().isAuthenticated) {
      window.location.replace(redirect);
    }
  }, [redirect]);

  useEffect(() => {
    if (!pendingLogout) {
      void loadSsoConfig();
      return;
    }
    const retry = () => void retryPendingLogout();
    if (navigator.onLine) retry();
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [loadSsoConfig, pendingLogout]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!showDevLogin || !role || !email.trim() || loading) return;
    setError(null);
    setLoading(true);
    try {
      const res = await api.post<{ token: string; expiresIn: number }>("/auth/login", {
        email,
        role,
      });
      setAuth({ token: res.token, email, expiresIn: res.expiresIn, role });
      if (redirect === "/") {
        navigate({ to: "/" });
      } else {
        window.location.assign(redirect);
      }
    } catch (err) {
      setError(toUserFacingError(err, t("login.failed")));
    } finally {
      setLoading(false);
    }
  }

  function onSsoClick() {
    // Full-page navigation keeps login and callback cookies in one browser context.
    savePostLoginRedirect(redirect);
    window.location.assign(platformApiUrl("/auth/oidc/login"));
  }

  const language = i18n.resolvedLanguage?.startsWith("zh") ? "zh" : "en";
  const sso =
    ssoState.status === "enabled" || ssoState.status === "disabled" ? ssoState.config : null;
  const branding = normalizePlatformBranding(sso?.branding);
  const localizedBranding = resolveBrandingForLanguage(branding, language);
  const providerName = sso?.providerName.trim() || t("login.ssoProvider");
  const configuredWelcome = branding.locales[language].welcome.trim();
  const platformMessage =
    configuredWelcome || sso?.welcomeMessage?.[language].trim() || localizedBranding.welcome;
  const customLogo = resolveImageSource(localizedBranding.logoUrl, "");

  useEffect(() => {
    applyPlatformBrandingDocument(branding, language, PLATFORM_BRANDING_ASSET_PATHS.logo);
  }, [branding, language]);

  return (
    <main
      className="kq-workspace flex min-h-screen items-center justify-center px-4 py-8"
      data-testid="login-page"
    >
      <div className="kq-login w-full max-w-md space-y-5 rounded-xl bg-card p-5 sm:p-9">
        <div className="flex flex-col items-center gap-3">
          <img
            src={customLogo || PLATFORM_BRANDING_ASSET_PATHS.logo}
            alt={localizedBranding.name}
            className={`h-9 w-9 ${!customLogo ? "dark:invert kq-brand-symbol" : ""}`}
          />
          <div className="text-center">
            <h1 className="text-xl font-semibold tracking-tight text-foreground">
              {localizedBranding.title}
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">{localizedBranding.subtitle}</p>
          </div>
        </div>

        <div className="flex justify-center">
          <LanguageSelect />
        </div>
        {pendingLogout ? (
          <div role="alert" className="space-y-3 text-sm">
            <p>{t("login.pendingLogout")}</p>
            <Button onClick={() => void retryPendingLogout()}>{t("common.retry")}</Button>
          </div>
        ) : expired ? (
          <p role="status" className="text-sm">
            {t("login.expired")}
          </p>
        ) : null}
        {!online && <p role="status">{t("common.offlineNotice")}</p>}
        {ssoError && (
          <p role="alert" className="text-sm text-status-failed">
            {t(ssoError === "denied" ? "login.ssoDenied" : "login.ssoFailed")}
          </p>
        )}

        {!pendingLogout && ssoState.status === "enabled" ? (
          <Card data-testid="sso-card">
            <CardContent className="p-0 space-y-3">
              <Button
                type="button"
                appearance="primary"
                icon={<ShieldCheck size={18} />}
                disabled={!online}
                onClick={onSsoClick}
                className="w-full"
                data-testid="sso-login-button"
              >
                {t("login.signInWithSso", { provider: providerName })}
              </Button>
            </CardContent>
          </Card>
        ) : null}

        {!pendingLogout && ssoState.status === "loading" ? (
          <div
            role="status"
            className="flex items-center justify-center gap-2 text-sm text-muted-foreground"
          >
            <Loader2 className="h-4 w-4 animate-spin" />
            {t("login.ssoLoading")}
          </div>
        ) : null}

        {!devLoginAvailable && ssoState.status === "disabled" ? (
          <div
            role="alert"
            data-testid="sso-unavailable"
            className="flex items-start gap-2 px-3 py-2 text-sm text-foreground"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-status-warning" />
            <span>{t("login.ssoUnavailable")}</span>
          </div>
        ) : null}

        {ssoState.status === "error" ? (
          <div
            role="alert"
            data-testid="sso-config-error"
            className="space-y-3 px-3 py-3 text-sm text-foreground"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-status-failed" />
              <span>{t("login.ssoConfigFailed")}</span>
            </div>
            <Button
              type="button"
              appearance="secondary"
              size="small"
              onClick={() => void loadSsoConfig()}
            >
              {t("login.retry")}
            </Button>
          </div>
        ) : null}

        {!pendingLogout && devLoginAvailable && ssoState.status !== "loading" && !showDevLogin ? (
          <button
            type="button"
            data-testid="dev-login-toggle"
            onClick={() => setDevLoginExpanded(true)}
            className="flex w-full items-center justify-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
          >
            <ChevronDown className="h-3 w-3" />
            {t("login.showDevLogin")}
          </button>
        ) : null}

        {showDevLogin ? (
          <Card>
            <CardContent className="p-0">
              <form onSubmit={onSubmit} className="space-y-4" data-testid="login-form">
                <div className="kq-form-field">
                  <label
                    htmlFor="login-email"
                    className="block text-xs font-medium uppercase tracking-wide text-muted-foreground"
                  >
                    {t("login.emailLabel")}
                  </label>
                  <Input
                    id="login-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder={t("login.emailPlaceholder")}
                    autoComplete="email"
                    autoFocus
                    data-testid="login-email"
                    disabled={loading}
                  />
                </div>

                <div className="kq-form-field">
                  <label
                    htmlFor="login-role"
                    className="block text-xs font-medium uppercase tracking-wide text-muted-foreground"
                  >
                    {t("login.roleLabel", { defaultValue: "Role" })}
                  </label>
                  <NativeSelect
                    id="login-role"
                    required
                    aria-describedby="login-role-note"
                    value={role}
                    onChange={(event) => setRole(event.target.value as DevLoginRole | "")}
                    disabled={loading}
                    data-testid="login-role"
                    className="flex w-full"
                  >
                    <option value="" disabled>
                      {t("login.chooseRole")}
                    </option>
                    {DEV_LOGIN_ROLES.map((roleName) => (
                      <option key={roleName} value={roleName}>
                        {t(`cp.users.roles.${roleName}`)}
                      </option>
                    ))}
                  </NativeSelect>
                  <p id="login-role-note" className="text-sm text-muted-foreground">
                    {t("login.devModeNote")}
                  </p>
                </div>

                {error ? (
                  <div
                    role="alert"
                    data-testid="login-error"
                    className="flex items-start gap-2 px-3 py-2 text-sm text-status-failed"
                  >
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{error}</span>
                  </div>
                ) : null}

                <Button
                  type="submit"
                  appearance="primary"
                  icon={
                    loading ? (
                      <Loader2 size={18} className="motion-safe:animate-spin" />
                    ) : (
                      <LogIn size={18} />
                    )
                  }
                  disabled={loading || !email.trim() || !role}
                  className="w-full"
                  data-testid="login-submit"
                >
                  {loading ? t("login.signingIn") : t("login.signIn")}
                </Button>
              </form>
            </CardContent>
          </Card>
        ) : null}

        <p
          className="text-center text-xs leading-5 text-muted-foreground"
          data-testid="login-platform-message"
        >
          {platformMessage}
        </p>
      </div>
    </main>
  );
}

export const Route = createFileRoute("/login")({ component: Login });
