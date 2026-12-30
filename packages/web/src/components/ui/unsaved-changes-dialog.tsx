import { useBlocker } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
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
