import { useMemo, useSyncExternalStore } from "react";
import { z } from "zod";
import { getAuthState, subscribeAuthState } from "../../lib/auth";

const schema = z.object({
  appearance: z.object({
    flow: z.boolean(),
    color: z.enum(["muted-foreground", "brand", "foreground"]),
    lineWidth: z.number().min(1).max(3),
    duration: z.number().min(1).max(5),
  }),
});
export type MapPreferences = z.infer<typeof schema>;
export const DEFAULT_MAP_PREFERENCES: MapPreferences = {
  appearance: { flow: false, color: "muted-foreground", lineWidth: 1.5, duration: 2 },
};
const CHANGE = "kq:map-preferences";
function subscribe(listener: () => void) {
  window.addEventListener(CHANGE, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(CHANGE, listener);
    window.removeEventListener("storage", listener);
  };
}
export function parseMapPreferences(raw: string | null): MapPreferences {
  if (!raw) return DEFAULT_MAP_PREFERENCES;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return DEFAULT_MAP_PREFERENCES;
  }
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_MAP_PREFERENCES;
}
export function useMapPreferences() {
  const account = useSyncExternalStore(
    subscribeAuthState,
    () => getAuthState().email ?? "",
    () => "",
  );
  const key = `kq.function-maps.v1:${encodeURIComponent(account)}`;
  const raw = useSyncExternalStore(
    subscribe,
    () => window.localStorage.getItem(key),
    () => null,
  );
  const prefs = useMemo(() => parseMapPreferences(raw), [raw]);
  function update(preferences: MapPreferences) {
    const next = schema.parse(preferences);
    window.localStorage.setItem(key, JSON.stringify(next));
    window.dispatchEvent(new Event(CHANGE));
  }
  return { prefs, update };
}
