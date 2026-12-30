import { useTranslation } from "react-i18next";

export function FederationFailure({ code }: { code?: string | null }) {
  const { t } = useTranslation();
  if (!code) return null;
  const message =
    code === "DELIVERY_UNAVAILABLE"
      ? "federation.deliveryUnavailable"
      : code === "UNTRUSTED_IDENTITY"
        ? "federation.untrustedIdentity"
        : "federation.operationIncomplete";
  return (
    <span className="break-words">
      {t(message)} <code className="break-all">{code}</code>
    </span>
  );
}
