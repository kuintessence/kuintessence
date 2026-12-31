import { platformApiUrl } from "./platform-paths";

const EXPIRED_KEY = "kq_session_expired";
const SIGN_OUT_KEY = "kq_sign_out";
const TOKEN_KEY = "kq_token";
const SESSION_KEY = "kq_session";
const EMAIL_KEY = "kq_email";
const EXPIRES_AT_KEY = "kq_token_expires_at";
const ROLE_KEY = "kq_role";
const AUTH_REVISION_KEY = "kq_auth_revision";
export const AUTH_STATE_CHANGED_EVENT = "kq:auth-state-changed";

function notifyAuthStateChanged(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(AUTH_STATE_CHANGED_EVENT));
}

export function subscribeAuthState(listener: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const onStorage = (event: StorageEvent) => {
    if (
      event.storageArea === localStorage &&
      (event.key === SIGN_OUT_KEY ||
        event.key === AUTH_REVISION_KEY ||
        event.key === EXPIRES_AT_KEY ||
        event.key === ROLE_KEY ||
        event.key === null)
    ) {
      listener();
    }
  };
  window.addEventListener(AUTH_STATE_CHANGED_EVENT, listener);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(AUTH_STATE_CHANGED_EVENT, listener);
    window.removeEventListener("storage", onStorage);
  };
}

// A normal token refresh preserves the revision. Explicit login, logout and
// permission changes must release every view owned by the previous session.
export function getAuthSessionKey(): string {
  const { revision, email, role } = getAuthState();
  return JSON.stringify([revision, email, role]);
}

export interface AuthState {
  isAuthenticated: boolean;
  email: string | null;
  role: string | null;
  expiresAt: number | null;
  revision: string | null;
}

export function getAuthState(): AuthState {
  if (typeof localStorage === "undefined") {
    return { isAuthenticated: false, email: null, role: null, expiresAt: null, revision: null };
  }
  const token = localStorage.getItem(TOKEN_KEY);
  const session = localStorage.getItem(SESSION_KEY);
  const email = localStorage.getItem(EMAIL_KEY);
  const role = localStorage.getItem(ROLE_KEY);
  const expiresRaw = localStorage.getItem(EXPIRES_AT_KEY);
  const revision = localStorage.getItem(AUTH_REVISION_KEY);
  const expiresAt = expiresRaw ? Number.parseInt(expiresRaw, 10) || null : null;
  const isCurrent = expiresAt === null || expiresAt > Date.now();
  return {
    isAuthenticated: isCurrent && (!!token || session === "cookie"),
    email,
    role,
    expiresAt,
    revision,
  };
}

export interface SetAuthOptions {
  token?: string | null;
  email: string;
  expiresIn?: number;
  role?: string | null;
  preserveRevision?: boolean;
}

export function setAuth({
  token,
  email,
  expiresIn,
  role,
  preserveRevision = false,
}: SetAuthOptions): void {
  if (preserveRevision && automaticLoginBlocked()) return;
  if (!preserveRevision) localStorage.removeItem(SIGN_OUT_KEY);
  localStorage.removeItem(EXPIRED_KEY);
  const previous = getAuthState();
  const revision =
    preserveRevision && previous.email === email && previous.role === (role ?? null)
      ? previous.revision
      : null;
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else if (token === null) {
    localStorage.removeItem(TOKEN_KEY);
  }
  localStorage.setItem(SESSION_KEY, "cookie");
  localStorage.setItem(EMAIL_KEY, email);
  localStorage.setItem(AUTH_REVISION_KEY, revision ?? crypto.randomUUID());
  if (typeof expiresIn === "number") {
    const expiresAt = Date.now() + expiresIn * 1000;
    localStorage.setItem(EXPIRES_AT_KEY, String(expiresAt));
  }
  if (role) {
    localStorage.setItem(ROLE_KEY, role);
  } else {
    localStorage.removeItem(ROLE_KEY);
  }
  notifyAuthStateChanged();
}

export function sessionExpired(): boolean {
  return typeof localStorage !== "undefined" && localStorage.getItem(EXPIRED_KEY) === "1";
}

export function clearAuth(reason?: "expired"): void {
  // Other tabs redirect independently. Publish the reason before invalidating
  // their session, and clear it on the next login or explicit sign-out.
  if (reason === "expired") localStorage.setItem(EXPIRED_KEY, "1");
  else localStorage.removeItem(EXPIRED_KEY);
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(SESSION_KEY);
  localStorage.removeItem(EMAIL_KEY);
  localStorage.removeItem(EXPIRES_AT_KEY);
  localStorage.removeItem(ROLE_KEY);
  localStorage.removeItem(AUTH_REVISION_KEY);
  notifyAuthStateChanged();
}

export function syncAuthRole(role: string, revision: string | null): void {
  const current = getAuthState();
  if (!current.isAuthenticated || current.revision !== revision || current.role === role) return;
  localStorage.setItem(ROLE_KEY, role);
  notifyAuthStateChanged();
}

// Explicit sign-out must also fence any in-flight cookie refresh across tabs.
// A fresh interactive sign-in releases the fence, even after a page reload.
export function automaticLoginBlocked(): boolean {
  return typeof localStorage !== "undefined" && localStorage.getItem(SIGN_OUT_KEY) !== null;
}

export function logoutPending(): boolean {
  return typeof localStorage !== "undefined" && localStorage.getItem(SIGN_OUT_KEY) === "pending";
}

export async function retryPendingLogout(): Promise<void> {
  async function revoke() {
    if (!logoutPending()) return;
    const response = await fetch(platformApiUrl("/auth/logout"), {
      credentials: "same-origin",
      method: "POST",
      signal: AbortSignal.timeout(10000),
    });
    if (response.ok && logoutPending()) {
      localStorage.setItem(SIGN_OUT_KEY, "confirmed");
      notifyAuthStateChanged();
    }
  }
  try {
    if (typeof navigator !== "undefined" && navigator.locks) {
      await navigator.locks.request("kq-auth-refresh", revoke);
    } else {
      await revoke();
    }
  } catch {
    // Keep the user signed out locally. Login shows a retry until the server confirms.
  }
}

export function clearServerAuthSession(): Promise<void> {
  localStorage.setItem(SIGN_OUT_KEY, "pending");
  clearAuth();
  return retryPendingLogout();
}
