import { format } from "date-fns";
import { z } from "zod";
import { getStoredActiveOrganizationId } from "../../lib/active-organization";
import { getAuthState } from "../../lib/auth";
import { sensitiveJobInput } from "../../lib/job-submit-draft";

const quotaDraftPrefix = "kq.quota-draft:";
const draftSchema = z.object({
  quotaGb: z.string(),
  expiresAt: z.string(),
  incompleteExpiry: z.boolean().optional(),
  reason: z.string().max(2000),
  sourceRequestId: z.string().optional(),
});

export type QuotaDraft = z.infer<typeof draftSchema>;
export const EMPTY_QUOTA_DRAFT: QuotaDraft = { quotaGb: "", expiresAt: "", reason: "" };

export function quotaDraftKey() {
  const { revision, isAuthenticated } = getAuthState();
  if (!revision || !isAuthenticated) return null;
  return `${quotaDraftPrefix}${revision}:${getStoredActiveOrganizationId() ?? "personal"}`;
}

// Every tab owns separate session storage, including when another tab signs out.
export function removePreviousQuotaDrafts() {
  const { revision, isAuthenticated } = getAuthState();
  const currentPrefix = isAuthenticated && revision ? `${quotaDraftPrefix}${revision}:` : null;
  try {
    for (let index = sessionStorage.length - 1; index >= 0; index--) {
      const key = sessionStorage.key(index);
      if (key?.startsWith(quotaDraftPrefix) && (!currentPrefix || !key.startsWith(currentPrefix))) {
        sessionStorage.removeItem(key);
      }
    }
  } catch {
    // Blocked storage is also inaccessible to loadQuotaDraft and saveQuotaDraft.
  }
}

export function loadQuotaDraft(key: string | null): QuotaDraft {
  if (!key || key !== quotaDraftKey()) return EMPTY_QUOTA_DRAFT;
  try {
    const stored = sessionStorage.getItem(key);
    if (stored) return draftSchema.parse(JSON.parse(stored));
  } catch {
    // A blocked storage area or an old draft must not block a new request.
  }
  return EMPTY_QUOTA_DRAFT;
}

export function saveQuotaDraft(key: string | null, draft: QuotaDraft): boolean {
  if (!key || key !== quotaDraftKey()) return false;
  try {
    if (
      (!draft.quotaGb && !draft.expiresAt && !draft.reason && !draft.incompleteExpiry) ||
      sensitiveJobInput("reason", draft.reason)
    ) {
      sessionStorage.removeItem(key);
      return false;
    } else {
      sessionStorage.setItem(key, JSON.stringify(draft));
      return true;
    }
  } catch {
    // The current form still works when the browser disables session storage.
    return false;
  }
}

export function draftFromRequest(request: {
  id: string;
  requestedQuotaBytes: number;
  requestedExpiresAt: string | null;
  reason: string;
}): QuotaDraft {
  return {
    sourceRequestId: request.id,
    quotaGb: String(request.requestedQuotaBytes / 1024 ** 3),
    // Keep an expired date visible for correction. Clearing it would request permanent storage.
    expiresAt: request.requestedExpiresAt
      ? format(new Date(request.requestedExpiresAt), "yyyy-MM-dd'T'HH:mm")
      : "",
    reason: request.reason,
  };
}
