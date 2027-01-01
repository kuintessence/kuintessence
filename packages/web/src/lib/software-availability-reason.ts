type Translate = (key: string) => string;

const EXACT_REASON_KEYS: Record<string, string> = {
  "agent control channel is offline": "offline",
  "offline site material closure has not been verified": "offlineMaterialClosure",
  "offline site telemetry is stale or invalid": "offlineTelemetry",
  "asset use permission denied": "usePermission",
  "blocked by provider deny list": "providerDenyList",
  "blocked by usecase deny list": "usecaseDenyList",
  "installable availability was not requested": "installNotRequested",
  "not present in provider allow list while lock is enabled": "providerAllowList",
  "principal lacks install permission": "installPermission",
  "provider policy only allows preinstalled software": "preinstalledOnly",
  "usecase is not allowed by provider usecase policy": "usecasePolicy",
};

export function softwareLicenseReasonKey(code: string) {
  switch (code) {
    case "LICENSE_POLICY_REQUIRED":
      return "licensePolicy";
    case "LICENSE_UNKNOWN_AUTO_INSTALL_DENIED":
      return "licenseAutoInstall";
    case "LICENSE_ACCEPTANCE_REQUIRED":
      return "licenseAcceptance";
    case "LICENSE_PROVIDER_ENTITLEMENT_REQUIRED":
      return "licenseProvider";
    case "LICENSE_CONSUMER_ENTITLEMENT_REQUIRED":
      return "licenseConsumer";
    default:
      return null;
  }
}

export function softwareAvailabilityReason(reason: string, t: Translate): string {
  if (Object.hasOwn(EXACT_REASON_KEYS, reason)) {
    return t(`software.availabilityReason.${EXACT_REASON_KEYS[reason]}`);
  }
  if (/^asset lifecycle '.+' blocks scheduling$/.test(reason)) {
    return t("software.availabilityReason.lifecycle");
  }
  // Spack includes a diagnostic after the code. Site runtimes return just the code.
  const licenseCode = /^LICENSE_[A-Z0-9_]+(?=:|$)/.exec(reason)?.[0];
  if (licenseCode) {
    const key = softwareLicenseReasonKey(licenseCode) ?? "license";
    return t(`software.availabilityReason.${key}`);
  }
  if (/^RUNTIME_[A-Z0-9_]+:/.test(reason)) return t("software.availabilityReason.runtime");
  return t("software.availabilityReason.generic");
}

export function softwareAvailabilityReasons(reasons: readonly string[], t: Translate): string[] {
  const labels = reasons.map((reason) => softwareAvailabilityReason(reason, t));
  return [...new Set(labels)];
}
