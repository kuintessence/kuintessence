import { FluentProvider, webDarkTheme, webLightTheme } from "@fluentui/react-components";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";

export type ThemePreference = "light" | "dark" | "system";

interface ThemeContextValue {
  fluent: boolean;
  setFluent: (enabled: boolean) => void;
  theme: ThemePreference;
  resolved: "light" | "dark";
  setTheme: (next: ThemePreference) => void;
}

const fluentLight = { ...webLightTheme, fontFamilyBase: "var(--font-sans)" };
const fluentDark = { ...webDarkTheme, fontFamilyBase: "var(--font-sans)" };

const APPEARANCE_KEY = "kq.appearance";
const STORAGE_KEY = "kq.theme";
const DEFAULT_THEME: ThemePreference = "system";

const ThemeContext = createContext<ThemeContextValue | null>(null);

function readPreference(key: string) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function readStoredTheme(): ThemePreference {
  const stored = readPreference(STORAGE_KEY);
  if (stored === "light" || stored === "dark" || stored === "system") return stored;
  return DEFAULT_THEME;
}

function systemPrefersDark(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function applyClass(resolved: "light" | "dark") {
  const root = document.documentElement;
  root.classList.toggle("dark", resolved === "dark");
  root.dataset.theme = resolved;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [fluent, setFluent] = useState(() => readPreference(APPEARANCE_KEY) !== "classic");
  const [theme, setThemeState] = useState<ThemePreference>(() => readStoredTheme());
  const [systemDark, setSystemDark] = useState<boolean>(() => systemPrefersDark());

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const handler = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, []);

  const resolved: "light" | "dark" = useMemo(() => {
    if (theme === "system") return systemDark ? "dark" : "light";
    return theme;
  }, [theme, systemDark]);

  useLayoutEffect(() => {
    applyClass(resolved);
    document.documentElement.classList.toggle("kq-fluent", fluent);
    return () => document.documentElement.classList.remove("kq-fluent");
  }, [resolved, fluent]);

  useEffect(() => {
    try {
      window.localStorage.setItem(APPEARANCE_KEY, fluent ? "fluent" : "classic");
    } catch {
      // The appearance still applies for this session if storage is unavailable.
    }
  }, [fluent]);

  const setTheme = useCallback((next: ThemePreference) => {
    setThemeState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // private browsing / quota — non-fatal
    }
  }, []);

  const value = useMemo<ThemeContextValue>(
    () => ({ theme, resolved, setTheme, fluent, setFluent }),
    [theme, resolved, setTheme, fluent],
  );

  const lightTheme = fluent ? fluentLight : webLightTheme;
  const darkTheme = fluent ? fluentDark : webDarkTheme;

  return (
    <ThemeContext.Provider value={value}>
      <FluentProvider
        style={{
          fontFamily: "var(--font-sans)",
          color: "var(--foreground)",
          backgroundColor: "var(--background)",
        }}
        theme={resolved === "dark" ? darkTheme : lightTheme}
      >
        {children}
      </FluentProvider>
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used within ThemeProvider");
  return ctx;
}

export function useFluentAppearance() {
  return useContext(ThemeContext)?.fluent ?? false;
}
