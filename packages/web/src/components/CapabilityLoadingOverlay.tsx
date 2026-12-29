import {
  EMPTY_PLATFORM_BRANDING,
  PLATFORM_BRANDING_ASSET_PATHS,
  type PlatformBranding,
} from "@kuintessence/shared/browser";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { LoaderCircle, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { resolveBrandingForLanguage, resolveImageSource } from "../lib/platform-branding";
import type { CapabilityLoadState } from "../lib/platform-capabilities";
import { Button } from "./ui/button";
import { useModalFocusReturn } from "./ui/dialog";

const MIN_VISIBLE_MS = 320;
const EXIT_MS = 180;

export function CapabilityLoadingOverlay({
  state,
  branding = EMPTY_PLATFORM_BRANDING,
  onRetry,
}: {
  state: CapabilityLoadState;
  branding?: PlatformBranding;
  onRetry: () => void;
}) {
  const { i18n, t } = useTranslation();
  const brandingLanguage = i18n?.resolvedLanguage ?? i18n?.language ?? "zh";
  const localizedBranding = resolveBrandingForLanguage(branding, brandingLanguage);
  const customLogo = resolveImageSource(localizedBranding.logoUrl, "");
  const blocking = state.status === "loading" || state.status === "error";
  const [mounted, setMounted] = useState(blocking);
  const [visible, setVisible] = useState(blocking);
  const shownAt = useRef(Date.now());

  useEffect(() => {
    if (blocking) {
      setMounted(true);
      setVisible(true);
      shownAt.current = Date.now();
      return;
    }
    if (!mounted) return;
    const remaining = Math.max(0, MIN_VISIBLE_MS - (Date.now() - shownAt.current));
    const fadeTimer = window.setTimeout(() => setVisible(false), remaining);
    const unmountTimer = window.setTimeout(() => setMounted(false), remaining + EXIT_MS);
    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(unmountTimer);
    };
  }, [mounted, blocking]);

  const failed = state.status === "error";
  const retryButton = useRef<HTMLButtonElement>(null);
  const [retried, setRetried] = useState(false);
  const focusReturn = useModalFocusReturn(
    {
      onOpenAutoFocus(event) {
        event.preventDefault();
        if (retryButton.current) retryButton.current.focus();
        else if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
      },
      onCloseAutoFocus(event) {
        // A deep link can mount behind the initial focus trap. Other dialogs keep priority.
        if (document.activeElement !== document.body) return;
        const destination =
          document.querySelector('[role="dialog"][data-state="open"]') ??
          document.getElementById("main-content");
        const target = destination?.querySelector<HTMLElement>("[data-page-focus]");
        if (!target) return;
        event.preventDefault();
        target.focus({ preventScroll: true });
        target.scrollIntoView({
          block: target.dataset.pageFocus === "nearest" ? "nearest" : "center",
          inline: "nearest",
        });
      },
    },
    retried,
  );
  useEffect(() => {
    if (!mounted) setRetried(false);
    if (failed) retryButton.current?.focus();
  }, [failed, mounted]);

  if (!mounted) return null;
  return (
    <DialogPrimitive.Root open>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          {...focusReturn}
          aria-describedby={undefined}
          onEscapeKeyDown={(event) => event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
          data-testid="capability-loading-overlay"
          aria-busy={!failed}
          className={`fixed inset-0 z-[100] flex items-center justify-center bg-background/95 px-6 backdrop-blur-md transition-opacity duration-200 motion-reduce:transition-none ${
            visible ? "opacity-100" : "pointer-events-none opacity-0"
          }`}
        >
          <div
            role={failed ? "alert" : "status"}
            className="flex max-w-sm flex-col items-center text-center"
          >
            <div className="relative mb-5 flex h-16 w-16 items-center justify-center ">
              <img
                src={customLogo || PLATFORM_BRANDING_ASSET_PATHS.logo}
                alt=""
                className={`h-9 w-9 ${!customLogo ? "dark:invert" : ""}`}
              />
              {!failed ? (
                <span className="absolute -bottom-2 -right-2 flex h-7 w-7 items-center justify-center text-brand ">
                  <LoaderCircle className="h-4 w-4 animate-spin motion-reduce:animate-none" />
                </span>
              ) : null}
            </div>
            <DialogPrimitive.Title asChild>
              <h1 className="text-lg font-semibold">
                {failed ? t("workspace.capabilitiesFailed") : t("workspace.preparingWorkspace")}
              </h1>
            </DialogPrimitive.Title>
            {failed ? (
              <p className="mt-2 text-sm leading-6 text-muted-foreground">
                {t("workspace.capabilitiesFailedDescription")}
              </p>
            ) : null}
            {failed ? (
              <Button
                ref={retryButton}
                className="mt-5"
                onClick={() => {
                  setRetried(true);
                  onRetry();
                }}
              >
                <RefreshCw />
                {t("workspace.retryCapabilities")}
              </Button>
            ) : null}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
