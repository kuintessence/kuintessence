import { ApiError } from "@kuintessence/shared/browser";

const POLICY_KEY = "kq.mobile-management-policy";
const HIGH_RISK_PATHS = [
  /^\/platform\/users(?:\/|$)/,
  /^\/preferences\/global(?:\/|$)/,
  /^\/preferences\/org\/[^/]+\/cost-rates$/,
  /^\/sandbox\/accounts(?:\/|$)/,
  /^\/compute-providers\/(?:provider|operator)\/organizations(?:\/|$)/,
  /^\/interconnect\/(?:provider|operator)\/(?:centers|clusters|links)(?:\/|$)/,
  /^\/admin(?:\/|$)/,
  /^\/agent-registration(?:\/|$)/,
  /^\/agents\/[^/]+\/certs(?:\/|$)/,
  /^\/cp(?:\/|$)/,
  /^\/sandbox\/policies(?:\/|$)/,
  /^\/software(?:\/|$)/,
  /^\/storage\/(?:policies|allocations|quotas)(?:\/|$)/,
];
const APPROVAL_PATHS = [/(?:\/|^)(?:approve|approval|review|requests?)(?:\/|$)/];

export function subscribeMobileManagementPolicy(onChange: () => void): () => void {
  window.addEventListener(POLICY_KEY, onChange);
  return () => window.removeEventListener(POLICY_KEY, onChange);
}

export function setMobileManagementPolicy(enabled: boolean): void {
  try {
    if (sessionStorage.getItem(POLICY_KEY) === (enabled ? "observe-approve" : null)) return;
    if (enabled) sessionStorage.setItem(POLICY_KEY, "observe-approve");
    else sessionStorage.removeItem(POLICY_KEY);
    window.dispatchEvent(new Event(POLICY_KEY));
  } catch {
    // A blocked sessionStorage must not make the capability request fail.
  }
}

// Keep management actions consistent when a narrow phone rotates to landscape.
export const MANAGEMENT_VIEWPORT = "(max-width: 767px), (max-width: 960px) and (max-height: 500px)";

export function isCompactViewport(): boolean {
  return typeof window !== "undefined" && window.matchMedia(MANAGEMENT_VIEWPORT).matches;
}

export function isMobileHighRiskMutationBlocked(path: string): boolean {
  if (!isCompactViewport()) return false;
  try {
    if (sessionStorage.getItem(POLICY_KEY) !== "observe-approve") return false;
  } catch {
    return false;
  }
  if (
    /^\/federation\/(?:agreements|commercial-agreements|market|evidence-cases|case-publications)(?:\/|$)/.test(
      path,
    )
  )
    return true;
  if (APPROVAL_PATHS.some((pattern) => pattern.test(path))) return false;
  return HIGH_RISK_PATHS.some((pattern) => pattern.test(path));
}

export function assertMobileMutationAllowed(path: string): void {
  if (!isMobileHighRiskMutationBlocked(path)) return;
  throw new ApiError(
    403,
    "MOBILE_HIGH_RISK_MUTATION_BLOCKED",
    "This high-risk change is available on desktop only",
  );
}
