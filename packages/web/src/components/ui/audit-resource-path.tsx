import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { fmtBytes } from "../files/path-picker-utils";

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

interface AuditRecord {
  id?: string;
  action?: string;
  target?: string;
  diff?: unknown;
}

/** Use only fields returned by the audit endpoint, including when redaction is active. */
export function AuditDetails({ entry }: { entry: AuditRecord }) {
  const { t } = useTranslation();
  const { action = "", diff } = entry;
  const before = record(record(diff).before);
  const after = record(record(diff).after);
  const fields: [string, string | null | undefined][] = [];

  if (action.startsWith("interconnect.")) {
    const previousPath = resourcePath(before);
    const nextPath = resourcePath(after);
    if (previousPath !== nextPath) fields.push(["logViewer.previousPath", previousPath]);
    fields.push(["logViewer.resourcePath", nextPath]);
  }
  if (action.startsWith("software.")) {
    const access = action.startsWith("software.access_request.");
    const fork = record(after.fork);
    const source = action === "software.asset.fork_official" ? record(after.source) : after;
    const asset = access ? record(after.asset) : source;
    fields.push(["logViewer.version", text(asset.version) || text(before.version)]);
    if (access) {
      fields.push(["logViewer.requestId", text(after.requestId) || text(after.id)]);
      if (after.capability) {
        fields.push([
          "logViewer.permission",
          t(`software.access.capability.${text(after.capability)}`, { defaultValue: "" }),
        ]);
      }
    }
    const statusKey = access ? "software.access.status" : "software.governance.lifecycle";
    const previous = text(access ? before.status : before.lifecycle);
    const current = text(access ? after.status : source.lifecycle);
    if (previous && previous !== current) {
      fields.push(["logViewer.before", t(`${statusKey}.${previous}`, { defaultValue: "" })]);
    }
    if (current) {
      fields.push(["logViewer.after", t(`${statusKey}.${current}`, { defaultValue: "" })]);
    }
    fields.push([
      "logViewer.fork",
      [text(fork.name), text(fork.version), text(fork.id)].filter(Boolean).join(" · "),
    ]);
  }
  if (action.startsWith("ssh.")) {
    fields.push(["settings.sshRec.sessionId", text(after.sessionId)]);
  }
  const size = after.sizeBytes ?? after.size ?? before.size;
  if (typeof size === "number" && (action.startsWith("netdrive.") || action.startsWith("ssh."))) {
    fields.push(["logViewer.size", fmtBytes(size)]);
  }
  fields.push(
    ["logViewer.target", entry.target],
    ["cp.audit.eventId", entry.id],
    ["logViewer.actionCode", action],
  );
  return (
    <dl className="my-2 grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs font-normal">
      {fields.map(([label, value]) =>
        value ? (
          <Fragment key={label}>
            <dt className="text-muted-foreground">{t(label)}</dt>
            <dd className="select-all [overflow-wrap:anywhere]">{value}</dd>
          </Fragment>
        ) : null,
      )}
    </dl>
  );
}

const SENSITIVE_FIELD =
  /secret|token|password|credential|private.?key|api.?key|access.?key|authorization|bearer|passphrase|pem/i;
const INTERNAL_DIAGNOSTIC_FIELD =
  /^(?:error|errors|errorMessage|message|stack|stackTrace|stderr|stdout|statusText|diagnosticMessage|exception|traceback)$/i;

function sanitizeAuditValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeAuditValue(item));
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, nested]) => [
      key,
      SENSITIVE_FIELD.test(key)
        ? "[redacted]"
        : INTERNAL_DIAGNOSTIC_FIELD.test(key)
          ? "[internal details hidden]"
          : sanitizeAuditValue(nested),
    ]),
  );
}

export function auditDiffText(diff: unknown): string {
  return JSON.stringify(sanitizeAuditValue(diff ?? {}), null, 2);
}
