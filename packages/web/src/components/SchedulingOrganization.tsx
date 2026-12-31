import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ProviderOrganizationSelector } from "./cp/ProviderOrganizationSelector";

export const SchedulingOrganizationRequired = createContext(false);

export function SchedulingOrganizationSelector({ memberIds }: { memberIds: string[] }) {
  const { t } = useTranslation();
  const required = useContext(SchedulingOrganizationRequired);
  return (
    <div className="mb-4 flex flex-wrap items-center gap-3">
      <div className="w-full min-w-0 sm:w-80">
        <ProviderOrganizationSelector memberIds={memberIds} />
      </div>
      {required && (
        <p role="status" className="min-w-0 flex-1 basis-60 text-sm text-muted-foreground">
          {t("workspace.chooseSchedulingOrganization")}
        </p>
      )}
    </div>
  );
}

// Wait before opening a draft or consuming a template. A later membership
// change must leave an open editor mounted until the user confirms a switch.
export function SchedulingForm({ children }: { children: ReactNode }) {
  const required = useContext(SchedulingOrganizationRequired);
  const [opened, setOpened] = useState(!required);
  useEffect(() => {
    if (!required) setOpened(true);
  }, [required]);
  return opened ? children : null;
}
