import { useBlocker } from "@tanstack/react-router";
import { AlertTriangle } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { getAuthState, subscribeAuthState } from "../../lib/auth";
import { useOrganizationChangeGuard } from "../../lib/organization-change-guard";
import { Button } from "./button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./dialog";

// Allow the shell's normal renewal (one minute ahead by default) to finish first.
const warningLeadMs = 45_000;

function SessionExpiryWarning() {
  const { t, i18n } = useTranslation();
  const expiresAt = useSyncExternalStore(
    subscribeAuthState,
    () => getAuthState().expiresAt,
    () => null,
  );
  const [warningFor, setWarningFor] = useState<number | null>(null);

  useEffect(() => {
    if (expiresAt === null) return;
    const delay = Math.max(0, expiresAt - Date.now() - warningLeadMs);
    const timer = window.setTimeout(() => {
      if (getAuthState().isAuthenticated) setWarningFor(expiresAt);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [expiresAt]);

  if (expiresAt === null || warningFor !== expiresAt) return null;
  return (
    <div
      role="alert"
      className="sticky top-14 z-10 flex items-start gap-2 border-b border-status-warning bg-card px-3 py-2 text-sm"
    >
      <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-status-warning" />
      {t("common.unsavedSessionExpiry", {
        time: new Date(expiresAt).toLocaleTimeString(i18n.language),
      })}
    </div>
  );
}

export function UnsavedChangesDialog({
  title,
  changed,
  saving,
}: {
  title: string;
  changed: () => boolean;
  saving: boolean;
}) {
  const { t } = useTranslation();
  useOrganizationChangeGuard(changed, () => saving);
  const blocker = useBlocker({
    shouldBlockFn: () => changed(),
    enableBeforeUnload: () => changed(),
    withResolver: true,
  });
  return (
    <Dialog
      open={blocker.status === "blocked"}
      onOpenChange={(open) => {
        if (!open) blocker.reset?.();
      }}
    >
      {!saving && changed() && <SessionExpiryWarning />}
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {t(saving ? "workflows.creation.waitForWrite" : "common.discardHint")}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => blocker.reset?.()}>
            {t("workflows.creation.stay")}
          </Button>
          <Button disabled={saving} onClick={() => blocker.proceed?.()}>
            {t("workflows.creation.discard")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
