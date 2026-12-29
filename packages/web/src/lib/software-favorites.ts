import { useEffect, useState } from "react";
import { getAuthState } from "./auth";

const SOFTWARE_FAVORITES_KEY = "kuintessence.software.favorites";
const CHANGED = "kq:software-favorites";

export function favoriteKey(kind: "template" | "usecase" | "spack", id: string): string {
  return `${kind}:${id}`;
}

function readFavoriteKeys(storageKey: string): Set<string> {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === "string"));
  } catch {
    return new Set();
  }
}

export function useSoftwareFavorites(organizationId: string | null) {
  const scope = JSON.stringify([getAuthState().email, organizationId]);
  const storageKey = `${SOFTWARE_FAVORITES_KEY}.v2:${scope}`;
  const [saved, setSaved] = useState(() => ({ storageKey, keys: readFavoriteKeys(storageKey) }));
  const favorites = saved.storageKey === storageKey ? saved.keys : readFavoriteKeys(storageKey);
  useEffect(() => {
    function sync(event: Event) {
      if (event instanceof StorageEvent && event.key !== null && event.key !== storageKey) return;
      if (event instanceof CustomEvent && event.detail !== storageKey) return;
      setSaved({ storageKey, keys: readFavoriteKeys(storageKey) });
    }
    window.addEventListener("storage", sync);
    window.addEventListener(CHANGED, sync);
    return () => {
      window.removeEventListener("storage", sync);
      window.removeEventListener(CHANGED, sync);
    };
  }, [storageKey]);
  function toggleFavorite(key: string) {
    const keys = new Set(favorites);
    if (keys.has(key)) keys.delete(key);
    else keys.add(key);
    setSaved({ storageKey, keys });
    try {
      window.localStorage.setItem(storageKey, JSON.stringify([...keys]));
      window.dispatchEvent(new CustomEvent(CHANGED, { detail: storageKey }));
    } catch {
      // Browsers can block persistent storage. Keep favorites usable in this view.
    }
  }
  return { favorites, toggleFavorite };
}
