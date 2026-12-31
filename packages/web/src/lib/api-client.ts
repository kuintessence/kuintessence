import {
  ApiError,
  type ApiErrorEnvelope,
  apiErrorReason,
  type MirrorCacheRecord,
  NETDRIVE_MAX_PART_BYTES,
  NetDrivePathSchema,
  type SoftwareAccessRequest,
  type SoftwareAssetCapability,
  type SoftwareAssetImpact,
  type SoftwareAssetLifecycle,
  type SoftwareAssetRef,
  type SoftwareAssetSummary,
  type SoftwareAvailabilityRequest,
  type SoftwareAvailabilityResponse,
  type SoftwareGrantSubject,
  unwrapApiResponse,
} from "@kuintessence/shared/browser";
import { getActiveOrganizationContext, getStoredActiveOrganizationId } from "./active-organization";
import { getAuthState } from "./auth";
import { authenticatedHeaders, fetchAuthed } from "./authenticated-fetch";
import { assertMobileMutationAllowed } from "./mobile-management-policy";

export { ApiError } from "@kuintessence/shared/browser";

interface ApiRequestScope {
  organizationId: string | null;
  authRevision: string | null;
}

export interface ApiOrganizationScope extends ApiRequestScope {
  organizationId: string;
}

function authHeaders(scope?: ApiRequestScope): Record<string, string> {
  const activeOrganizationId = getStoredActiveOrganizationId();
  if (
    scope &&
    (activeOrganizationId !== scope.organizationId ||
      getAuthState().revision !== scope.authRevision)
  ) {
    throw new ApiError(
      409,
      "ORGANIZATION_CONTEXT_CHANGED",
      "The organization or login session changed; review this action again",
    );
  }
  return authenticatedHeaders(
    activeOrganizationId ? { "X-KQ-Active-Organization": activeOrganizationId } : {},
  );
}

export { refreshAuthSession } from "./authenticated-fetch";

async function request<T>(path: string, createInit: () => RequestInit): Promise<T> {
  const response = await fetchAuthed(path, createInit);
  return unwrapApiResponse<T>(response);
}

function mutationRequest<T>(
  path: string,
  method: "POST" | "PATCH" | "PUT" | "DELETE",
  scope?: ApiRequestScope,
  body?: unknown,
  idempotencyKey?: string,
  ifMatch?: string,
): Promise<T> {
  assertMobileMutationAllowed(path);
  // A 401 may refresh the session and resend the request after an organization switch.
  const initialScope = scope ?? {
    organizationId: getStoredActiveOrganizationId(),
    authRevision: getAuthState().revision,
  };
  const payload = body ? JSON.stringify(body) : undefined;
  return request<T>(path, () => {
    const headers = authHeaders(initialScope);
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    if (ifMatch) headers["If-Match"] = ifMatch;
    if (method !== "DELETE") headers["Content-Type"] = "application/json";
    return { credentials: "same-origin", method, headers, body: payload };
  });
}

/**
 * Fetch a Server endpoint that returns a file body (e.g. CSV export) with the
 * Bearer auth header, and trigger a browser download. A plain `<a href>` can't
 * carry the Authorization header, so we fetch the blob then click a synthetic
 * anchor bound to an object URL.
 */
export async function downloadAuthedFile(
  path: string,
  filename: string,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetchAuthed(path, () => ({
    credentials: "same-origin",
    headers: authHeaders(),
    signal,
  }));
  if (!res.ok) {
    const body = (await res.json().catch(() => ({
      error: { code: "DOWNLOAD_FAILED", message: `download failed: HTTP ${res.status}` },
    }))) as ApiErrorEnvelope;
    const error = body.error;
    throw new ApiError(
      res.status,
      typeof error === "object" ? (error.code ?? "DOWNLOAD_FAILED") : "DOWNLOAD_FAILED",
      typeof error === "string" ? error : (error?.message ?? `download failed: HTTP ${res.status}`),
      typeof error === "object" ? error.details : undefined,
    );
  }
  const blob = await res.blob();
  signal?.throwIfAborted();
  saveBlob(blob, filename);
}

export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}

