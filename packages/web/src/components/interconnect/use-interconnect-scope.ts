import { useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useActiveOrganizationId } from "../../lib/active-organization";

/** A directory link can target a provider outside the viewer's memberships.
 * Keep its read/write scope on entry, but never keep editing that provider
 * after an explicit organization change in the sidebar or a different tab. */
export function useInterconnectScope(requested: string | undefined) {
  const router = useRouter();
  const active = useActiveOrganizationId();
  const [entry, setEntry] = useState({ requested, active });
  const switched = Boolean(requested) && requested === entry.requested && active !== entry.active;
  useEffect(() => {
    if (!switched || requested === active) {
      if (requested !== entry.requested || active !== entry.active) setEntry({ requested, active });
      return;
    }
    const { pathname, searchStr } = router.state.location;
    if (
      (pathname !== "/interconnect" && pathname !== "/cp/interconnect") ||
      new URLSearchParams(searchStr).get("organizationId") !== requested
    )
      return;
    void router.navigate({
      to: pathname,
      search: (previous) => ({ ...previous, organizationId: active ?? undefined }),
      hash: true,
      state: true,
      replace: true,
      resetScroll: false,
    });
  }, [active, entry, requested, router, switched]);
  return switched ? (active ?? undefined) : requested;
}
