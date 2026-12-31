import { Save, Undo2 } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../ui/button";
import {
  Sheet,
  SheetBody,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "../ui/sheet";
import { UnsavedChangesDialog } from "../ui/unsaved-changes-dialog";

export function SoftwareEditSheet({
  children,
  title,
  description,
  sheetTestId,
  formTestId,
  dirty,
  isPending,
  readOnly,
  submitLabel,
  submitDisabled = false,
  onCancel,
  onSubmit,
}: {
  children: ReactNode;
  title: string;
  description: string;
  sheetTestId: string;
  formTestId: string;
  dirty: boolean;
  isPending: boolean;
  readOnly: boolean;
  submitLabel: string;
  submitDisabled?: boolean;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  const { t } = useTranslation();
  function handleOpenChange(open: boolean) {
    if (open || isPending) return;
    if (!dirty || window.confirm(t("common.discardConfirm"))) onCancel();
  }

  return (
    <Sheet open onOpenChange={handleOpenChange}>
      <SheetContent
        data-testid={sheetTestId}
        dismissible={!isPending}
        dirty={dirty}
        outsideDismissPolicy="when-pristine"
      >
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>{description}</SheetDescription>
        </SheetHeader>
        <SheetBody>
          {readOnly && <p role="status">{t("software.manage.useDesktop")}</p>}
          <form
            className="kq-field-grid grid-cols-1"
            data-testid={formTestId}
            inert={isPending}
            onSubmit={(event) => {
              event.preventDefault();
              if (!isPending && !readOnly && !submitDisabled) onSubmit();
            }}
          >
            <div className="contents" inert={readOnly}>
              {children}
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <SheetClose asChild>
                <Button type="button" variant="outline" size="sm" disabled={isPending}>
                  <Undo2 />
                  {t("software.manage.cancel")}
                </Button>
              </SheetClose>
              <Button type="submit" size="sm" disabled={isPending || readOnly || submitDisabled}>
                <Save />
                {submitLabel}
              </Button>
            </div>
          </form>
        </SheetBody>
        <UnsavedChangesDialog
          title={t("software.manage.unsavedPublication")}
          changed={() => dirty || isPending}
          saving={isPending}
        />
      </SheetContent>
    </Sheet>
  );
}
