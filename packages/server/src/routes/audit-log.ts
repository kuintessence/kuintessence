import { auditLog, type PgDb, users } from "@kuintessence/db";
import { type AuditSearchFields, auditSubjectGroups } from "@kuintessence/shared";
import { and, count, desc, eq, gte, ilike, inArray, lt, lte, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { requireAuditReadPermission } from "../authz/audit-read-guard";
import { requirePlatformPermission } from "../authz/platform-guard";
import type { AuthzService } from "../authz/service";
import { makeAliasRecorder } from "../desensitize/alias-recorder";
import { loadDesensitizeConfig } from "../desensitize/config-loader";
import { type DesensitizeConfig, decideAction } from "../desensitize/decision";
import { applyDesensitizationToBody } from "../middleware/desensitize";
import type { BoundPrincipal } from "../middleware/principal-binder";
import { compactJobIdPattern } from "../services/job-search";
import { AuditLogQuerySchema, auditSearchPattern } from "./audit-log-query";

export interface AuditLogRouteOptions {
  /** Stable salt used by the `alias` action. Default: "kq-audit-v1". */
  aliasSalt?: string;
  authz?: AuthzService;
}

// Mirror the response walker, including every ancestor. Searching a masked
// value, even when it only changes the total count, would disclose it.
function searchableFields(config: DesensitizeConfig): AuditSearchFields {
  const visible = (fieldPath: string) => decideAction(config, { fieldPath }) === "passthrough";
  function allowed(field: string) {
    if (!visible("entries")) return false;
    const keys = field.split(".");
    return keys.every((_, index) => {
      const prefix = keys.slice(0, index + 1).join(".");
      return visible(prefix) && visible(`entries.${prefix}`);
    });
  }
  const action = allowed("action");
  const target = allowed("target");
  return {
    action,
    actor: allowed("actor"),
    target,
    createdAt: allowed("createdAt"),
    subject:
      action &&
      target &&
      auditSubjectGroups.every((group) => group.paths.every((path) => allowed(`diff.${path}`))),
  };
}

function matchDisplayedSubject(value: string) {
  return or(
    ...auditSubjectGroups.map(({ actions, paths, separator }) => {
      const names = paths.map((path) => {
        const keys = sql`string_to_array(${path}, '.')`;
        return sql`case when jsonb_typeof(${auditLog.diff} #> ${keys}) = 'string'
        then nullif(${auditLog.diff} #>> ${keys}, '') end`;
      });
      const displayed = separator
        ? sql`concat_ws(${separator}::text, ${sql.join(names, sql`, `)})`
        : sql`coalesce(${sql.join(names, sql`, `)})`;
      return and(inArray(auditLog.action, actions), ilike(displayed, auditSearchPattern(value)));
    }),
  );
}

function matchAuditTarget(target: string, canReadAction: boolean) {
  const direct = eq(auditLog.target, target);
  // Log access uses job:<id>, while submission and cancellation store a bare ID.
  // Only link these specific actions, and only when both fields are visible.
  const jobId = /^(?:job:)?([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i.exec(target)?.[1];
  if (!canReadAction || !jobId) return direct;
  const related = target.toLowerCase().startsWith("job:")
    ? and(
        inArray(auditLog.action, [
          "job.create",
          "job.submit",
          "job.cancel",
          "federation.job.submit",
        ]),
        eq(auditLog.target, jobId.toLowerCase()),
      )
    : and(eq(auditLog.action, "job.logs.read"), eq(auditLog.target, `job:${jobId}`));
  return or(direct, related);
}

export function createAuditLogRoutes(db: PgDb, opts: AuditLogRouteOptions = {}) {
  const r = new Hono();
  const aliasSalt = opts.aliasSalt ?? "kq-audit-v1";
  const recordAlias = makeAliasRecorder(db);

  r.get("/audit-log", async (c) => {
    const user = c.get("user");
    const principal = c.get("principal" as never) as BoundPrincipal | undefined;
    await requireAuditReadPermission(c, opts.authz, "audit_read", "audit-log");
    const q = AuditLogQuerySchema.parse(c.req.query());
    const config = await loadDesensitizeConfig(db);
    const searchable = searchableFields(config);
    // An audit reader does not automatically have directory access. Do not
    // join or search current identities when desensitization is enabled.
    const showDirectory =
      !config.globalEnabled &&
      searchable.actor &&
      !!principal?.userId &&
      ["operator", "platform_admin", "super_admin"].includes(principal.role) &&
      (await requirePlatformPermission(c, opts.authz, "operate", "platform-users").then(
        () => true,
        () => false,
      ));
    const match = (field: "action" | "actor" | "target", value: string) => {
      if (!searchable[field]) return sql`false`;
      const pattern = auditSearchPattern(value);
      const direct = ilike(auditLog[field], pattern);
      if (field === "target") {
        const compact = compactJobIdPattern(value);
        if (compact && searchable.action) {
          return or(
            direct,
            ilike(auditLog.target, compact),
            ilike(auditLog.target, `job:${compact}`),
          );
        }
        if (value.toLowerCase().startsWith("job:")) {
          return or(direct, matchAuditTarget(value, searchable.action));
        }
      }
      if (!showDirectory || field !== "actor") return direct;
      const matches = db
        .select({ id: sql<string>`${users.id}::text` })
        .from(users)
        .where(ilike(users.email, pattern));
      return or(direct, inArray(auditLog.actor, matches));
    };
    const filter = and(
      q.search
        ? or(
            match("action", q.search),
            match("actor", q.search),
            match("target", q.search),
            searchable.action && q.searchActions
              ? inArray(auditLog.action, q.searchActions)
              : undefined,
            searchable.subject ? matchDisplayedSubject(q.search) : undefined,
          )
        : undefined,
      q.sameAction
        ? searchable.action
          ? eq(auditLog.action, q.sameAction)
          : sql`false`
        : undefined,
      q.sameTarget
        ? searchable.target
          ? matchAuditTarget(q.sameTarget, searchable.action)
          : sql`false`
        : undefined,
      q.action ? match("action", q.action) : undefined,
      q.actor ? match("actor", q.actor) : undefined,
      q.target ? match("target", q.target) : undefined,
      !searchable.createdAt && (q.from || q.to || q.toExclusive) ? sql`false` : undefined,
      searchable.createdAt && q.from ? gte(auditLog.createdAt, new Date(q.from)) : undefined,
      searchable.createdAt && q.to ? lte(auditLog.createdAt, new Date(q.to)) : undefined,
      searchable.createdAt && q.toExclusive
        ? lt(auditLog.createdAt, new Date(q.toExclusive))
        : undefined,
    );
    const { list, total } = await db.transaction(
      async (tx) => {
        const list = await tx
          .select()
          .from(auditLog)
          .where(filter)
          .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
          .limit(q.limit)
          .offset(q.offset);
        const [totals] = await tx.select({ total: count() }).from(auditLog).where(filter);
        const total = totals?.total ?? 0;
        if (!showDirectory || !list.length) return { list, total };
        const accounts = await tx
          .select({ id: users.id, email: users.email })
          .from(users)
          .where(
            inArray(
              sql<string>`${users.id}::text`,
              list.map((entry) => entry.actor),
            ),
          );
        const emails = new Map(accounts.map((user) => [user.id, user.email]));
        return {
          list: list.map((entry) => ({ ...entry, actorEmail: emails.get(entry.actor) })),
          total,
        };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );

    // apply desensitization. Compliance-driven default: when global
    // switch is OFF the body comes back unchanged (no behavioral regression).
    // When ON, operators can redact actor / diff (or any future field) via
    // rows in `desensitize_config`.
    const body = await applyDesensitizationToBody(
      config,
      { entries: list, total, limit: q.limit, offset: q.offset },
      {
        resourceType: "audit-log-entry",
        viewerRole: auditLogViewerRole(user, principal),
        viewerOrgId: null,
        resourceOwnerId: null,
        aliasSalt,
        recordAlias,
      },
    );
    return c.json({ ...body, searchable });
  });

  return r;
}

export function auditLogViewerRole(
  _user: { role: string },
  principal: Pick<BoundPrincipal, "role"> | undefined,
): string {
  return principal?.role ?? "guest";
}
