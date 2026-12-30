import type { TFunction } from "i18next";
import { useLayoutEffect } from "react";

type Guard = {
  changed: () => boolean;
  saving: () => boolean;
};

const guards = new Set<Guard>();

// Switching organizations remounts the workspace without a router navigation.
export function useOrganizationChangeGuard(changed: Guard["changed"], saving: Guard["saving"]) {
  useLayoutEffect(() => {
    const guard = { changed, saving };
    guards.add(guard);
    return () => {
      guards.delete(guard);
    };
  }, [changed, saving]);
}

export function confirmOrganizationChange(t: TFunction): boolean {
  for (const guard of guards) {
    if (guard.saving()) {
      window.alert(t("workflows.creation.waitForWrite"));
      return false;
    }
  }
  for (const guard of guards) {
    if (guard.changed()) return window.confirm(t("common.discardOnOrganizationChange"));
  }
  return true;
}
