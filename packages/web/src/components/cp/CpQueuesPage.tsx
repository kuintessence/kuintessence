import type {
  QueueInventoryAdminView,
  QueueInventoryFactView,
  QueueInventoryStatus,
  QueueRegistryCreate,
  QueueRegistryUpdate,
  QueueRegistryView,
  QueueTargetMode,
  SchedulerType,
} from "@kuintessence/shared/browser";
import { useQueryClient } from "@tanstack/react-query";
import { CircleAlert, Link2, Loader2, Pencil, Plus, Power, RefreshCw } from "lucide-react";
import {
  createContext,
  type FormEvent,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { queueTargetMode } from "../../lib/queue-selection";
import { useCpAgents } from "../../lib/use-cp-agents";
import {
  useCpQueueContext,
  useCpQueueInventory,
  useCpQueues,
  useCreateCpQueue,
  useUpdateCpQueue,
} from "../../lib/use-cp-queues";
import { useMediaQuery } from "../../lib/use-media-query";
import { useMobileMutationBlocked } from "../../lib/use-mobile-mutation-blocked";
import { useOrganizationName } from "../../lib/use-organization-name";
import { toUserFacingError } from "../../lib/user-facing-error";
import { FunctionMaps } from "../function-maps/FunctionMaps";
import { useFluentAppearance } from "../ThemeProvider";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import type { DataTableCellContext, DataTableColumn } from "../ui/data-table";
import { DataTable } from "../ui/data-table";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { NativeSelect } from "../ui/native-select";
import { PageHeader } from "../ui/page";
import { ResourceSelectField } from "../ui/resource-select-field";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs";

type Translate = ReturnType<typeof useTranslation>["t"];
type QueueView = "managed" | "inventory";

interface QueueFormState {
  queueId: string;
  name: string;
  providerOrgId: string;
  visibleOrgIds: string;
  agentId: string;
  schedulerType: SchedulerType | null;
  targetMode: QueueTargetMode;
  queueName: string;
  qos: string;
  enabled: boolean;
  policyTags: string;
}

interface InventoryManageIntent {
  agentId: string;
  inventory: QueueInventoryAdminView;
  fact: QueueInventoryFactView;
}

function newQueueForm(providerOrgId = ""): QueueFormState {
  return {
    queueId: "",
    name: "",
    providerOrgId,
    visibleOrgIds: "",
    agentId: "",
    schedulerType: null,
    targetMode: "named",
    queueName: "",
    qos: "",
    enabled: true,
    policyTags: "",
  };
}

function editQueueForm(queue: QueueRegistryView): QueueFormState {
  return {
    queueId: queue.queueId,
    name: queue.name,
    providerOrgId: queue.providerOrgId,
    visibleOrgIds: queue.visibleOrgIds.join("\n"),
    agentId: queue.agentId,
    schedulerType: queue.schedulerType,
    targetMode: queueTargetMode(queue) ?? "named",
    queueName: queue.queueName ?? "",
    qos: queue.qos ?? "",
    enabled: queue.enabled,
    policyTags: queue.policyTags.join("\n"),
  };
}

function inventoryQueueForm(intent: InventoryManageIntent): QueueFormState {
  const mode: QueueTargetMode = intent.fact.isDefault ? "default" : "named";
  return {
    ...newQueueForm(intent.inventory.providerOrgId ?? ""),
    agentId: intent.agentId,
    schedulerType: intent.inventory.schedulerType,
    targetMode: mode,
    queueName: intent.fact.queueName,
    enabled: intent.inventory.status === "available",
  };
}

function parseList(value: string): string[] {
  return value
    .split(/[\n,，]/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function createPayload(form: QueueFormState, schedulerType: SchedulerType): QueueRegistryCreate {
  const providerOrgId = form.providerOrgId.trim();
  const qos = form.qos.trim();
  return {
    queueId: form.queueId.trim(),
    name: form.name.trim(),
    ...(providerOrgId ? { providerOrgId } : {}),
    visibleOrgIds: parseList(form.visibleOrgIds),
    agentId: form.agentId.trim(),
    schedulerType,
    target: { mode: form.targetMode },
    ...(form.targetMode === "named" ? { queueName: form.queueName.trim() } : {}),
    qos: qos ? qos : null,
    enabled: form.enabled,
    policyTags: parseList(form.policyTags),
  };
}

function updatePayload(form: QueueFormState, schedulerType: SchedulerType): QueueRegistryUpdate {
  const qos = form.qos.trim();
  return {
    name: form.name.trim(),
    visibleOrgIds: parseList(form.visibleOrgIds),
    agentId: form.agentId.trim(),
    schedulerType,
    target: { mode: form.targetMode },
    ...(form.targetMode === "named" ? { queueName: form.queueName.trim() } : {}),
    qos: qos ? qos : null,
    enabled: form.enabled,
    policyTags: parseList(form.policyTags),
  };
}

function queueReason(t: Translate, reason: string | null | undefined): string | null {
  if (!reason) return null;
  return t(`cp.queues.reason.${reason}`, { defaultValue: reason });
}

function inventoryStatusLabel(t: Translate, status: QueueInventoryStatus): string {
  return t(`cp.queues.inventoryStatus.${status}`, { defaultValue: status });
}

function inventoryStatusVariant(status: QueueInventoryStatus) {
  if (status === "available") return "succeeded";
  if (status === "stale") return "pending";
  if (status === "unavailable") return "failed";
  return "cancelled";
}

function QueuePolicyTags({ queue }: { queue: QueueRegistryView }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap gap-1">
      {queue.policyTags.length === 0 ? (
        <span className="text-xs text-muted-foreground">{t("cp.queues.noPolicyTags")}</span>
      ) : (
        queue.policyTags.map((tag) => (
          <Badge key={tag} variant="outline">
            {tag}
          </Badge>
        ))
      )}
    </div>
  );
}

function TimeValue({ value, label }: { value: string | null; label: string }) {
  const { t, i18n } = useTranslation();
  if (!value) return <span className="text-muted-foreground">{t("cp.queues.timeUnknown")}</span>;
  const formattedTime = new Date(value).toLocaleString(i18n?.language);
  return (
    <time dateTime={value} title={formattedTime}>
      {label}: {formattedTime}
    </time>
  );
}

function PublicationBadge({ enabled, t }: { enabled: boolean; t: Translate }) {
  return (
    <Badge variant={enabled ? "running" : "cancelled"} className="whitespace-nowrap">
      {enabled ? t("cp.queues.enabled") : t("cp.queues.disabled")}
    </Badge>
  );
}

function ObservationBadge({ queue, t }: { queue: QueueRegistryView; t: Translate }) {
  const availability = queue.availability;
  if (!availability) {
    return <Badge variant="cancelled">{t("cp.queues.inventoryStatus.unknown")}</Badge>;
  }
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      <Badge
        variant={inventoryStatusVariant(availability.state)}
        className="max-w-full whitespace-normal [overflow-wrap:anywhere]"
      >
        {inventoryStatusLabel(t, availability.state)}
      </Badge>
      {queueReason(t, availability.reason) ? (
        <span className="break-words text-xs text-muted-foreground">
          {queueReason(t, availability.reason)}
        </span>
      ) : null}
    </div>
  );
}

interface QueueActions {
  togglingQueueIds: Set<string>;
  onEdit: (queue: QueueRegistryView) => void;
  onToggle: (queue: QueueRegistryView) => void;
}

const QueueActionsContext = createContext<QueueActions | null>(null);

function QueueLink({ queue }: { queue: QueueRegistryView }) {
  const { t } = useTranslation();
  const [fallback, setFallback] = useState("");
  async function copyLink() {
    const url = new URL("/cp/queues", window.location.origin);
    url.searchParams.set("queueId", queue.queueId);
    url.searchParams.set("provider", queue.providerOrgId ?? "unassigned");
    try {
      await navigator.clipboard.writeText(url.href);
      setFallback("");
      toast.success(t("cp.queues.copied"));
    } catch {
      setFallback(url.href);
    }
  }
  return (
    <div>
      <Button
        type="button"
        variant="link"
        size="sm"
        className="h-auto px-0 py-1 text-xs"
        data-testid={`cp-queue-copy-${queue.queueId}`}
        aria-label={t("cp.queues.copyNamed", { name: queue.name })}
        onClick={(event) => {
          event.stopPropagation();
          void copyLink();
        }}
      >
        <Link2 aria-hidden />
        {t("cp.queues.copyLink")}
      </Button>
      {fallback && (
        <Input
          readOnly
          aria-label={t("cp.queues.copyManually")}
          value={fallback}
          onFocus={(event) => event.currentTarget.select()}
          onClick={(event) => event.stopPropagation()}
        />
      )}
    </div>
  );
}

function ManagedQueueTable({
  queues,
  readOnly,
  empty,
  ...actions
}: QueueActions & { readOnly: boolean; queues: QueueRegistryView[]; empty: string }) {
  const { t } = useTranslation();
  const organizationName = useOrganizationName(queues.length > 0);
  const fluent = useFluentAppearance();
  const narrow = useMediaQuery("(max-width: 1391px)");
  const stacked = fluent && narrow;
  const columns = useMemo<DataTableColumn<QueueRegistryView>[]>(
    () => [
      {
        accessorKey: "name",
        header: t("cp.queues.col.queue"),
        size: fluent ? 136 : 220,
        cell: ({ row: { original: queue } }) => (
          <div title={queue.queueId}>
            <div className="font-medium">{queue.name}</div>
            <div className="text-xs text-muted-foreground">
              {organizationName(queue.providerOrgId)}
            </div>
            <QueueLink queue={queue} />
          </div>
        ),
      },
      {
        id: "target",
        accessorFn: (queue) =>
          queueTargetMode(queue) === "default"
            ? t("cp.queues.targetDefault")
            : (queue.queueName ?? t("cp.queues.targetUnknown")),
        header: t("cp.queues.col.target"),
        size: fluent ? 118 : 150,
        cell: ({ row: { original: queue }, getValue }) => (
          <>
            <span className={queueTargetMode(queue) === "named" ? "font-mono" : undefined}>
              {String(getValue())}
            </span>
            {queueTargetMode(queue) === "default" ? (
              <div className="text-xs text-muted-foreground">
                {queue.resolvedQueueName
                  ? t("cp.queues.currentResolution", { queueName: queue.resolvedQueueName })
                  : t("cp.queues.unresolved")}
              </div>
            ) : queue.qos ? (
              <div className="text-xs text-muted-foreground">QoS: {queue.qos}</div>
            ) : null}
          </>
        ),
      },
      {
        accessorKey: "agentId",
        header: t("cp.queues.col.agent"),
        size: fluent ? 126 : 155,
        cell: ({ row: { original: queue } }) => (
          <>
            <div className="font-mono text-xs">{queue.agentId}</div>
            <div className="text-xs text-muted-foreground">{queue.schedulerType}</div>
          </>
        ),
      },
      {
        id: "publication",
        accessorFn: (queue) => Number(queue.enabled),
        header: t("cp.queues.col.publication"),
        size: 120,
        cell: ({ row }) => <PublicationBadge enabled={row.original.enabled} t={t} />,
      },
      {
        id: "observation",
        accessorFn: (queue) => queue.availability?.state ?? "",
        header: t("cp.queues.col.observation"),
        size: fluent ? 128 : 120,
        cell: ({ row }) => <ObservationBadge queue={row.original} t={t} />,
      },
      {
        id: "visibility",
        accessorFn: (queue) =>
          queue.visibleOrgIds.map(organizationName).join(", ") || t("cp.queues.allProviderUsers"),
        cell: ({ row }) =>
          row.original.visibleOrgIds.map(organizationName).join(", ") ||
          t("cp.queues.allProviderUsers"),
        header: t("cp.queues.col.visibility"),
        size: fluent ? 128 : 175,
      },
      {
        id: "policy",
        header: t("cp.queues.col.policy"),
        size: fluent ? 104 : 165,
        cell: ({ row }) => <QueuePolicyTags queue={row.original} />,
      },
      {
        id: "actions",
        header: t("cp.queues.col.actions"),
        size: fluent ? 196 : 208,
        enableResizing: false,
        cell: (context) => <ManagedQueueActions {...context} />,
      },
    ],
    [fluent, organizationName, t],
  );
  return (
    <QueueActionsContext.Provider value={actions}>
      <DataTable
        columns={readOnly ? columns.filter((column) => column.id !== "actions") : columns}
        tableClassName="kq-ops-table kq-queue-table"
        emptyState={<span data-testid="cp-queues-empty">{empty}</span>}
        data={queues}
        getRowId={(queue) => queue.queueId}
        onRowClick={readOnly ? undefined : actions.onEdit}
        rowDataTestId={(queue) => `cp-queue-row-${queue.queueId}`}
        scrollTestId="cp-queues-table-scroll"
        caption={t("cp.queues.managedTableCaption")}
        pinnedEndColumn={stacked ? undefined : "actions"}
        resizable={!stacked}
      />
    </QueueActionsContext.Provider>
  );
}

function ManagedQueueActions({
  row: { original: queue },
}: DataTableCellContext<QueueRegistryView, unknown>) {
  const { t } = useTranslation();
  const actions = useContext(QueueActionsContext);
  if (!actions) return null;
  const { togglingQueueIds, onEdit, onToggle } = actions;
  const busy = togglingQueueIds.has(queue.queueId);
  const enableBlocked =
    !queue.enabled &&
    queueTargetMode(queue) === "named" &&
    queue.availability !== undefined &&
    queue.availability.state !== "available";
  return (
    <div className="flex flex-wrap gap-2 fluent:gap-1">
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="min-h-11 sm:min-h-8"
        onClick={() => onEdit(queue)}
        data-testid={`cp-queue-edit-${queue.queueId}`}
      >
        <Pencil aria-hidden="true" />
        {t("cp.queues.edit")}
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="min-h-11 sm:min-h-8"
        disabled={busy || enableBlocked}
        aria-busy={busy}
        onClick={() => onToggle(queue)}
        data-testid={`cp-queue-toggle-${queue.queueId}`}
        title={enableBlocked ? t("cp.queues.cannotEnableUntilFresh") : undefined}
      >
        {busy ? (
          <Loader2 className="animate-spin" aria-hidden="true" />
        ) : (
          <Power aria-hidden="true" />
        )}
        {t(queue.enabled ? "cp.queues.disable" : "cp.queues.enable")}
      </Button>
    </div>
  );
}

function QueueInventoryAgentSection({
  agent,
  onlyAttention,
  onManage,
}: {
  agent: { id: string; hostname: string };
  onlyAttention: boolean;
  onManage?: (intent: InventoryManageIntent) => void;
}) {
  const { t } = useTranslation();
  const inventoryQuery = useCpQueueInventory(agent.id);
  const inventory = inventoryQuery.data;

  useEffect(() => {
    if (!inventory?.freshUntil || inventory.status !== "available") return;
    const refreshAt = new Date(inventory.freshUntil).getTime();
    const refetchWhenVisible = () => {
      if (document.visibilityState === "visible" && Date.now() >= refreshAt) {
        void inventoryQuery.refetch();
      }
    };
    const delay = Math.max(0, refreshAt - Date.now());
    const timer = window.setTimeout(refetchWhenVisible, delay);
    document.addEventListener("visibilitychange", refetchWhenVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refetchWhenVisible);
    };
  }, [inventory?.freshUntil, inventory?.status, inventoryQuery.refetch]);

  if (inventoryQuery.isLoading) {
    return (
      <div className="flex min-h-24 items-center gap-2 border-b border-border px-3 py-4 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        {agent.hostname}
      </div>
    );
  }
  if (inventoryQuery.error) {
    return (
      <section
        className="border-b border-border px-3 py-4"
        data-testid={`cp-queue-inventory-error-${agent.id}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="font-medium">{agent.hostname}</div>
            <p className="mt-1 text-sm text-status-failed">
              {t("cp.queues.inventoryLoadFailed", { defaultValue: "Queue inventory unavailable" })}
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9"
            onClick={() => void inventoryQuery.refetch()}
            aria-label={t("cp.queues.reloadInventoryForAgent", {
              hostname: agent.hostname,
              agentId: agent.id,
              defaultValue: `Reload ${agent.hostname} (${agent.id}) Server queue snapshot`,
            })}
          >
            <RefreshCw aria-hidden="true" />
          </Button>
        </div>
      </section>
    );
  }
  if (!inventory) return null;
  const attention =
    inventory.status !== "available" ||
    inventory.managedTargets.some((target) => !target.available) ||
    inventory.queues.some(
      (fact) =>
        !fact.managed ||
        fact.state !== "up" ||
        !fact.acceptsSubmissions ||
        fact.hasComputeTargets === false,
    );
  if (onlyAttention && !attention) return null;
  const statusReason = queueReason(t, inventory.reason);
  const canManageFacts = inventory.status === "available";

  return (
    <section
      className="border-b border-border last:border-b-0"
      data-testid={`cp-queue-inventory-agent-${agent.id}`}
    >
      <header className="flex flex-col gap-3 border-b border-border px-3 py-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="break-words font-medium">{agent.hostname}</h3>
            <Badge variant="outline" className="font-mono">
              {agent.id}
            </Badge>
            <Badge variant="outline">{inventory.schedulerType}</Badge>
            <Badge variant={inventoryStatusVariant(inventory.status)}>
              {inventoryStatusLabel(t, inventory.status)}
            </Badge>
          </div>
          {statusReason ? <p className="text-sm text-muted-foreground">{statusReason}</p> : null}
          {inventory.defaultQueueName ? (
            <p className="text-sm text-muted-foreground">
              {t("cp.queues.schedulerDefault")}:{" "}
              <span className="font-mono">{inventory.defaultQueueName}</span>
            </p>
          ) : null}
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <TimeValue
              value={inventory.lastAttemptAt}
              label={t("cp.queues.lastAttempt", { defaultValue: "Last collection attempt" })}
            />
            {inventory.lastSuccessfulObservedAt !== inventory.lastAttemptAt ? (
              <TimeValue
                value={inventory.lastSuccessfulObservedAt}
                label={t("cp.queues.lastSuccessfulObserved", {
                  defaultValue: "Last successful observation",
                })}
              />
            ) : null}
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9"
          onClick={() => void inventoryQuery.refetch()}
          aria-label={t("cp.queues.reloadInventoryForAgent", {
            hostname: agent.hostname,
            agentId: agent.id,
            defaultValue: `Reload ${agent.hostname} (${agent.id}) Server queue snapshot`,
          })}
          title={t("cp.queues.reloadSnapshotHint", {
            defaultValue: "Reload Server queue snapshot",
          })}
        >
          <RefreshCw aria-hidden="true" />
        </Button>
      </header>
      {inventory.queues.length === 0 ? (
        <div
          className="px-3 py-4 text-sm text-muted-foreground"
          data-testid={`cp-queue-inventory-empty-${agent.id}`}
        >
          {inventory.status === "unavailable" || inventory.status === "stale"
            ? t("cp.queues.noLastKnownFacts", {
                defaultValue: "No queue observations to show yet.",
              })
            : t("cp.queues.inventoryEmpty", {
                defaultValue: "Waiting for first queue observation.",
              })}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <Table className="kq-ops-table w-full min-w-[48rem] text-sm">
            <caption className="sr-only">
              {t("cp.queues.inventoryTableCaption", { hostname: agent.hostname })}
            </caption>
            <TableHeader className=" text-left text-xs uppercase tracking-wide text-muted-foreground">
              <TableRow>
                <TableHead className="px-3 py-2 font-medium" scope="col">
                  {t("cp.queues.inventoryCol.queue")}
                </TableHead>
                <TableHead className="px-3 py-2 font-medium" scope="col">
                  {t("cp.queues.inventoryCol.discovery")}
                </TableHead>
                <TableHead className="px-3 py-2 font-medium" scope="col">
                  {t("cp.queues.inventoryCol.runtime")}
                </TableHead>
                <TableHead className="px-3 py-2 font-medium" scope="col">
                  {t("cp.queues.inventoryCol.governance")}
                </TableHead>
                <TableHead className="px-3 py-2 font-medium" scope="col">
                  {t("cp.queues.inventoryCol.observedAt")}
                </TableHead>
                {onManage && (
                  <TableHead className="kq-pinned-end min-w-28 px-3 py-2 font-medium" scope="col">
                    {t("cp.queues.col.actions")}
                  </TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {inventory.queues.map((fact) => (
                <TableRow key={fact.queueName} className=" border-border">
                  <TableCell data-label={t("cp.queues.inventoryCol.queue")} className="px-3 py-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono">{fact.queueName}</span>
                      <Badge variant="outline">{fact.queueType}</Badge>
                      {fact.isDefault ? (
                        <Badge variant="brand">{t("cp.queues.schedulerDefault")}</Badge>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell
                    data-label={t("cp.queues.inventoryCol.discovery")}
                    className="px-3 py-2"
                  >
                    <Badge variant="running">{t("cp.queues.discovered")}</Badge>
                  </TableCell>
                  <TableCell data-label={t("cp.queues.inventoryCol.runtime")} className="px-3 py-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge
                        variant={
                          fact.state === "up" && fact.acceptsSubmissions ? "running" : "failed"
                        }
                      >
                        {fact.acceptsSubmissions && fact.state === "up"
                          ? t("cp.queues.accepting")
                          : t("cp.queues.notAccepting")}
                      </Badge>
                      {fact.hasComputeTargets === false ? (
                        <Badge variant="outline">{t("cp.queues.noComputeTargets")}</Badge>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell
                    data-label={t("cp.queues.inventoryCol.governance")}
                    className="px-3 py-2"
                  >
                    {fact.managed ? (
                      <div className="flex flex-wrap items-center gap-1">
                        <Badge variant="running">{t("cp.queues.managed")}</Badge>
                        {fact.managedQueueIds.map((queueId) => (
                          <span key={queueId} className="font-mono text-xs text-muted-foreground">
                            {queueId}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <Badge variant="outline">{t("cp.queues.unmanaged")}</Badge>
                    )}
                  </TableCell>
                  <TableCell
                    data-label={t("cp.queues.inventoryCol.observedAt")}
                    className="px-3 py-2 text-xs text-muted-foreground"
                  >
                    <TimeValue
                      value={fact.observedAt}
                      label={
                        inventory.status === "available"
                          ? t("cp.queues.observedAt", { defaultValue: "Observed" })
                          : t("cp.queues.lastSuccessfulObserved", {
                              defaultValue: "Last successful observation",
                            })
                      }
                    />
                  </TableCell>
                  {onManage && (
                    <TableCell
                      data-label={t("cp.queues.col.actions")}
                      className="kq-pinned-end min-w-28 px-3 py-2 "
                    >
                      {!fact.managed &&
                      (canManageFacts || (inventory.status === "stale" && !fact.isDefault)) ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="min-h-11 sm:min-h-8"
                          onClick={() => onManage({ agentId: agent.id, inventory, fact })}
                          data-testid={`cp-queue-manage-${agent.id}-${fact.queueName}`}
                        >
                          <Plus aria-hidden="true" />
                          {t("cp.queues.manageFact", { defaultValue: "Manage" })}
                        </Button>
                      ) : null}
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {inventory.managedTargets.some((target) => !target.available) ? (
        <div className=" border-border px-3 py-2 text-xs text-muted-foreground">
          {inventory.managedTargets
            .filter((target) => !target.available)
            .map((target) => (
              <div key={target.queueId}>
                <span className="font-mono">{target.queueId}</span>: {t("cp.queues.notDiscovered")}
                {queueReason(t, target.reason) ? `, ${queueReason(t, target.reason)}` : ""}
              </div>
            ))}
        </div>
      ) : null}
    </section>
  );
}

export function CpQueuesPage({
  registrationHref = "/cp/agent-registration",
  target,
  agentTarget,
  onClearTarget,
}: {
  registrationHref?: string;
  agentTarget?: { agentId: string; provider: string };
  target?: { queueId: string; provider: string };
  onClearTarget?: () => void;
} = {}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const query = useCpQueues(Boolean(target || agentTarget));
  const readOnly = useMobileMutationBlocked("/admin/queues");
  const createQueue = useCreateCpQueue();
  const updateQueue = useUpdateCpQueue();
  const agentsQuery = useCpAgents();
  const queueContext = useCpQueueContext();
  const loadError = query.error as Error | null;
  const queues = useMemo(() => (loadError ? [] : (query.data ?? [])), [loadError, query.data]);
  const [view, setView] = useState<QueueView>("managed");
  const [search, setSearch] = useState("");
  const [agentFilter, setAgentFilter] = useState("");
  const [onlyAttention, setOnlyAttention] = useState(false);
  const [publication, setPublication] = useState("");
  const [dialogMode, setDialogMode] = useState<"create" | "edit" | null>(null);
  const [editingQueueId, setEditingQueueId] = useState<string | null>(null);
  const [togglingQueueIds, setTogglingQueueIds] = useState<Set<string>>(() => new Set());
  const [form, setForm] = useState<QueueFormState>(() => newQueueForm());
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  useEffect(() => {
    if (readOnly) setDialogMode(null);
  }, [readOnly]);
  const providerOrgs = queueContext.data?.providerOrgs ?? [];
  const agents = agentsQuery.data ?? [];
  const formAgents = agentsQuery.isError
    ? []
    : agents.filter((agent) => agent.providerOrgId === form.providerOrgId);
  const availableProviders = providerOrgs.filter((provider) =>
    agents.some((agent) => agent.providerOrgId === provider.id),
  );
  const missingAgent =
    agentsQuery.isSuccess && queueContext.isSuccess && availableProviders.length === 0;
  const targetAgent =
    agentTarget && !agentsQuery.isError
      ? agents.find(
          (agent) =>
            agent.id === agentTarget.agentId && agent.providerOrgId === agentTarget.provider,
        )
      : undefined;
  const selectedInventoryQuery = useCpQueueInventory(form.agentId || null, dialogMode !== null);
  const selectedInventory =
    selectedInventoryQuery.isError || selectedInventoryQuery.data?.agentId !== form.agentId
      ? undefined
      : selectedInventoryQuery.data;
  let formLoadError: string | null = null;
  if (queueContext.isError) {
    formLoadError = t("cp.organizationSelector.loadFailed");
  } else if (agentsQuery.isError) {
    formLoadError = t("cp.accounts.registration.agentsFailed");
  } else if (selectedInventoryQuery.isError) {
    formLoadError = t("cp.queues.inventoryLoadFailed");
  }
  const schedulerType = selectedInventory?.schedulerType ?? form.schedulerType;
  const staleNamedPrebuild =
    dialogMode === "create" && form.targetMode === "named" && selectedInventory?.status === "stale";
  const namedTargetNeedsFreshInventory =
    form.targetMode === "named" &&
    selectedInventory !== undefined &&
    selectedInventory.status !== "available";
  const submitting = useRef(false);
  const edited = useRef(false);
  const pending = createQueue.isPending || updateQueue.isPending;

  const filteredQueues = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return queues.filter((queue) => {
      if (
        target &&
        (queue.queueId !== target.queueId ||
          (queue.providerOrgId ?? "unassigned") !== target.provider)
      )
        return false;
      if (
        agentTarget &&
        (!targetAgent ||
          queue.agentId !== targetAgent.id ||
          queue.providerOrgId !== targetAgent.providerOrgId)
      )
        return false;
      if (agentFilter && queue.agentId !== agentFilter) return false;
      if (publication && (publication === "enabled") !== queue.enabled) return false;
      if (onlyAttention && queue.availability?.state === "available") return false;
      if (!needle) return true;
      return [queue.name, queue.queueId, queue.agentId, queue.queueName ?? "", queue.schedulerType]
        .join(" ")
        .toLowerCase()
        .includes(needle);
    });
  }, [agentFilter, agentTarget, onlyAttention, publication, queues, search, target, targetAgent]);

  const filteredAgents = useMemo(
    () =>
      agents.filter((agent) =>
        agentTarget ? agent === targetAgent : !agentFilter || agent.id === agentFilter,
      ),
    [agentFilter, agentTarget, agents, targetAgent],
  );

  useEffect(() => {
    if (!loadError) return;
    setDialogMode(null);
    setEditingQueueId(null);
    setTogglingQueueIds(new Set());
  }, [loadError]);

  useEffect(() => {
    const defaultProviderOrgId = availableProviders[0]?.id;
    if (dialogMode !== "create" || form.providerOrgId || !defaultProviderOrgId) return;
    setForm((current) => ({ ...current, providerOrgId: defaultProviderOrgId }));
  }, [dialogMode, form.providerOrgId, availableProviders]);

  useEffect(() => {
    if (!selectedInventory || selectedInventory.agentId !== form.agentId) return;
    setForm((current) => {
      const shouldDisableStaleNamedTarget =
        dialogMode === "create" &&
        current.targetMode === "named" &&
        selectedInventory.status === "stale";
      if (
        current.schedulerType === selectedInventory.schedulerType &&
        (!shouldDisableStaleNamedTarget || !current.enabled)
      ) {
        return current;
      }
      return {
        ...current,
        schedulerType: selectedInventory.schedulerType,
        ...(shouldDisableStaleNamedTarget ? { enabled: false } : {}),
      };
    });
  }, [dialogMode, form.agentId, selectedInventory]);

  function resetDialog() {
    setDialogMode(null);
    setEditingQueueId(null);
    setFormErrors({});
  }

  function closeDialog() {
    if (submitting.current) return;
    if (!edited.current || window.confirm(t("common.discardConfirm"))) resetDialog();
  }

  function retryFormSources() {
    if (queueContext.isError) void queueContext.refetch();
    if (agentsQuery.isError) void agentsQuery.refetch();
    if (selectedInventoryQuery.isError) void selectedInventoryQuery.refetch();
  }

  function openCreate() {
    if (loadError) return;
    setEditingQueueId(null);
    const initial = newQueueForm(targetAgent?.providerOrgId ?? availableProviders[0]?.id ?? "");
    setForm(targetAgent ? { ...initial, agentId: targetAgent.id } : initial);
    setFormErrors({});
    submitting.current = false;
    edited.current = false;
    setDialogMode("create");
  }

  function openEdit(queue: QueueRegistryView) {
    if (loadError) return;
    setEditingQueueId(queue.queueId);
    setForm(editQueueForm(queue));
    setFormErrors({});
    submitting.current = false;
    edited.current = false;
    setDialogMode("edit");
  }

  function openManageFact(intent: InventoryManageIntent) {
    if (loadError) return;
    setEditingQueueId(null);
    setForm(inventoryQueueForm(intent));
    setFormErrors({});
    submitting.current = false;
    edited.current = false;
    setDialogMode("create");
  }

  function changeAgent(agentId: string) {
    setForm((current) => ({
      ...current,
      agentId,
      queueName: "",
      qos: "",
      schedulerType: null,
      targetMode: "named",
    }));
    setFormErrors((current) => ({ ...current, agentId: "", queueName: "" }));
  }

  function changeProviderOrg(providerOrgId: string) {
    setForm((current) => ({ ...current, providerOrgId }));
    changeAgent("");
  }

  function changeTargetMode(targetMode: QueueTargetMode) {
    const fresh = selectedInventory?.status === "available";
    setForm((current) => ({
      ...current,
      targetMode,

      ...(dialogMode === "create" && !fresh ? { enabled: false } : {}),
    }));
    setFormErrors((current) => ({ ...current, queueName: "" }));
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dialogMode || loadError || formLoadError || pending || submitting.current) return;
    const nextErrors: Record<string, string> = {};
    const discovered = selectedInventory?.queues.map((fact) => fact.queueName) ?? [];
    if (!formAgents.some((agent) => agent.id === form.agentId)) {
      nextErrors.agentId = t("cp.queues.validation.agentRequired");
    } else if (!selectedInventory) {
      nextErrors.agentId = t("cp.queues.validation.inventoryRequired");
    }
    const staleNamedFact =
      dialogMode === "create" &&
      form.targetMode === "named" &&
      selectedInventory?.status === "stale" &&
      discovered.includes(form.queueName);
    if (
      form.targetMode === "named" &&
      (!form.queueName ||
        (dialogMode === "create" && !discovered.includes(form.queueName) && !staleNamedFact) ||
        (dialogMode === "create" && selectedInventory?.status !== "available" && !staleNamedFact))
    ) {
      nextErrors.queueName = t("cp.queues.validation.discoveredQueueRequired");
    }
    if (Object.keys(nextErrors).length > 0 || !schedulerType) {
      setFormErrors(nextErrors);
      return;
    }
    submitting.current = true;
    try {
      if (dialogMode === "create") {
        await createQueue.mutateAsync(
          createPayload(staleNamedPrebuild ? { ...form, enabled: false } : form, schedulerType),
        );
        toast.success(t("cp.queues.toast.created"));
      } else if (dialogMode === "edit" && editingQueueId) {
        await updateQueue.mutateAsync({
          queueId: editingQueueId,
          patch: updatePayload(form, schedulerType),
        });
        toast.success(t("cp.queues.toast.updated"));
      }
      resetDialog();
    } catch (err) {
      submitting.current = false;
      toast.error(toUserFacingError(err, t("cp.queues.toast.failed")));
    }
  }

  async function toggleEnabled(queue: QueueRegistryView) {
    if (loadError || togglingQueueIds.has(queue.queueId)) return;
    setTogglingQueueIds((current) => new Set(current).add(queue.queueId));
    try {
      await updateQueue.mutateAsync({ queueId: queue.queueId, patch: { enabled: !queue.enabled } });
      toast.success(queue.enabled ? t("cp.queues.toast.disabled") : t("cp.queues.toast.enabled"));
    } catch (err) {
      toast.error(toUserFacingError(err, t("cp.queues.toast.failed")));
    } finally {
      setTogglingQueueIds((current) => {
        const next = new Set(current);
        next.delete(queue.queueId);
        return next;
      });
    }
  }

  function reloadSnapshots() {
    void query.refetch();
    void queryClient.invalidateQueries({ queryKey: ["cp", "queue-inventory"] });
  }

  const titleKey = dialogMode === "create" ? "cp.queues.dialog.create" : "cp.queues.dialog.edit";
  const discoveredQueues = selectedInventory?.queues ?? [];
  const namedQueueMissing =
    form.targetMode === "named" &&
    form.queueName.length > 0 &&
    !discoveredQueues.some((fact) => fact.queueName === form.queueName);

  return (
    <div className="min-w-0 space-y-5" data-testid="cp-queues-page">
      <PageHeader
        mapAction={<FunctionMaps ids={["G06"]} />}
        title={t("cp.nav.queues")}
        actions={
          !readOnly &&
          view === "managed" && (
            <Button
              type="button"
              onClick={openCreate}
              disabled={Boolean(
                loadError ||
                  missingAgent ||
                  agentsQuery.isError ||
                  queueContext.isError ||
                  agentsQuery.isLoading ||
                  queueContext.isLoading ||
                  (agentTarget && !targetAgent),
              )}
              data-testid="cp-queues-create"
            >
              <Plus aria-hidden="true" />
              {t("cp.queues.create")}
            </Button>
          )
        }
      />

      {!readOnly && view === "managed" && missingAgent && !loadError && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground"
        >
          {t("cp.queues.needsAgent")}
          <a href={registrationHref} className="text-brand underline">
            {t("cp.nav.agentRegistration")}
          </a>
        </div>
      )}
      {readOnly && <p className="text-sm text-muted-foreground">{t("cp.common.desktopManage")}</p>}
      {loadError ? (
        <div className=" p-3 text-sm" data-testid="cp-queues-error" role="alert">
          {toUserFacingError(loadError, t("cp.queues.toast.failed"))}
        </div>
      ) : null}

      {loadError ? null : (
        <Tabs
          value={view}
          onValueChange={(value) => setView(value as QueueView)}
          className="space-y-3"
        >
          <TabsList
            className="h-auto max-w-full flex-wrap"
            aria-label={t("cp.nav.queues")}
            data-testid="cp-queues-tabs"
          >
            <TabsTrigger value="managed" data-testid="cp-queues-tab-managed">
              {t("cp.queues.managedTargets")}
            </TabsTrigger>
            <TabsTrigger value="inventory" data-testid="cp-queues-tab-inventory">
              {t("cp.queues.schedulerInventory")}
            </TabsTrigger>
          </TabsList>

          {(agentTarget || (target && view === "managed")) && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-accent/50 px-4 py-3 text-sm">
              <span role="status" className="min-w-0 [overflow-wrap:anywhere]">
                {agentTarget ? (
                  agentsQuery.isLoading ? (
                    t("cp.common.loading")
                  ) : targetAgent ? (
                    <>
                      {targetAgent.hostname} ·{" "}
                      <span className="font-mono text-xs">{targetAgent.id}</span>
                    </>
                  ) : (
                    t("cp.queues.agentUnavailable")
                  )
                ) : (
                  t(
                    query.isFetching
                      ? "cp.common.loading"
                      : filteredQueues.length
                        ? "cp.queues.located"
                        : "cp.queues.linkUnavailable",
                    { name: filteredQueues[0]?.name },
                  )
                )}
              </span>
              <Button variant="outline" size="sm" type="button" onClick={onClearTarget}>
                {t("cp.queues.viewAll")}
              </Button>
            </div>
          )}
          {(!target || view !== "managed") && (!agentTarget || targetAgent) && (
            <div className="flex flex-wrap items-center gap-2 border-border sm:border-b sm:pb-3">
              {view === "managed" && (
                <label
                  htmlFor="cp-queues-search"
                  className="min-w-36 flex-[1_1_14rem] fluent:basis-36"
                >
                  <span className="sr-only">{t("cp.queues.search")}</span>
                  <Input
                    id="cp-queues-search"
                    className="max-sm:h-11"
                    value={search}
                    onChange={(event) => setSearch(event.currentTarget.value)}
                    placeholder={t("cp.queues.search")}
                    data-testid="cp-queues-search"
                  />
                </label>
              )}
              {!agentTarget && (
                <ResourceSelectField
                  resourceType="agents"
                  value={agentFilter}
                  onChange={(event) => setAgentFilter(event.currentTarget.value)}
                  aria-label={t("cp.queues.filterAgent")}
                  className="h-11 min-w-0 sm:h-9 sm:w-56 fluent:lg:max-xl:w-44"
                  data-testid="cp-queues-agent-filter"
                >
                  <option value="">{t("cp.queues.allAgents")}</option>
                  {agents.map((agent) => (
                    <option key={agent.id} value={agent.id}>
                      {agent.hostname}, {agent.id}
                    </option>
                  ))}
                </ResourceSelectField>
              )}
              {view === "managed" && (
                <NativeSelect
                  aria-label={t("cp.queues.col.publication")}
                  value={publication}
                  onChange={(event) => setPublication(event.currentTarget.value)}
                  className="max-sm:h-11"
                >
                  <option value="">{t("cp.queues.allPublicationStates")}</option>
                  <option value="enabled">{t("cp.common.enabled")}</option>
                  <option value="disabled">{t("cp.common.disabled")}</option>
                </NativeSelect>
              )}
              <div className="contents fluent:flex fluent:items-center fluent:gap-2">
                <label className="flex min-h-9 items-center gap-2 text-sm max-sm:min-h-11">
                  <input
                    type="checkbox"
                    checked={onlyAttention}
                    onChange={(event) => setOnlyAttention(event.currentTarget.checked)}
                  />
                  {t("cp.queues.onlyAttention")}
                </label>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9"
                  onClick={reloadSnapshots}
                  aria-label={t("cp.queues.reloadSnapshots", {
                    defaultValue: "Reload Server queue snapshots",
                  })}
                  title={t("cp.queues.reloadSnapshotHint", {
                    defaultValue: "Reload Server queue snapshots",
                  })}
                  data-testid="cp-queues-reload"
                >
                  <RefreshCw aria-hidden="true" />
                </Button>
              </div>
            </div>
          )}
          <TabsContent value="managed" forceMount className="min-w-0" hidden={view !== "managed"}>
            {agentTarget && !targetAgent ? null : query.isLoading ||
              ((target || agentTarget) && !query.isFetchedAfterMount && query.isFetching) ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                {t("cp.common.loading")}
              </div>
            ) : target && filteredQueues.length === 0 ? null : (
              <ManagedQueueTable
                readOnly={readOnly}
                queues={filteredQueues}
                empty={t(queues.length === 0 ? "cp.queues.empty" : "cp.queues.noMatchingQueues")}
                togglingQueueIds={togglingQueueIds}
                onEdit={openEdit}
                onToggle={toggleEnabled}
              />
            )}
          </TabsContent>
          <TabsContent value="inventory" className="min-w-0 border-b border-border">
            {agentTarget && !targetAgent ? null : agentsQuery.isLoading ? (
              <div
                className="flex min-h-28 items-center gap-2 px-3 text-sm text-muted-foreground"
                role="status"
              >
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                {t("cp.common.loading")}
              </div>
            ) : agentsQuery.isError ? (
              <div className="flex items-center gap-3 px-3 py-4 text-sm" role="alert">
                {t("cp.accounts.registration.agentsFailed")}
                <Button variant="outline" size="sm" onClick={() => void agentsQuery.refetch()}>
                  {t("cp.common.retry")}
                </Button>
              </div>
            ) : filteredAgents.length === 0 ? (
              <div className="px-3 py-6 text-sm text-muted-foreground">
                {t("cp.queues.noAgents")}
              </div>
            ) : (
              <>
                {onlyAttention && (
                  <p
                    className="hidden px-3 py-6 text-sm text-muted-foreground only:block"
                    role="status"
                  >
                    {t("cp.queues.noInventoryAttention")}
                  </p>
                )}
                {filteredAgents.map((agent) => (
                  <QueueInventoryAgentSection
                    key={agent.id}
                    agent={agent}
                    onlyAttention={onlyAttention}
                    onManage={readOnly ? undefined : openManageFact}
                  />
                ))}
              </>
            )}
          </TabsContent>
        </Tabs>
      )}

      <Dialog
        open={!readOnly && dialogMode !== null && !loadError}
        onOpenChange={(open) => !open && closeDialog()}
      >
        <DialogContent>
          <form
            className="flex min-h-0 flex-col"
            onChangeCapture={() => {
              edited.current = true;
            }}
            onSubmit={onSubmit}
            noValidate
          >
            <DialogHeader>
              <DialogTitle>{t(titleKey)}</DialogTitle>
              <DialogDescription>{t("cp.queues.dialog.description")}</DialogDescription>
            </DialogHeader>
            <DialogBody className="grid gap-4 sm:grid-cols-2">
              {formLoadError && (
                <div className="flex items-center gap-3 text-sm sm:col-span-2" role="alert">
                  <span className="text-status-failed">{formLoadError}</span>
                  <Button type="button" variant="outline" size="sm" onClick={retryFormSources}>
                    {t("cp.common.retry")}
                  </Button>
                </div>
              )}
              <Field htmlFor="cp-queue-field-queue-id" label={t("cp.queues.field.queueId")}>
                <Input
                  id="cp-queue-field-queue-id"
                  value={form.queueId}
                  disabled={dialogMode === "edit"}
                  required
                  onChange={(event) => setForm({ ...form, queueId: event.currentTarget.value })}
                  data-testid="cp-queue-field-queue-id"
                />
              </Field>
              <Field htmlFor="cp-queue-field-name" label={t("cp.queues.field.name")}>
                <Input
                  id="cp-queue-field-name"
                  value={form.name}
                  required
                  onChange={(event) => setForm({ ...form, name: event.currentTarget.value })}
                  data-testid="cp-queue-field-name"
                />
              </Field>
              {queueContext.data?.isPlatformWide && providerOrgs.length > 1 ? (
                <Field
                  htmlFor="cp-queue-field-provider-org-id"
                  label={t("cp.queues.field.providerOrgId")}
                >
                  <ResourceSelectField
                    resourceType="organizations"
                    id="cp-queue-field-provider-org-id"
                    value={form.providerOrgId}
                    required
                    disabled={dialogMode === "edit"}
                    onChange={(event) => changeProviderOrg(event.currentTarget.value)}
                    data-testid="cp-queue-field-provider-org-id"
                    className="flex h-11 w-full sm:h-9"
                  >
                    {providerOrgs.map((org) => (
                      <option
                        key={org.id}
                        value={org.id}
                        disabled={dialogMode === "create" && !availableProviders.includes(org)}
                      >
                        {org.name}
                      </option>
                    ))}
                  </ResourceSelectField>
                </Field>
              ) : (
                <input
                  type="hidden"
                  value={form.providerOrgId}
                  data-testid="cp-queue-field-provider-org-id"
                />
              )}
              <Field htmlFor="cp-queue-field-agent-id" label={t("cp.queues.field.agentId")}>
                <ResourceSelectField
                  key={form.providerOrgId}
                  resourceType="agents"
                  id="cp-queue-field-agent-id"
                  value={form.agentId}
                  required
                  disabled={!form.providerOrgId || agentsQuery.isLoading || agentsQuery.isError}
                  aria-invalid={Boolean(formErrors.agentId)}
                  aria-describedby={formErrors.agentId ? "cp-queue-agent-error" : undefined}
                  onChange={(event) => changeAgent(event.currentTarget.value)}
                  data-testid="cp-queue-field-agent-id"
                  className="flex h-11 w-full sm:h-9"
                >
                  <option value="">{t("cp.queues.field.chooseAgent")}</option>
                  {formAgents.map((agent) => (
                    <option key={agent.id} value={agent.id}>
                      {agent.hostname}, {agent.id}
                    </option>
                  ))}
                </ResourceSelectField>
                {formErrors.agentId ? (
                  <p id="cp-queue-agent-error" className="text-xs text-status-failed" role="alert">
                    {formErrors.agentId}
                  </p>
                ) : null}
              </Field>
              <Field
                htmlFor="cp-queue-field-scheduler-type"
                label={t("cp.queues.field.schedulerType")}
              >
                <output
                  id="cp-queue-field-scheduler-type"
                  className="flex min-h-11 items-center px-3 font-mono text-sm sm:min-h-9"
                  data-testid="cp-queue-field-scheduler-type"
                >
                  {formLoadError
                    ? "—"
                    : selectedInventoryQuery.isLoading && form.agentId
                      ? t("cp.common.loading")
                      : (schedulerType ?? "—")}
                </output>
              </Field>
              <fieldset
                className="grid gap-2 sm:col-span-2"
                data-testid="cp-queue-target-mode-group"
              >
                <legend className="text-sm font-medium">{t("cp.queues.field.targetMode")}</legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  <label className="flex min-h-11 items-center gap-2 border-b border-border px-3 text-sm">
                    <input
                      type="radio"
                      name="queue-target-mode"
                      value="default"
                      checked={form.targetMode === "default"}
                      onChange={() => changeTargetMode("default")}
                      data-testid="cp-queue-target-default"
                    />
                    {t("cp.queues.targetDefault")}
                  </label>
                  <label className="flex min-h-11 items-center gap-2 border-b border-border px-3 text-sm">
                    <input
                      type="radio"
                      name="queue-target-mode"
                      value="named"
                      checked={form.targetMode === "named"}
                      onChange={() => changeTargetMode("named")}
                      data-testid="cp-queue-target-named"
                    />
                    {t("cp.queues.targetNamed")}
                  </label>
                </div>
              </fieldset>
              {form.targetMode === "default" ? (
                <div className="grid gap-1.5 text-sm sm:col-span-2">
                  <span className="font-medium">{t("cp.queues.field.schedulerQueue")}</span>
                  <div className=" border-border px-3 py-2 text-sm text-muted-foreground">
                    {selectedInventory?.defaultQueueName ? (
                      <>
                        <span className="font-mono">{selectedInventory.defaultQueueName}</span>
                        {", "}
                        <TimeValue
                          value={selectedInventory.lastSuccessfulObservedAt}
                          label={t("cp.queues.lastSuccessfulObserved", {
                            defaultValue: "Last successful observation",
                          })}
                        />
                      </>
                    ) : (
                      t("cp.queues.defaultNotObserved")
                    )}
                  </div>
                </div>
              ) : (
                <Field
                  className="sm:col-span-2"
                  htmlFor="cp-queue-field-queue-name"
                  label={t("cp.queues.field.queueName")}
                >
                  <ResourceSelectField
                    key={form.agentId}
                    resourceType="agents"
                    id="cp-queue-field-queue-name"
                    value={form.queueName}
                    required
                    disabled={!form.agentId || !selectedInventory}
                    aria-invalid={Boolean(formErrors.queueName)}
                    aria-describedby={formErrors.queueName ? "cp-queue-name-error" : undefined}
                    onChange={(event) => {
                      setForm({ ...form, queueName: event.currentTarget.value });
                      setFormErrors((current) => ({ ...current, queueName: "" }));
                    }}
                    data-testid="cp-queue-field-queue-name"
                    className="flex h-11 w-full sm:h-9"
                  >
                    <option value="">{t("cp.queues.field.chooseDiscoveredQueue")}</option>
                    {namedQueueMissing ? (
                      <option value={form.queueName}>
                        {form.queueName}, {t("cp.queues.notDiscovered")}
                      </option>
                    ) : null}
                    {discoveredQueues.map((fact) => (
                      <option key={fact.queueName} value={fact.queueName}>
                        {fact.queueName}
                        {fact.isDefault ? `, ${t("cp.queues.schedulerDefault")}` : ""}
                      </option>
                    ))}
                  </ResourceSelectField>
                  {formErrors.queueName ? (
                    <p id="cp-queue-name-error" className="text-xs text-status-failed" role="alert">
                      {formErrors.queueName}
                    </p>
                  ) : namedQueueMissing ? (
                    <p className="text-xs text-muted-foreground">{t("cp.queues.notDiscovered")}</p>
                  ) : null}
                </Field>
              )}
              {staleNamedPrebuild ? (
                <div className="flex gap-2 border-border p-3 text-sm text-muted-foreground sm:col-span-2">
                  <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    {t("cp.queues.inventoryNotFreshSaveDisabled", {
                      defaultValue:
                        "This stale last-known named target is saved disabled. A fresh scheduler observation is required before it can be enabled.",
                    })}
                  </span>
                </div>
              ) : null}
              <Field htmlFor="cp-queue-field-qos" label={t("cp.queues.field.qos")}>
                <Input
                  id="cp-queue-field-qos"
                  value={form.qos}
                  onChange={(event) => setForm({ ...form, qos: event.currentTarget.value })}
                  data-testid="cp-queue-field-qos"
                />
              </Field>
              <label className="flex min-h-11 items-center gap-2 self-end text-sm sm:min-h-9">
                <input
                  type="checkbox"
                  checked={staleNamedPrebuild ? false : form.enabled}
                  disabled={namedTargetNeedsFreshInventory}
                  onChange={(event) => setForm({ ...form, enabled: event.currentTarget.checked })}
                  data-testid="cp-queue-field-enabled"
                />
                {t("cp.queues.field.enabled")}
              </label>
              <fieldset
                className="grid gap-2 sm:col-span-2"
                data-testid="cp-queue-field-visible-org-ids-group"
              >
                <legend className="text-sm font-medium">
                  {t("cp.queues.field.visibleOrgIds")}
                </legend>
                <p className="text-xs text-muted-foreground">
                  {t("cp.queues.field.visibleOrgHint")}
                </p>
                <input
                  type="hidden"
                  value={form.visibleOrgIds}
                  onChange={(event) =>
                    setForm({ ...form, visibleOrgIds: event.currentTarget.value })
                  }
                  data-testid="cp-queue-field-visible-org-ids"
                />
                <div className="flex flex-wrap gap-2">
                  {providerOrgs.map((org) => {
                    const selected = parseList(form.visibleOrgIds).includes(org.id);
                    return (
                      <label
                        key={org.id}
                        className="flex min-h-11 items-center gap-2 border-b px-3 py-2 text-sm sm:min-h-9"
                      >
                        <input
                          type="checkbox"
                          checked={selected}
                          onChange={(event) => {
                            const values = new Set(parseList(form.visibleOrgIds));
                            if (event.currentTarget.checked) values.add(org.id);
                            else values.delete(org.id);
                            setForm({ ...form, visibleOrgIds: [...values].join("\n") });
                          }}
                        />
                        {org.name}
                      </label>
                    );
                  })}
                </div>
              </fieldset>
              <Field
                className="sm:col-span-2"
                htmlFor="cp-queue-field-policy-tags"
                label={t("cp.queues.field.policyTags")}
              >
                <Input
                  id="cp-queue-field-policy-tags"
                  value={form.policyTags}
                  onChange={(event) => setForm({ ...form, policyTags: event.currentTarget.value })}
                  data-testid="cp-queue-field-policy-tags"
                  placeholder={t("cp.queues.field.policyTagsPlaceholder")}
                />
              </Field>
            </DialogBody>
            <DialogFooter className="flex justify-end gap-2 fluent:sm:[&>button]:flex-initial">
              <Button type="button" variant="outline" disabled={pending} onClick={closeDialog}>
                {t("cp.common.cancel")}
              </Button>
              <Button
                type="submit"
                disabled={
                  pending ||
                  Boolean(loadError || formLoadError) ||
                  queueContext.isLoading ||
                  agentsQuery.isLoading ||
                  selectedInventoryQuery.isLoading
                }
                data-testid="cp-queue-submit"
              >
                {pending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
                {t("cp.common.save")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Field({
  children,
  className,
  htmlFor,
  label,
}: {
  children: ReactNode;
  className?: string;
  htmlFor: string;
  label: string;
}) {
  return (
    <div className={`grid gap-1.5 text-sm ${className ?? ""}`}>
      <label className="font-medium" htmlFor={htmlFor}>
        {label}
      </label>
      {children}
    </div>
  );
}
