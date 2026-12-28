import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useActiveOrganizationId } from "./active-organization";
import { getAuthState } from "./auth";

interface ListEntry<T> {
  scope: string;
  filters: T;
  scroll: number;
  link?: string;
  row?: string;
}

// Store only the current history entry. A fresh sidebar visit starts a new search.
export function useListHistory<T extends object>(path: string, defaults: T) {
  const organization = useActiveOrganizationId();
  const { revision, role } = getAuthState();
  const scope = JSON.stringify([path, revision, role, organization]);
  const [initial] = useState<ListEntry<T> | null>(() => {
    if (typeof window === "undefined") return null;
    const entry = window.history.state?.listReturn;
    return entry?.scope === scope && window.location.pathname === path ? entry : null;
  });
  const [filters, setFilters] = useState(initial?.filters ?? defaults);
  const [previousScope, setPreviousScope] = useState(scope);
  if (previousScope !== scope) {
    setPreviousScope(scope);
    setFilters(defaults);
  }

  useEffect(() => {
    if (window.location.pathname !== path) return;
    function capture(event: Event) {
      const target = event.target instanceof Element ? event.target : null;
      const link = target?.closest("a")?.getAttribute("href") ?? undefined;
      const row = target?.closest<HTMLElement>("[data-list-row]")?.dataset.listRow;
      if (window.location.pathname !== path || (!link && !row && event.type !== "pagehide")) return;
      const entry: ListEntry<T> = { scope, filters, scroll: window.scrollY, link, row };
      window.history.replaceState({ ...window.history.state, listReturn: entry }, "");
    }
    document.addEventListener("click", capture, true);
    window.addEventListener("pagehide", capture);
    return () => {
      document.removeEventListener("click", capture, true);
      window.removeEventListener("pagehide", capture);
    };
  }, [path, scope, filters]);

  return { filters, setFilters, position: initial?.scope === scope ? initial : null };
}

export function useRestoreListPosition(position: ListEntry<unknown> | null, ready: boolean) {
  const restored = useRef(false);
  useLayoutEffect(() => {
    if (!ready || !position || restored.current) return;
    const frame = requestAnimationFrame(() => {
      restored.current = true;
      const links = document.querySelectorAll<HTMLAnchorElement>("main a[href]");
      const rows = document.querySelectorAll<HTMLElement>("[data-list-row]");
      const anchor = position.row
        ? Array.from(rows).find((row) => row.dataset.listRow === position.row)
        : position.link
          ? Array.from(links).find((link) => link.getAttribute("href") === position.link)
          : null;
      anchor?.focus({ preventScroll: true });
      window.scrollTo({ top: position.scroll, behavior: "instant" });
      if (anchor) {
        const bounds = anchor.getBoundingClientRect();
        if (bounds.top < 0 || bounds.bottom > window.innerHeight)
          anchor.scrollIntoView({ block: "center" });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [position, ready]);
}
