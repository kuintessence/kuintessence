import type { TFunction } from "i18next";
import { DatabaseZap, Loader2, RefreshCw, ShieldAlert, Trash2 } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useActiveOrganizationId } from "../../lib/active-organization";
import { ApiError, api } from "../../lib/api-client";
import { getAuthState, subscribeAuthState } from "../../lib/auth";
import { useMobileMutationBlocked } from "../../lib/use-mobile-mutation-blocked";
import { toUserFacingError } from "../../lib/user-facing-error";
import { FunctionMaps } from "../function-maps/FunctionMaps";
import { authorizationRuntime } from "../function-maps/runtime";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Textarea } from "../ui/input";
import { PageHeader } from "../ui/page";
import { PaginationControls } from "../ui/pagination-controls";
import { RefreshButton } from "../ui/refresh-button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { UnsavedChangesDialog } from "../ui/unsaved-changes-dialog";
import { OrganizationMembershipPanel } from "./OrganizationMembershipPanel";

interface AuthzHealth {
  mode: "off" | "shadow" | "enforce";
  configured: boolean;
  healthy: boolean;
  schemaWritten: boolean;
  schemaMatches: boolean;
  error: string | null;
  rawTupleAdminEnabled: boolean;
  outbox: { pending: number; processing: number; dead: number };
}

interface AuthzReadiness {
  mode: "off" | "shadow" | "enforce";
  healthy: boolean;
  schemaWritten: boolean;
  schemaMatches: boolean;
  outbox: { pending: number; processing: number; dead: number };
  shadowDiffs: number;
  enforceReady: boolean;
  blockers: string[];
  externalSmokeRequired: boolean;
}

interface AuthzDiff {
  id: string;
  actorEmail: string | null;
  resourceType: string;
  resourceId: string;
  permission: string;
  localAllowed: boolean;
  spiceAllowed: boolean;
  spiceError: string | null;
  createdAt: string;
}

interface AuthzOutboxRow {
  id: string;
  operation: string;
  resourceType: string;
  resourceId: string;
  relation: string;
  subjectType: string;
  subjectId: string;
  status: string;
  attempts: number;
  lastError: string | null;
  createdAt: string;
}

interface AuthzRebuildResult {
  tupleCount: number;
  purgedResourceTypes: string[];
  counts: Record<string, number>;
}

const RAW_CONFIRM = "I understand this bypasses Server business constraints";
const INITIAL_RAW_TUPLE = JSON.stringify(
  {
    operation: "create",
    resource: { type: "organization", id: "" },
    relation: "viewer",
    subject: { type: "user", id: "" },
    confirm: RAW_CONFIRM,
  },
  null,
  2,
);
const SHADOW_DIFF_CLEAR_CONFIRM = "I reviewed and accept clearing authorization shadow diffs";

export function canProcessAuthzOutbox(
  readiness: Pick<AuthzReadiness, "outbox"> | null | undefined,
): boolean {
  return (readiness?.outbox.pending ?? 0) > 0 || (readiness?.outbox.processing ?? 0) > 0;
}

function friendlyAuthzBlocker(blocker: string, t: TFunction): string {
  if (blocker === "AUTHZ_MODE is off") return t("adminAccess.modeOff");
  if (blocker === "SpiceDB client is not configured") return t("adminAccess.notConfigured");
  if (blocker === "SpiceDB schema has not been written by this Server") {
    return t("adminAccess.schemaMissing");
  }
  if (blocker === "SpiceDB schema differs from AUTHZ_SCHEMA_PATH") {
    return t("adminAccess.schemaMismatch");
  }
  const pending = blocker.match(/^(\d+) authz outbox rows are pending$/);
  if (pending?.[1]) return t("adminAccess.pendingChanges", { total: pending[1] });
  const processing = blocker.match(/^(\d+) authz outbox rows are still processing$/);
  if (processing?.[1]) return t("adminAccess.processingChanges", { total: processing[1] });
  const dead = blocker.match(/^(\d+) authz outbox rows are dead-lettered$/);
  if (dead?.[1]) return t("adminAccess.deadChanges", { total: dead[1] });
  const diffs = blocker.match(/^(\d+) shadow authorization diffs remain$/);
  if (diffs?.[1]) return t("adminAccess.remainingDiffs", { total: diffs[1] });
  return t("adminAccess.healthFailed");
}

