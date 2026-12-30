import {
  type BrandingLang,
  EMPTY_PLATFORM_BRANDING,
  isSafeImageSource,
  PLATFORM_BRANDING_ASSET_PATHS,
  type PlatformBranding,
  type PlatformBrandingLocale,
  PlatformBrandingSchema,
  type PlatformBrandingView,
} from "@kuintessence/shared/browser";
import { Image, Loader2, Palette, Save } from "lucide-react";
import { type FormEvent, useContext, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { api } from "../../lib/api-client";
import { PlatformBrandingContext, resolveImageSource } from "../../lib/platform-branding";
import { useMobileMutationBlocked } from "../../lib/use-mobile-mutation-blocked";
import { toUserFacingError } from "../../lib/user-facing-error";
import { Button } from "../ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { Input } from "../ui/input";
import { UnsavedChangesDialog } from "../ui/unsaved-changes-dialog";

const LANGUAGE_ROWS: ReadonlyArray<{ code: BrandingLang; labelKey: string }> = [
  { code: "zh", labelKey: "settings.branding.languages.zh" },
  { code: "en", labelKey: "settings.branding.languages.en" },
];

type LocaleField = keyof PlatformBrandingLocale;

const LOCALE_FIELDS: ReadonlyArray<{ key: LocaleField; labelKey: string; placeholderKey: string }> =
  [
    {
      key: "name",
      labelKey: "settings.branding.name",
      placeholderKey: "settings.branding.namePlaceholder",
    },
    {
      key: "title",
      labelKey: "settings.branding.title",
      placeholderKey: "settings.branding.titlePlaceholder",
    },
    {
      key: "subtitle",
      labelKey: "settings.branding.subtitle",
      placeholderKey: "settings.branding.subtitlePlaceholder",
    },
    {
      key: "welcome",
      labelKey: "settings.branding.welcome",
      placeholderKey: "settings.branding.welcomePlaceholder",
    },
    {
      key: "support",
      labelKey: "settings.branding.support",
      placeholderKey: "settings.branding.supportPlaceholder",
    },
  ];

function toForm(value: unknown): PlatformBranding {
  const parsed = PlatformBrandingSchema.safeParse(value);
  return parsed.success ? parsed.data : structuredClone(EMPTY_PLATFORM_BRANDING);
}

export function PlatformBrandingForm({ standalone = false }: { standalone?: boolean } = {}) {
  const { updateBranding } = useContext(PlatformBrandingContext);
  const { t } = useTranslation();
  const mobileReadOnly = useMobileMutationBlocked("/admin/branding");
  const [state, setState] = useState<PlatformBranding | null>(null);
  const [baseline, setBaseline] = useState<PlatformBranding | null>(null);
  const dirty = state !== null && JSON.stringify(state) !== JSON.stringify(baseline);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadFailedLabel = t("settings.branding.loadFailed", {
    defaultValue: "暂时无法加载平台品牌与支持设置，请稍后重试。",
  });
  useEffect(() => {
    if (loadError) return;
    let cancelled = false;
    setState(null);
    api
      .get<PlatformBrandingView>("/admin/branding")
      .then((view) => {
        if (!cancelled) {
          const saved = toForm(view);
          setState(saved);
          setBaseline(saved);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setLoadError(toUserFacingError(error, loadFailedLabel));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [loadFailedLabel, loadError]);

  if (loadError) {
    return (
      <Card data-testid="platform-branding-form">
        <CardHeader>
          <CardTitle>
            {t("settings.branding.titleCard", { defaultValue: "平台品牌与支持" })}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="text-sm text-status-failed" data-testid="platform-branding-load-error">
            {loadError}
          </div>
          <Button className="mt-3" variant="outline" onClick={() => setLoadError(null)}>
            {t("common.retry")}
          </Button>
        </CardContent>
      </Card>
    );
  }

  if (!state) {
    return (
      <Card data-testid="platform-branding-form">
        <CardHeader>
          <CardTitle>
            {t("settings.branding.titleCard", { defaultValue: "Branding and support" })}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            {t("common.loading", { defaultValue: "Loading…" })}
          </div>
        </CardContent>
      </Card>
    );
  }

  function updateLocale(language: BrandingLang, field: LocaleField, value: string) {
    setState((previous) =>
      previous
        ? {
            ...previous,
            locales: {
              ...previous.locales,
              [language]: { ...previous.locales[language], [field]: value },
            },
          }
        : previous,
    );
  }

  async function onSave(event: FormEvent) {
    event.preventDefault();
    if (!state) return;
    const parsed = PlatformBrandingSchema.safeParse(state);
    if (!parsed.success) {
      const invalid = !isSafeImageSource(state.logoUrl)
        ? "logo"
        : !isSafeImageSource(state.faviconUrl)
          ? "favicon"
          : null;
      if (invalid) {
        document.getElementById(`platform-branding-${invalid}-url`)?.focus();
        return;
      }
      toast.error(
        t("settings.branding.invalid", {
          defaultValue: "请检查品牌与支持文案和图片地址。",
        }),
      );
      return;
    }
    setSaving(true);
    try {
      const saved = await api.put<PlatformBrandingView>("/admin/branding", parsed.data);
      const next = toForm(saved);
      updateBranding?.(next);
      setState(next);
      setBaseline(next);
      toast.success(t("settings.branding.saved", { defaultValue: "平台品牌与支持已保存" }));
    } catch (error) {
      toast.error(
        toUserFacingError(
          error,
          t("settings.branding.saveFailed", {
            defaultValue: "平台品牌与支持未保存，请稍后重试。",
          }),
        ),
      );
    } finally {
      setSaving(false);
    }
  }

  const customLogo = resolveImageSource(state.logoUrl, "");
  const previewFavicon = resolveImageSource(
    state.faviconUrl || state.logoUrl,
    PLATFORM_BRANDING_ASSET_PATHS.logo,
  );

  return (
    <Card data-testid="platform-branding-form">
      <CardHeader>
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center ">
            <Palette className="h-4 w-4 text-muted-foreground" />
          </div>
          <div>
            <CardTitle>
              {t(standalone ? "settings.branding.contentTitle" : "settings.branding.titleCard")}
            </CardTitle>
            <p className="mt-1 text-sm text-muted-foreground">
              {t("settings.branding.description", {
                defaultValue: "按语言设置平台名称、登录页文案和公开支持渠道。图片由所有语言共用。",
              })}
            </p>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <UnsavedChangesDialog
          title={t("settings.branding.unsaved")}
          changed={() => dirty || saving}
          saving={saving}
        />
        <form className="space-y-6" onSubmit={onSave}>
          {mobileReadOnly && (
            <p className="text-sm text-muted-foreground">{t("settings.desktopManage")}</p>
          )}
          <fieldset disabled={mobileReadOnly || saving} className="space-y-6">
            <div className="grid gap-5 lg:grid-cols-2">
              {LANGUAGE_ROWS.map(({ code, labelKey }) => (
                <section key={code} className="space-y-3 py-4">
                  <h3 className="text-sm font-semibold">{t(labelKey)}</h3>
                  {LOCALE_FIELDS.map(({ key, labelKey: fieldLabelKey, placeholderKey }) => (
                    <div key={key} className="space-y-1.5">
                      <label
                        htmlFor={`platform-branding-${code}-${key}`}
                        className="block text-xs font-medium uppercase tracking-wide text-muted-foreground"
                      >
                        {t(fieldLabelKey)}
                      </label>
                      <Input
                        id={`platform-branding-${code}-${key}`}
                        value={state.locales[code][key] ?? ""}
                        aria-describedby={
                          key === "support" ? `platform-branding-${code}-public` : undefined
                        }
                        onChange={(event) => updateLocale(code, key, event.target.value)}
                        placeholder={t(placeholderKey, { lng: code })}
                        maxLength={key === "name" ? 80 : key === "title" ? 120 : 240}
                        data-testid={`platform-branding-${code}-${key}`}
                      />
                      {key === "support" && (
                        <p
                          id={`platform-branding-${code}-public`}
                          className="text-xs text-muted-foreground"
                        >
                          {t("settings.branding.supportHint")}
                        </p>
                      )}
                    </div>
                  ))}
                </section>
              ))}
            </div>

            <section className="space-y-3 py-4">
              <div>
                <h3 className="text-sm font-semibold">{t("settings.branding.assetsTitle")}</h3>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  {t("settings.branding.assetsDescription")}
                </p>
              </div>
              <div className="grid gap-4 lg:grid-cols-2">
                <div className="space-y-1.5">
                  <label
                    htmlFor="platform-branding-logo-url"
                    className="block text-xs font-medium uppercase tracking-wide text-muted-foreground"
                  >
                    {t("settings.branding.logoUrl")}
                  </label>
                  <Input
                    id="platform-branding-logo-url"
                    value={state.logoUrl}
                    onChange={(event) => setState({ ...state, logoUrl: event.target.value })}
                    placeholder={t("settings.branding.imagePlaceholder")}
                    data-testid="platform-branding-logo-url"
                    aria-invalid={!isSafeImageSource(state.logoUrl)}
                    aria-describedby={
                      !isSafeImageSource(state.logoUrl) ? "branding-logo-error" : undefined
                    }
                  />
                  {!isSafeImageSource(state.logoUrl) && (
                    <p id="branding-logo-error" role="alert" className="text-sm text-status-failed">
                      {t("settings.branding.invalidImage")}
                    </p>
                  )}
                </div>
                <div className="space-y-1.5">
                  <label
                    htmlFor="platform-branding-favicon-url"
                    className="block text-xs font-medium uppercase tracking-wide text-muted-foreground"
                  >
                    {t("settings.branding.faviconUrl")}
                  </label>
                  <Input
                    id="platform-branding-favicon-url"
                    value={state.faviconUrl}
                    onChange={(event) => setState({ ...state, faviconUrl: event.target.value })}
                    placeholder={t("settings.branding.imagePlaceholder")}
                    data-testid="platform-branding-favicon-url"
                    aria-invalid={!isSafeImageSource(state.faviconUrl)}
                    aria-describedby={
                      !isSafeImageSource(state.faviconUrl) ? "branding-favicon-error" : undefined
                    }
                  />
                  {!isSafeImageSource(state.faviconUrl) && (
                    <p
                      id="branding-favicon-error"
                      role="alert"
                      className="text-sm text-status-failed"
                    >
                      {t("settings.branding.invalidImage")}
                    </p>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-4 py-3">
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span className="flex h-10 w-10 items-center justify-center ">
                    <img
                      src={customLogo || PLATFORM_BRANDING_ASSET_PATHS.logo}
                      alt=""
                      className={`max-h-7 max-w-7 ${!customLogo ? "dark:invert" : ""}`}
                    />
                  </span>
                  <span>{t("settings.branding.logoPreview")}</span>
                </div>
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <span className="flex h-10 w-10 items-center justify-center ">
                    <img src={previewFavicon} alt="" className="max-h-5 max-w-5" />
                  </span>
                  <span>{t("settings.branding.faviconPreview")}</span>
                </div>
                <Image className="ml-auto h-4 w-4 text-muted-foreground" aria-hidden="true" />
              </div>
            </section>

            <div className="flex justify-end">
              <Button type="submit" disabled={saving} data-testid="platform-branding-save">
                {saving ? <Loader2 className="animate-spin" /> : <Save />}
                {saving ? t("common.saving", { defaultValue: "Saving…" }) : t("common.save")}
              </Button>
            </div>
          </fieldset>
        </form>
      </CardContent>
    </Card>
  );
}