export const api = {
  async get<T>(path: string, scope?: ApiOrganizationScope, signal?: AbortSignal): Promise<T> {
    try {
      return await request<T>(path, () => ({
        credentials: "same-origin",
        headers: authHeaders(scope),
        signal,
      }));
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.status === 403 &&
        apiErrorReason(error) === "ACTIVE_ORGANIZATION_FORBIDDEN"
      ) {
        // Membership may have been removed in another session. Refresh the scope, never
        // replay the original read under its old query key or retry a write.
        await getActiveOrganizationContext();
      }
      throw error;
    }
  },
  post: <T>(path: string, body?: unknown, scope?: ApiOrganizationScope, idempotencyKey?: string) =>
    mutationRequest<T>(path, "POST", scope, body, idempotencyKey),
  patch: <T>(path: string, body?: unknown, scope?: ApiOrganizationScope) =>
    mutationRequest<T>(path, "PATCH", scope, body),
  put: <T>(path: string, body?: unknown, scope?: ApiOrganizationScope) =>
    mutationRequest<T>(path, "PUT", scope, body),
  delete: <T>(path: string, scope?: ApiOrganizationScope, ifMatch?: string) =>
    mutationRequest<T>(path, "DELETE", scope, undefined, undefined, ifMatch),
};

export async function resolveSoftwareAvailability(
  payload: Omit<SoftwareAvailabilityRequest, "subject">,
): Promise<SoftwareAvailabilityResponse> {
  // The resolver evaluates the spec without installing software or changing policy.
  const body = await request<{ success: true; data: SoftwareAvailabilityResponse }>(
    "/software/resolve-availability",
    () => ({
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", ...authHeaders() },
      body: JSON.stringify(payload),
    }),
  );
  return body.data;
}

export async function listSoftwareReviewQueue(limit: number, offset: number) {
  return api.get<{ data: SoftwareAssetSummary[]; total: number; pending: number }>(
    `/software/review-queue?limit=${limit}&offset=${offset}`,
  );
}

export async function submitSoftwareAsset(
  assetId: string,
  reason?: string,
  expectedUpdatedAt?: string,
) {
  const body = await api.post<{ success: true; data: SoftwareAssetSummary }>(
    `/software/assets/${assetId}/submit`,
    { ...(reason ? { reason } : {}), ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}) },
  );
  return body.data;
}

export async function reviewSoftwareAsset(
  assetId: string,
  decision: "approved" | "rejected",
  reason: string,
  expectedUpdatedAt: string,
) {
  const body = await api.post<{ success: true; data: SoftwareAssetSummary }>(
    `/software/assets/${assetId}/review`,
    { decision, reason, expectedUpdatedAt },
  );
  return body.data;
}

export async function forkOfficialSoftwareAsset(asset: SoftwareAssetSummary) {
  const body = await api.post<{ success: true; data: SoftwareAssetSummary; reused: boolean }>(
    `/software/assets/${asset.id}/fork-official?expectedUpdatedAt=${encodeURIComponent(asset.updatedAt)}`,
  );
  return body;
}

export async function updateSoftwareAssetLifecycle(
  assetId: string,
  lifecycle: SoftwareAssetLifecycle,
  reason: string,
  visibility?: "private" | "shared-to-orgs" | "platform-public" | "pending-review" | "hidden",
  expectedUpdatedAt?: string,
) {
  const body = await api.post<{ success: true; data: SoftwareAssetSummary }>(
    `/software/assets/${assetId}/lifecycle`,
    { lifecycle, reason, visibility, expectedUpdatedAt },
  );
  return body.data;
}

export async function completeDownstreamSoftwareGrants(payload: {
  assetRef: SoftwareAssetRef;
  subject?: SoftwareGrantSubject;
  capabilities?: SoftwareAssetCapability[];
  reason?: string;
}) {
  const body = await api.post<{
    success: true;
    data: { root: SoftwareAssetSummary; completed: SoftwareAssetSummary[] };
  }>("/software/grants/complete-downstream", payload);
  return body.data;
}

export interface SoftwareReviewDetail {
  scriptTest?: { status: string; errorCode: string | null; submittedAt: string } | null;
  asset: SoftwareAssetSummary;
  latestRevision: {
    id: string;
    revision: number;
    payload: Record<string, unknown>;
    provenance: Record<string, unknown>;
    recipeSha256: string | null;
    createdBy: string | null;
    createdAt: string;
  } | null;
  previousRevision: {
    id: string;
    revision: number;
    payload: Record<string, unknown>;
    provenance: Record<string, unknown>;
    recipeSha256: string | null;
    createdBy: string | null;
    createdAt: string;
  } | null;
  officialFork: SoftwareAssetSummary | null;
  dependencyRefs: SoftwareAssetRef[];
  impact: SoftwareAssetImpact;
}

export async function listSoftwareAccessRequests(
  opts: { mine?: boolean; status?: "pending" | "approved" | "rejected" | "canceled" } = {},
): Promise<SoftwareAccessRequest[]> {
  const params = new URLSearchParams();
  if (opts.mine) params.set("mine", "true");
  if (opts.status) params.set("status", opts.status);
  const qs = params.toString();
  const body = await api.get<{ success: true; data: SoftwareAccessRequest[] }>(
    qs ? `/software/access-requests?${qs}` : "/software/access-requests",
  );
  return body.data;
}

