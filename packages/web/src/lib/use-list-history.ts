import { useRouterState } from "@tanstack/react-router";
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

declare module "@tanstack/history" {
  interface HistoryState {
    listReturn?: ListEntry<object>;
  }
}

// Link state runs at navigation time, after click capture. Never copy the router's own keys.
export function carryListReturn() {
  const listReturn: ListEntry<object> | undefined =
    typeof window === "undefined" ? undefined : window.history.state?.listReturn;
  return listReturn ? { listReturn } : {};
}

// Keep a return address only on a list and its children. A fresh sidebar visit has none.
export function useListHistory<T extends object>(
  path: string,
  defaults: T,
  enabled = true,
  key = path,
) {
  const organization = useActiveOrganizationId();
  const { revision, role } = getAuthState();
  const scope = JSON.stringify([key, revision, role, organization]);
  // The router can render the destination before the browser history write
  // finishes, particularly after a navigation blocker has been resolved.
  const destination = useRouterState({ select: (state) => state.location.state?.listReturn });
  const [initial] = useState<ListEntry<T> | null>(() => {
    const entry =
      destination ??
      (typeof window !== "undefined" && window.location.pathname === path
        ? window.history.state?.listReturn
        : null);
    return entry?.scope === scope ? entry : null;
  });
  const [filters, setFilters] = useState(initial?.filters ?? defaults);
  const [previousScope, setPreviousScope] = useState(scope);
  if (previousScope !== scope) {
    setPreviousScope(scope);
    setFilters(defaults);
  }

  useEffect(() => {
    if (!enabled || window.location.pathname !== path) return;
    function capture(event: Event) {
      const target = event.target instanceof Element ? event.target : null;
      const link = target?.closest("a")?.getAttribute("href") ?? undefined;
      const row =
        target?.closest<HTMLElement>("[data-list-row]")?.dataset.listRow ??
        target?.closest("tr")?.querySelector<HTMLElement>("[data-list-row]")?.dataset.listRow;
      if (window.location.pathname !== path || (!link && !row && event.type !== "pagehide")) return;
      const entry: ListEntry<T> = { scope, filters, scroll: window.scrollY, link, row };
      window.history.replaceState({ ...window.history.state, listReturn: entry }, "");
    }
    function keyboard(event: KeyboardEvent) {
      if (event.key === "Enter" || event.key === " ") capture(event);
    }
    document.addEventListener("keydown", keyboard, true);
    document.addEventListener("pointerdown", capture, true);
    document.addEventListener("click", capture, true);
    window.addEventListener("pagehide", capture);
    return () => {
      document.removeEventListener("keydown", keyboard, true);
      document.removeEventListener("pointerdown", capture, true);
      document.removeEventListener("click", capture, true);
      window.removeEventListener("pagehide", capture);
    };
  }, [path, scope, filters, enabled]);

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
          ? (Array.from(links).find(
              (link) => link.getAttribute("href") === position.link && link.textContent?.trim(),
            ) ?? Array.from(links).find((link) => link.getAttribute("href") === position.link))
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

// A pagehide listener runs too late to replace the browser's history entry on reload.
// Retain one snapshot per view in this tab, bound to its route entry and signed-in user.
export function useReloadSnapshot<T>(
  slot: "jobList" | "jobTab" | "auditSearch" | "cloudSelection" | "cpAuditForm" | "metering",
  context: string,
  capture: () => T | null,
): T | null {
  // The platform audit log spans organizations. The workspace remounts
  // on a switch, but this search still belongs to the same user and route.
  const platformAudit = slot === "auditSearch" && context === "/audit-log";
  const platformReport = slot === "metering" && context === "platform";
  const organization = useActiveOrganizationId(!platformAudit && !platformReport);
  const { revision, role, email } = getAuthState();
  const storageKey = `kq:reload:${slot}`;
  const scope = JSON.stringify([context, revision, role, email, organization]);
  const [initial] = useState<{ scope: string; value: T } | null>(() => {
    if (typeof window === "undefined") return null;
    try {
      const snapshot = JSON.parse(sessionStorage.getItem(storageKey) ?? "null");
      const entry = window.history.state?.__TSR_key;
      return entry && snapshot?.entry === entry ? snapshot : null;
    } catch {
      return null;
    }
  });
  useEffect(() => {
    // Client-side navigation unmounts the previous view without firing pagehide.
    // Bind to the entry in which the state was rendered, never the destination.
    const entry = window.history.state?.__TSR_key;
    function save() {
      const value = capture();
      try {
        if (entry && value !== null) {
          sessionStorage.setItem(storageKey, JSON.stringify({ entry, scope, value }));
        } else {
          sessionStorage.removeItem(storageKey);
        }
      } catch {
        // Browsers may disable tab storage. The live view still works.
      }
    }
    if (slot === "auditSearch" || slot === "cpAuditForm" || slot === "metering") save();
    window.addEventListener("pagehide", save);
    if (platformAudit) window.addEventListener("kq:active-organization-change", save, true);
    return () => {
      window.removeEventListener("pagehide", save);
      window.removeEventListener("kq:active-organization-change", save, true);
    };
  }, [capture, scope, storageKey, platformAudit, slot]);
  return initial?.scope === scope ? initial.value : null;
}
