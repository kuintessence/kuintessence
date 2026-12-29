import { useTranslation } from "react-i18next";

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}
function location(value: unknown) {
  const row = record(value);
  return [text(row.organizationName) || text(row.orgId), text(row.centerName) || text(row.centerId)]
    .filter(Boolean)
    .join(" / ");
}
function resourcePath(value: unknown) {
  const row = record(value);
  const path = [location(row.from), location(row.to)].filter(Boolean).join(" → ") || location(row);
  const name = text(record(row.metadata).name);
  return path ? [path, name].filter(Boolean).join(" / ") : null;
}

/** Use only fields returned by the audit endpoint, including when redaction is active. */
export function AuditResourcePath({ action, diff }: { action?: string; diff: unknown }) {
  const { t } = useTranslation();
  if (!action?.startsWith("interconnect.")) return null;
  const before = resourcePath(record(diff).before);
  const after = resourcePath(record(diff).after);
  if (!before && !after) return null;
  return (
    <div className="my-2 space-y-1 text-sm font-normal [overflow-wrap:anywhere]">
      {before && before !== after && (
        <p>
          <span className="text-muted-foreground">{t("logViewer.previousPath")}</span> {before}
        </p>
      )}
      {after && (
        <p>
          <span className="text-muted-foreground">{t("logViewer.resourcePath")}</span> {after}
        </p>
      )}
    </div>
  );
}
