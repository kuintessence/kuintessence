import { apiErrorReason, NETDRIVE_MAX_PART_BYTES } from "@kuintessence/shared/browser";
import type { TFunction } from "i18next";
import { ApiError } from "../../lib/api-client";
import { storageFailureMessage, toUserFacingError } from "../../lib/user-facing-error";
import { formatQuota } from "./path-picker-utils";

export function uploadFailure(error: unknown, file: File, t: TFunction) {
  const fallback = t("files.uploadFailed", { name: file.name });
  if (!(error instanceof ApiError)) return { message: fallback, retryable: true };

  const sizeLimit = t("files.uploadPartLimit", { limit: formatQuota(NETDRIVE_MAX_PART_BYTES) });
  if (
    error.code === "STORAGE_QUOTA_EXCEEDED" ||
    apiErrorReason(error) === "STORAGE_QUOTA_EXCEEDED"
  ) {
    const details = error.details as
      | { quotaBytes?: number; projectedBytes?: number; canRequestIncrease?: boolean }
      | undefined;
    const quota = details?.quotaBytes;
    const projected = details?.projectedBytes;
    const shortage =
      typeof quota === "number" && typeof projected === "number" && projected > quota
        ? t("files.uploadQuotaShortfall", {
            quota: formatQuota(quota),
            shortage: formatQuota(projected - quota),
          })
        : t("files.uploadQuotaExceeded");
    const guidance = t(
      details?.canRequestIncrease === false
        ? "files.uploadQuotaCleanup"
        : "files.uploadQuotaRequest",
    );
    const tooLarge = file.size > NETDRIVE_MAX_PART_BYTES;
    return {
      message: [shortage, guidance, tooLarge && sizeLimit].filter(Boolean).join(" "),
      retryable: !tooLarge,
    };
  }
  if (error.code === "NETDRIVE_FILE_TOO_LARGE") return { message: sizeLimit, retryable: false };
  if (error.status === 413) return { message: t("files.uploadSizeRejected"), retryable: false };
  if (error.code === "NETDRIVE_PREFLIGHT_UNAVAILABLE") {
    return { message: t("files.uploadPreflightFailed"), retryable: true };
  }
  if (error.code === "NETDRIVE_FILE_READ_FAILED") {
    return { message: t("files.uploadReadFailed"), retryable: false };
  }
  if (error.code === "NETDRIVE_FILE_HASH_FAILED") {
    return { message: t("files.uploadHashFailed"), retryable: true };
  }
  if (error.code === "UPLOAD_FAILED") return { message: fallback, retryable: true };
  return { message: toUserFacingError(error, fallback), retryable: true };
}

const TRANSFER_ERROR_KEYS: Record<string, string> = {
  CLUSTER_SOURCE_FILE_UNAVAILABLE: "files.transfer.error.clusterSourceUnavailable",
  CLUSTER_TARGET_DIR_UNAVAILABLE: "files.transfer.error.clusterTargetDirUnavailable",
  CLUSTER_TARGET_DIR_NOT_WRITABLE: "files.transfer.error.clusterTargetDirNotWritable",
  CLUSTER_TRANSFER_PREFLIGHT_UNAVAILABLE:
    "files.transfer.error.clusterTransferPreflightUnavailable",
  INVALID_FILE_REFERENCE_KIND: "files.transfer.error.invalidFileReferenceKind",
  NETDRIVE_SOURCE_FILE_UNAVAILABLE: "files.transfer.error.netdriveSourceUnavailable",
  NETDRIVE_SOURCE_PATH_AMBIGUOUS: "files.transfer.error.invalidFileReferenceKind",
  TRANSFER_INTERRUPTED_BY_SERVER_RESTART: "files.transfers.error.interruptedByServerRestart",
  TRANSFER_PATH_OUTSIDE_ALLOWED_ROOT: "files.transfer.error.transferPathOutsideAllowedRoot",
  TRANSFER_ROOT_AUTHORIZATION_REVOKED: "files.transfer.error.rootAuthorizationRevoked",
  TRANSFER_ROOT_AUTHORIZATION_UNAVAILABLE: "files.transfer.error.rootAuthorizationUnavailable",
};

function isRawMissingClusterSourceError(error: string): boolean {
  const lower = error.toLowerCase();
  return (
    lower.includes("enoent") ||
    lower.includes("no such file or directory") ||
    lower.includes("cannot access") ||
    lower.includes("statx")
  );
}

function isRawClusterTargetNotWritableError(error: string): boolean {
  const lower = error.toLowerCase();
  return (
    lower.includes("permission denied") ||
    lower.includes("failed writing body") ||
    lower.includes("curl: (23)") ||
    lower.includes("could not create file") ||
    lower.includes("read-only file system")
  );
}

function transferErrorKey(error: string): string | undefined {
  if (Object.hasOwn(TRANSFER_ERROR_KEYS, error)) return TRANSFER_ERROR_KEYS[error];
  if (isRawClusterTargetNotWritableError(error))
    return "files.transfer.error.clusterTargetDirNotWritable";
  if (isRawMissingClusterSourceError(error)) return "files.transfer.error.clusterSourceUnavailable";
}

export function formatTransferError(error: string, t: (key: string) => string): string {
  return (
    storageFailureMessage(error) ?? t(transferErrorKey(error) ?? "files.transfers.error.generic")
  );
}

export function formatTransferStartError(error: unknown, t: (key: string) => string): string {
  if (!(error instanceof ApiError)) return t("files.transfer.startFailed");
  const reason = apiErrorReason(error);
  const key =
    (reason ? transferErrorKey(reason) : undefined) ??
    transferErrorKey(error.code) ??
    transferErrorKey(error.message);
  return key ? t(key) : toUserFacingError(error, t("files.transfer.startFailed"));
}
