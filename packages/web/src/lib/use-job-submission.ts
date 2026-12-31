import { canonicalJson } from "@kuintessence/shared/browser";
import { useRef } from "react";
import { api } from "./api-client";
import { useWorkspaceGuard } from "./use-workspace-guard";

interface Submission {
  signature: string;
  key: string;
}

function requestId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // A local HTTP preview may only have getRandomValues.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = ((bytes[6] ?? 0) & 15) | 64;
  bytes[8] = ((bytes[8] ?? 0) & 63) | 128;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

// Each form owns its intent. A lost response can be retried, while a successful
// receipt or edited payload always starts a separate submission.
export function useJobSubmission(draftKey?: string | null) {
  const pending = useRef<Submission | null>(null);
  const isCurrentView = useWorkspaceGuard();

  return async function submit<T>(path: "/jobs" | "/jobs/usecase", body: unknown) {
    const signature = canonicalJson([path, body]);
    const storageKey = draftKey ? `${draftKey}:submission` : null;
    let key = pending.current?.signature === signature ? pending.current.key : requestId();
    if (storageKey && draftKey && crypto.subtle) {
      // Never persist an additional copy of a script, a signed URL or file inputs.
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(signature));
      if (!isCurrentView()) throw new Error("Submission context changed");
      const fingerprint = Array.from(new Uint8Array(digest)).join(".");
      try {
        if (sessionStorage.getItem(draftKey)) {
          const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? "null");
          if (saved?.fingerprint === fingerprint && typeof saved.key === "string") key = saved.key;
          sessionStorage.setItem(storageKey, JSON.stringify({ key, fingerprint }));
        }
      } catch {
        // The in-memory intent still protects retries when storage is unavailable.
      }
    }
    if (!isCurrentView()) throw new Error("Submission context changed");
    const intent = { key, signature };
    pending.current = intent;
    const receipt = await api.post<T>(path, body, undefined, key);
    if (receipt && pending.current === intent) pending.current = null;
    return receipt;
  };
}
