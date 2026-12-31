import { ApiError } from "@kuintessence/shared/browser";

// A later denial cannot rule out an earlier write. Only use this to classify the current attempt.
export function isGovernanceRejection(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if (error.status === 400)
    return error.code === "INVALID_MESSAGE" || error.code === "VALIDATION_ERROR";
  if (error.status === 403) return error.code === "POLICY_DENIED" || error.code === "FORBIDDEN";
  // OPERATION_CONFLICT may refer to an existing signed record.
  return (
    error.status === 409 &&
    [
      "UNTRUSTED_IDENTITY",
      "AUTHORIZATION_EXPIRED",
      "AGREEMENT_UNAVAILABLE",
      "ASSET_UNAVAILABLE",
    ].includes(error.code)
  );
}

export function federationReadFailed(query: {
  isError: boolean;
  error: unknown;
  data: unknown;
}): boolean {
  if (!query.isError) return false;
  if (query.data === undefined) return true;
  // Authorization, scope and schema failures must never retain a previously readable view.
  return !(
    query.error instanceof TypeError ||
    (query.error instanceof ApiError && query.error.status >= 500)
  );
}