interface AuthzPanelProps {
  focusSync?: boolean;
  showBreakGlass?: boolean;
  alert?: "dead" | "diffs";
}
const PAGE_SIZE = 20;

export function AuthzAdminPanel(props: AuthzPanelProps) {
  const organizationId = useActiveOrganizationId();
  const revision = useSyncExternalStore(
    subscribeAuthState,
    () => getAuthState().revision,
    () => null,
  );
  return (
    <ScopedAuthzAdminPanel
      key={`${organizationId}:${revision}:${props.alert ?? "all"}`}
      {...props}
    />
  );
}
function ScopedAuthzAdminPanel({
  showBreakGlass = false,
  alert,
  focusSync = false,
}: AuthzPanelProps) {
  const [offset, setOffset] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const { t } = useTranslation();
  const mobileReadOnly = useMobileMutationBlocked("/admin/authz");
  const [health, setHealth] = useState<AuthzHealth | null>(null);
  const [readiness, setReadiness] = useState<AuthzReadiness | null>(null);
  const [diffs, setDiffs] = useState<AuthzDiff[]>([]);
  const [outbox, setOutbox] = useState<AuthzOutboxRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadForbidden, setLoadForbidden] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [rebuilding, setRebuilding] = useState(false);
  const [clearingDiffs, setClearingDiffs] = useState(false);
  const [processingOutbox, setProcessingOutbox] = useState(false);
  const [rawTuple, setRawTuple] = useState(INITIAL_RAW_TUPLE);
  const [savedTuple, setSavedTuple] = useState(INITIAL_RAW_TUPLE);
  const [writingTuple, setWritingTuple] = useState(false);

  const request = useRef<AbortController | null>(null);
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    try {
      const page = alert ? `limit=${PAGE_SIZE + 1}&offset=${offset}` : `limit=${PAGE_SIZE}`;
      const [healthRes, readinessRes, diffRes, outboxRes] = await Promise.all([
        alert
          ? null
          : api.get<{ success: true; data: AuthzHealth }>(
              "/admin/authz/health",
              undefined,
              controller.signal,
            ),
        alert
          ? null
          : api.get<{ success: true; data: AuthzReadiness }>(
              "/admin/authz/readiness",
              undefined,
              controller.signal,
            ),
        alert === "dead"
          ? null
          : api.get<{ success: true; data: AuthzDiff[] }>(
              `/admin/authz/shadow-diffs?${page}`,
              undefined,
              controller.signal,
            ),
        alert === "diffs"
          ? null
          : api.get<{ success: true; data: AuthzOutboxRow[] }>(
              `/admin/authz/outbox?${page}${alert === "dead" ? "&status=dead" : ""}`,
              undefined,
              controller.signal,
            ),
      ]);
      if (controller.signal.aborted) return;
      const rows = diffRes?.data ?? outboxRes?.data;
      if (alert && offset > 0 && !rows?.length) {
        setOffset(offset - PAGE_SIZE);
        return;
      }
      setFetchedAt(new Date().toISOString());
      setHealth(healthRes?.data ?? null);
      setReadiness(readinessRes?.data ?? null);
      setDiffs(diffRes?.data ?? []);
      setOutbox(outboxRes?.data ?? []);
      setLoadForbidden(false);
      setLoadError(null);
    } catch (err) {
      if (controller.signal.aborted) return;
      const message = toUserFacingError(err, t("adminAccess.refreshFailed"));
      setFetchedAt(null);
      setHealth(null);
      setReadiness(null);
      setDiffs([]);
      setOutbox([]);
      setLoadForbidden(err instanceof ApiError && (err.status === 401 || err.status === 403));
      setLoadError(message);
      toast.error(message);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [t, alert, offset]);

  useEffect(() => {
    void refresh();
    return () => request.current?.abort();
  }, [refresh]);

  const alertPane = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!alert) return;
    const frame = requestAnimationFrame(() => {
      if (document.activeElement === document.body)
        alertPane.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [alert]);

  // Wait for the queue to mount. Manual refreshes must not steal focus.
  const focusedSync = useRef(false);
  useEffect(() => {
    if (!focusSync) {
      focusedSync.current = false;
      return;
    }
    if (loading || focusedSync.current) return;
    let frame: number;
    let destination: HTMLElement | undefined;
    function reveal() {
      const target = document.getElementById(
        loadError ? "authz-service-title" : "authz-sync-title",
      );
      if (!target) return;
      const details = target.closest("details");
      if (details) details.open = true;
      // Start at the totals so narrow screens show the queue size as well as its rows.
      const overview = loadError ? null : document.getElementById("authz-queue-totals");
      (overview ?? target).scrollIntoView?.({ block: "start" });
      const focusTarget =
        overview && target.getBoundingClientRect().bottom > window.innerHeight ? overview : target;
      // A full reload can open the panel behind the workspace loading dialog.
      // Let it hand focus back to this destination when the focus trap closes.
      destination = focusTarget;
      destination.dataset.pageFocus = "nearest";
      focusTarget.focus({ preventScroll: true });
      focusedSync.current = !loadError;
    }
    // Let native fragment navigation finish before setting keyboard focus.
    function schedule() {
      frame = window.requestAnimationFrame(reveal);
    }
    if (document.readyState === "complete") schedule();
    else window.addEventListener("load", schedule, { once: true });
    return () => {
      if (destination) delete destination.dataset.pageFocus;
      window.removeEventListener("load", schedule);
      window.cancelAnimationFrame(frame);
    };
  }, [focusSync, loading, loadError]);

  const healthTone = health?.healthy ? "brand" : health?.mode === "off" ? "outline" : "failed";
  const rawTupleParsed = useMemo(() => {
    try {
      return JSON.parse(rawTuple) as unknown;
    } catch {
      return null;
    }
  }, [rawTuple]);

  const tables = (
    <>
      {alert !== "dead" && (
        <SectionTable
          title={alert ? undefined : t("adminAccess.recentDiffs")}
          flowTarget="t01.n4"
          headers={[
            t("adminAccess.resource"),
            t("adminAccess.permission"),
            t("adminAccess.comparison"),
            t("adminAccess.actor"),
          ]}
          action={
            !alert && (
              <Button
                variant="outline"
                size="sm"
                disabled={mobileReadOnly || clearingDiffs || (readiness?.shadowDiffs ?? 0) === 0}
                onClick={async () => {
                  if (!window.confirm(t("adminAccess.clearConfirm"))) return;
                  setClearingDiffs(true);
                  try {
                    const res = await api.post<{ success: true; data: { cleared: number } }>(
                      "/admin/authz/shadow-diffs/clear",
                      { confirm: SHADOW_DIFF_CLEAR_CONFIRM },
                    );
                    toast.success(t("adminAccess.cleared", { total: res.data.cleared }));
                    await refresh();
                  } catch (err) {
                    toast.error(toUserFacingError(err, t("adminAccess.clearFailed")));
                  } finally {
                    setClearingDiffs(false);
                  }
                }}
              >
                {clearingDiffs ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}

                {t("adminAccess.clear")}
              </Button>
            )
          }
          rows={diffs
            .slice(0, PAGE_SIZE)
            .map((row) => [
              `${row.resourceType}:${row.resourceId}`,
              row.permission,
              `${t(row.localAllowed ? "adminAccess.allow" : "adminAccess.deny")} / ${t(row.spiceAllowed ? "adminAccess.allow" : "adminAccess.deny")}`,
              row.spiceError ? t("adminAccess.diffCheckFailed") : (row.actorEmail ?? ""),
            ])}
          empty={t("adminAccess.noDiffs")}
        />
      )}
      {alert !== "diffs" && (
        <SectionTable
          title={alert ? undefined : t("adminAccess.recentSync")}
          titleId="authz-sync-title"
          flowTarget="t01.n2 t01.n5 g12.n2"
          headers={[
            alert ? t("settings.review.operation") : t("adminAccess.syncStatus"),
            t("adminAccess.resourceRelation"),
            t("adminAccess.subject"),
            t("adminAccess.delivery"),
          ]}
          action={
            !alert && (
              <Button
                variant="outline"
                size="sm"
                disabled={mobileReadOnly || processingOutbox || !canProcessAuthzOutbox(readiness)}
                onClick={async () => {
                  setProcessingOutbox(true);
                  try {
                    const res = await api.post<{
                      success: true;
                      data: { processed: number; dead: number };
                    }>("/admin/authz/outbox/process", { batchSize: 100 });
                    toast.success(
                      t("adminAccess.delivered", {
                        total: res.data.processed,
                        failed: res.data.dead,
                      }),
                    );
                    await refresh();
                  } catch (err) {
                    toast.error(toUserFacingError(err, t("adminAccess.deliveryFailed")));
                  } finally {
                    setProcessingOutbox(false);
                  }
                }}
              >
                {processingOutbox ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}

                {t("adminAccess.deliver")}
              </Button>
            )
          }
          rows={outbox.slice(0, PAGE_SIZE).map((row) => [
            alert
              ? t(
                  row.operation === "delete"
                    ? "settings.review.removeGrant"
                    : "settings.review.addGrant",
                )
              : ({
                  pending: t("adminAccess.pending"),
                  processing: t("adminAccess.processing"),
                  dead: t("adminAccess.failed"),
                  succeeded: t("adminAccess.synced"),
                }[row.status] ?? row.status),
            `${row.resourceType}:${row.resourceId}#${row.relation}`,
            `${row.subjectType}:${row.subjectId}`,
            row.status === "dead" ? (
              <Button
                key={row.id}
                disabled={mobileReadOnly || loading || retrying}
                variant="outline"
                size="sm"
                onClick={async () => {
                  setRetrying(true);
                  try {
                    await api.post<{ success: true }>(`/admin/authz/outbox/${row.id}/retry`, {});
                    toast.success(t("adminAccess.requeued"));
                    await refresh();
                  } catch (err) {
                    toast.error(toUserFacingError(err, t("adminAccess.retryFailed")));
                    await refresh();
                  } finally {
                    setRetrying(false);
                  }
                }}
              >
                {t("adminAccess.retry")}
              </Button>
            ) : (
              <span key={row.id}>
                {row.lastError
                  ? t("adminAccess.incomplete")
                  : t("adminAccess.attempts", { total: row.attempts })}
              </span>
            ),
          ])}
          empty={t(alert === "dead" ? "adminAccess.noDeadLetters" : "adminAccess.noOutbox")}
        />
      )}
    </>
  );
  if (alert) {
    const hasMore = (alert === "dead" ? outbox : diffs).length > PAGE_SIZE;
    return (
      <div ref={alertPane} tabIndex={-1} className="space-y-4" data-testid="authz-alerts">
        <PageHeader
          title={t(
            alert === "dead"
              ? "settings.operations.attention.alerts.authzDeadLetters"
              : "settings.operations.attention.alerts.authzDiffs",
          )}
          subtitle={mobileReadOnly ? t("settings.desktopManage") : undefined}
          actions={<RefreshButton onClick={refresh} disabled={loading || retrying} />}
        />
        {alert === "dead" && (
          <p className="text-sm text-muted-foreground">
            {t("adminAccess.deadLettersScope")}{" "}
            <a className="underline underline-offset-4" href="/settings#security/authz/sync">
              {t("adminAccess.inspectSync")}
            </a>
          </p>
        )}
        {loading ? (
          <p role="status">{t("common.loading")}</p>
        ) : loadError ? (
          <p role="alert" className="text-status-failed">
            {loadError}
          </p>
        ) : (
          tables
        )}
        {(offset > 0 || hasMore) && (
          <PaginationControls
            previous={{
              disabled: loading || retrying || offset === 0,
              onClick: () => setOffset(offset - PAGE_SIZE),
            }}
            next={{
              disabled: loading || retrying || !hasMore,
              onClick: () => setOffset(offset + PAGE_SIZE),
            }}
          >
            {offset / PAGE_SIZE + 1}
          </PaginationControls>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <OrganizationMembershipPanel />
      <UnsavedChangesDialog
        title={t("adminAccess.rawTitle")}
        changed={() => writingTuple || (showBreakGlass && rawTuple !== savedTuple)}
        saving={writingTuple}
      />
      <section
        aria-labelledby="authz-service-title"
        className="space-y-4 border-t border-border pt-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
            <h2
              id="authz-service-title"
              data-flow-target="t01.n3 g12.n3"
              tabIndex={-1}
              className="kq-section-title text-base font-semibold"
            >
              {t("adminAccess.serviceTitle")}
            </h2>
            <FunctionMaps
              section
              ids={["T01"]}
              runtime={{
                ...authorizationRuntime({
                  health,
                  readiness,
                  state: loading
                    ? "loading"
                    : loadError
                      ? loadForbidden
                        ? "forbidden"
                        : "error"
                      : health && readiness
                        ? "ready"
                        : "no-data",
                  fetchedAt,
                }),
                refresh: () => void refresh(),
                refreshing: loading,
              }}
              // Keep the current organization and host when opened from Operations.
              onOpen={() => true}
            />
          </div>
          <RefreshButton
            variant="outline"
            onClick={refresh}
            disabled={loading}
            label={t("adminAccess.refresh")}
          >
            {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
          </RefreshButton>
        </div>
        {loading && !health ? (
          <p role="status">{t("common.loading")}</p>
        ) : loadError ? (
          <p role="alert" className="text-sm text-status-failed" data-testid="authz-refresh-error">
            {loadError}
          </p>
        ) : (
          <>
            {health?.error ? (
              <p role="alert" className="text-sm text-status-failed">
                {t("adminAccess.unavailable")}
              </p>
            ) : null}
            <div className="grid grid-cols-2 gap-4 rounded-lg bg-muted/50 p-4 lg:grid-cols-4">
              <Metric
                label={t("adminAccess.mode")}
                value={
                  health
                    ? t(
                        {
                          off: "adminAccess.off",
                          shadow: "adminAccess.shadow",
                          enforce: "adminAccess.enforced",
                        }[health.mode],
                      )
                    : t("adminAccess.unknown")
                }
                badge={healthTone}
              />
              <Metric
                label={t("adminAccess.health")}
                value={
                  health
                    ? health.healthy
                      ? t("adminAccess.healthy")
                      : t("adminAccess.unhealthy")
                    : t("adminAccess.unknown")
                }
                badge={healthTone}
              />
              <Metric
                label={t("adminAccess.schema")}
                value={
                  health === null
                    ? t("adminAccess.unknown")
                    : health.schemaWritten
                      ? health.schemaMatches
                        ? t("adminAccess.loaded")
                        : t("adminAccess.mismatch")
                      : t("adminAccess.notLoaded")
                }
                badge={health?.schemaWritten && health.schemaMatches ? "brand" : "failed"}
              />
              <Metric
                label={t("adminAccess.enforce")}
                value={
                  readiness
                    ? readiness.enforceReady
                      ? t("adminAccess.ready")
                      : t("adminAccess.notReady")
                    : t("adminAccess.unknown")
                }
                badge={readiness?.enforceReady ? "brand" : "failed"}
              />
              <section
                id="authz-queue-totals"
                tabIndex={-1}
                aria-label={t("adminAccess.recentSync")}
                className="col-span-full grid scroll-mt-4 grid-cols-2 gap-4 lg:grid-cols-4"
              >
                <Metric
                  label={t("adminAccess.diffs")}
                  value={readiness ? String(readiness.shadowDiffs) : t("adminAccess.unknown")}
                />
                <Metric
                  label={t("adminAccess.pending")}
                  value={readiness ? String(readiness.outbox.pending) : t("adminAccess.unknown")}
                />
                <Metric
                  label={t("adminAccess.processing")}
                  value={readiness ? String(readiness.outbox.processing) : t("adminAccess.unknown")}
                />
                <Metric
                  label={t("adminAccess.failed")}
                  value={readiness ? String(readiness.outbox.dead) : t("adminAccess.unknown")}
                />
              </section>
            </div>
            {readiness?.blockers.length ? (
              <div className="space-y-2 text-sm">
                <div className="flex items-center gap-2 font-medium text-status-failed">
                  <ShieldAlert className="size-4 shrink-0" aria-hidden />
                  {t("adminAccess.conditions")}
                </div>
                <ul className="list-disc space-y-1 pl-6">
                  {readiness.blockers.map((blocker) => (
                    <li key={blocker}>{friendlyAuthzBlocker(blocker, t)}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {readiness?.externalSmokeRequired ? (
              <p className="text-sm text-muted-foreground">{t("adminAccess.verifyEnforcement")}</p>
            ) : null}
            <details className="border-y border-border" id="authz-existing-controls">
              <summary className="cursor-pointer py-3 text-sm font-medium">
                {t("adminAccess.advancedTitle")}
              </summary>
              <div data-testid="authz-admin-panel" className="space-y-5 pb-4">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={mobileReadOnly || rebuilding}
                  onClick={async () => {
                    setRebuilding(true);
                    try {
                      const res = await api.post<{ success: true; data: AuthzRebuildResult }>(
                        "/admin/authz/rebuild",
                        {},
                      );
                      toast.success(
                        t("adminAccess.rebuilt", {
                          types: res.data.purgedResourceTypes.length,
                          total: res.data.tupleCount,
                        }),
                      );
                      await refresh();
                    } catch (err) {
                      toast.error(toUserFacingError(err, t("adminAccess.rebuildFailed")));
                    } finally {
                      setRebuilding(false);
                    }
                  }}
                >
                  {rebuilding ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}

                  {t("adminAccess.rebuild")}
                </Button>

                <div>
                  {showBreakGlass ? (
                    <div className="space-y-3" data-testid="authz-raw-tuple-break-glass">
                      <h3 className="text-sm font-medium">{t("adminAccess.rawTitle")}</h3>
                      <Textarea
                        aria-label={t("adminAccess.rawLabel")}
                        className="min-h-40 w-full font-mono text-xs"
                        value={rawTuple}
                        disabled={mobileReadOnly || writingTuple}
                        onChange={(event) => setRawTuple(event.target.value)}
                      />
                      <Button
                        variant="destructive"
                        disabled={
                          mobileReadOnly ||
                          writingTuple ||
                          !health?.rawTupleAdminEnabled ||
                          rawTupleParsed == null
                        }
                        onClick={async () => {
                          setWritingTuple(true);
                          try {
                            await api.post<{ success: true }>(
                              "/admin/authz/raw-tuples",
                              rawTupleParsed,
                            );
                            setSavedTuple(rawTuple);
                            toast.success(t("adminAccess.queued"));
                            await refresh();
                          } catch (err) {
                            toast.error(toUserFacingError(err, t("adminAccess.writeFailed")));
                          } finally {
                            setWritingTuple(false);
                          }
                        }}
                      >
                        <DatabaseZap className="h-3.5 w-3.5" />

                        {t("adminAccess.write")}
                      </Button>
                    </div>
                  ) : null}
                </div>

                <div className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-2">{tables}</div>
              </div>
            </details>
          </>
        )}
      </section>
    </div>
  );
}

function Metric({
  label,
  value,
  badge = "outline",
}: {
  label: string;
  value: string;
  badge?: "brand" | "outline" | "failed";
}) {
  return (
    <div className="flex min-w-0 flex-col items-start justify-between gap-1.5">
      <div className="text-sm text-muted-foreground">{label}</div>
      <Badge variant={badge} className="tabular-nums">
        {value}
      </Badge>
    </div>
  );
}

function SectionTable({
  title,
  titleId,
  flowTarget,
  headers,
  action,
  rows,
  empty,
}: {
  title?: string;
  titleId?: string;
  flowTarget: string;
  headers: string[];
  action?: ReactNode;
  rows: ReactNode[][];
  empty: string;
}) {
  return (
    <div className="min-w-0 space-y-2">
      {title && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id={titleId} data-flow-target={flowTarget} tabIndex={-1} className="font-semibold">
            {title}
          </h3>
          {action}
        </div>
      )}
      <SimpleTable headers={headers} rows={rows} empty={empty} />
    </div>
  );
}

function SimpleTable({
  headers,
  rows,
  empty,
}: {
  headers: string[];
  rows: ReactNode[][];
  empty: string;
}) {
  if (rows.length === 0)
    return (
      <p role="status" className="py-2 text-sm text-muted-foreground">
        {empty}
      </p>
    );
  const cellKeys = ["primary", "secondary", "tertiary", "quaternary"] as const;
  return (
    <div className="@container max-h-[28rem] overflow-auto scroll-pt-12">
      <Table className="w-full table-fixed text-left text-xs @max-lg:block">
        <TableHeader className="sticky top-0 z-10 border-b bg-card @max-lg:sr-only">
          <TableRow>
            {headers.map((label) => (
              <TableHead key={label} className="p-3 font-medium">
                {label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody className="@max-lg:block">
          {rows.map((row) => {
            const rowKey = row.map((cell) => (typeof cell === "string" ? cell : "node")).join("|");
            return (
              <TableRow
                key={rowKey}
                className="border-b last:border-b-0 @max-lg:grid @max-lg:gap-2 @max-lg:py-3"
              >
                {row.map((cell, index) => (
                  <TableCell
                    key={cellKeys[index] ?? index}
                    data-label={headers[index]}
                    className="break-words p-3 align-top [overflow-wrap:anywhere] @max-lg:grid @max-lg:grid-cols-[minmax(5rem,30%)_minmax(0,1fr)] @max-lg:gap-2 @max-lg:justify-items-start @max-lg:p-0 @max-lg:before:text-muted-foreground @max-lg:before:content-[attr(data-label)]"
                  >
                    {cell || "—"}
                  </TableCell>
                ))}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
