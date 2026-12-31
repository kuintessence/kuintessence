import { createContext, type ReactNode, useContext, useLayoutEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { UnsavedChangesDialog } from "../ui/unsaved-changes-dialog";

type DraftScope = {
  setEditors: React.Dispatch<React.SetStateAction<number>>;
  setWriters: React.Dispatch<React.SetStateAction<number>>;
  hasChanges: boolean;
  confirmDiscard: () => boolean;
};

const DraftContext = createContext<DraftScope | null>(null);

// Editors and review panels can coexist. Only share their status, never their contents.
export function FederationDraftGuard({ children, title }: { children: ReactNode; title: string }) {
  const { t } = useTranslation();
  const [editors, setEditors] = useState(0);
  const [writers, setWriters] = useState(0);
  const hasChanges = editors > 0 || writers > 0;
  function confirmDiscard() {
    if (writers > 0) {
      window.alert(t("workflows.creation.waitForWrite"));
      return false;
    }
    return editors === 0 || window.confirm(t("common.discardConfirm"));
  }
  return (
    <DraftContext.Provider value={{ setEditors, setWriters, hasChanges, confirmDiscard }}>
      <UnsavedChangesDialog title={title} changed={() => hasChanges} saving={writers > 0} />
      <div className="federation-content">{children}</div>
    </DraftContext.Provider>
  );
}

export function useFederationDraft(changed: boolean, saving = false) {
  const scope = useContext(DraftContext);
  const update = saving ? scope?.setWriters : changed ? scope?.setEditors : undefined;
  useLayoutEffect(() => {
    if (!update) return;
    update((count) => count + 1);
    return () => update((count) => count - 1);
  }, [update]);
}

// In-page tabs and back buttons can unmount an editor without a router navigation.
export function useFederationNavigation() {
  const scope = useContext(DraftContext);
  // Focusing a Radix tab also activates it by default, before its mouse handler fires.
  return {
    confirmDiscard: scope?.confirmDiscard ?? (() => true),
    activationMode: scope?.hasChanges ? "manual" : "automatic",
  } as const;
}