export async function createSoftwareAccessRequest(payload: {
  assetRef: SoftwareAssetRef;
  capability: "view" | "use" | "install";
  subject?: { kind: "user"; userId: string } | { kind: "org"; orgId: string };
  reason?: string;
}): Promise<SoftwareAccessRequest> {
  const body = await api.post<{ success: true; data: SoftwareAccessRequest }>(
    "/software/access-requests",
    payload,
  );
  return body.data;
}

export async function reviewSoftwareAccessRequest(
  requestId: string,
  decision: "approved" | "rejected",
  reason: string,
): Promise<SoftwareAccessRequest> {
  const body = await api.post<{ success: true; data: SoftwareAccessRequest }>(
    `/software/access-requests/${requestId}/review`,
    { decision, reason },
  );
  return body.data;
}

export async function getSoftwareReviewDetail(assetId: string): Promise<SoftwareReviewDetail> {
  const body = await api.get<{ success: true; data: SoftwareReviewDetail }>(
    `/software/assets/${assetId}/review-detail`,
  );
  return body.data;
}

export async function getSoftwareAssetImpact(assetId: string): Promise<SoftwareAssetImpact> {
  const body = await api.get<{ success: true; data: SoftwareAssetImpact }>(
    `/software/assets/${assetId}/impact`,
  );
  return body.data;
}

export async function listSoftwareMirrorCacheStatus(
  assetId?: string,
): Promise<MirrorCacheRecord[]> {
  const qs = assetId ? `?assetId=${encodeURIComponent(assetId)}` : "";
  const body = await api.get<{ success: true; data: MirrorCacheRecord[] }>(
    `/software/mirror-cache/status${qs}`,
  );
  return body.data;
}

interface NetDriveMinted {
  uploadUrl: string;
  storageKey: string;
  commitToken: string;
  expiresAt: string;
}

interface NetDriveCommitted {
  id: string;
  path: string;
  size: number;
  sha256: string;
  contentType: string;
  storageKey: string;
  mtime: string;
  createdAt: string;
}

export async function uploadFileToNetDrive(
  file: File,
  pathPrefix: string,
): Promise<NetDriveCommitted> {
  const prefix = pathPrefix.replace(/\/$/, "");
  const path = prefix ? `${prefix}/${file.name}` : file.name;
  if (file.name.includes("/") || !NetDrivePathSchema.safeParse(path).success) {
    throw new ApiError(400, "NETDRIVE_INVALID_PATH", "Invalid NetDrive file path");
  }
  // Check the exact destination before allocating a whole-file buffer. The signed URL
  // still binds the digest and reserves space only once the local file can be read.
  const scope = {
    organizationId: getStoredActiveOrganizationId(),
    authRevision: getAuthState().revision,
  };
  const size = file.size;
  try {
    await mutationRequest("/netdrive/upload-preflight", "POST", scope, { path, size });
  } catch (error) {
    if (error instanceof ApiError && error.status < 500) throw error;
    throw new ApiError(
      error instanceof ApiError ? error.status : 0,
      "NETDRIVE_PREFLIGHT_UNAVAILABLE",
      "Unable to check upload quota",
    );
  }
  if (size > NETDRIVE_MAX_PART_BYTES) {
    throw new ApiError(413, "NETDRIVE_FILE_TOO_LARGE", "File exceeds the single-part limit");
  }
  let bytes: ArrayBuffer;
  try {
    bytes = await file.arrayBuffer();
  } catch {
    throw new ApiError(0, "NETDRIVE_FILE_READ_FAILED", "Unable to read the selected file");
  }
  let digest: ArrayBuffer;
  try {
    digest = await crypto.subtle.digest("SHA-256", bytes);
  } catch {
    throw new ApiError(0, "NETDRIVE_FILE_HASH_FAILED", "Unable to calculate the file checksum");
  }
  const sha256 = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const contentType = file.type || "application/octet-stream";

  const metadata = { path, size, contentType, sha256 };
  const minted = await mutationRequest<{ success: true; data: NetDriveMinted }>(
    "/netdrive/upload-url",
    "POST",
    scope,
    metadata,
  );

  const putRes = await fetch(minted.data.uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body: file,
  });
  if (!putRes.ok) {
    throw new ApiError(putRes.status, "UPLOAD_FAILED", `S3 PUT failed: ${putRes.statusText}`);
  }
  const etag = putRes.headers.get("etag") ?? undefined;

  const committed = await mutationRequest<{ success: true; data: NetDriveCommitted }>(
    "/netdrive/files",
    "POST",
    scope,
    {
      ...metadata,
      storageKey: minted.data.storageKey,
      commitToken: minted.data.commitToken,
      etag,
    },
  );
  return committed.data;
}
