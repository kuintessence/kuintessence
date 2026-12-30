import {
  DEFAULT_MAP_VIEW,
  type InterconnectSnapshot,
  isObservationStale,
  type MapView,
  summarizeInterconnect,
} from "@kuintessence/shared/browser";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useActiveOrganizationId } from "../../lib/active-organization";
import { api } from "../../lib/api-client";
import { getAuthState } from "../../lib/auth";
import { usePlatformCapability } from "../../lib/platform-capabilities";
import { useMobileMutationBlocked } from "../../lib/use-mobile-mutation-blocked";
import { toUserFacingError } from "../../lib/user-facing-error";
import { ModuleInventoryPanel } from "../cp/ModuleInventoryPanel";
import { FunctionMaps } from "../function-maps/FunctionMaps";
import "./interconnect.css";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { NativeSelect } from "../ui/native-select";
import { PageHeader } from "../ui/page";
import { PaginationControls } from "../ui/pagination-controls";
import { RefreshButton } from "../ui/refresh-button";
import { ResourceSelectField } from "../ui/resource-select-field";
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Table as UiTable,
} from "../ui/table";
import { InterconnectMap } from "./InterconnectMap";
import { type EditTarget, MetadataEditor } from "./MetadataEditor";
import {
  computeTypeLabel,
  filterClusters,
  formatCapacity as formatBytes,
  getStatusLabels,
  type InterconnectResource,
  type ResourceFilter,
  STATUS_COLORS,
} from "./model";

function UnboundAgents({ data, onSave }: { data: InterconnectSnapshot; onSave: () => void }) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<Record<string, string>>({});
  const bind = useMutation({
    mutationFn: ({ id, org, cluster }: { id: string; org: string; cluster: string }) =>
      api.put(`/cp/agents/${encodeURIComponent(id)}/resource-cluster`, {
        providerOrgId: org,
        resourceClusterId: cluster,
      }),
    onSuccess: onSave,
  });
  const agents = data.agents.filter((a) => a.orgId && !a.clusterId);
  if (!agents.length) return null;
  return (
    <details className="py-2">
      <summary>
        {t("cp.modules.unbound")} ({agents.length})
      </summary>
      {agents.map((a) => (
        <div className="mt-2 flex flex-wrap items-center gap-2 [overflow-wrap:anywhere]" key={a.id}>
          {a.id}
          {data.canManage && (
            <>
              <NativeSelect
                aria-label={`${t("cp.modules.binding")} ${a.id}`}
                value={selected[a.id] ?? ""}
                onChange={(e) => setSelected({ ...selected, [a.id]: e.target.value })}
              >
                <option value="">{t("cp.agentRegistration.form.selectCluster")}</option>
                {data.clusters
                  .filter((c) =>
                    data.centers.some((z) => z.id === c.centerId && z.orgId === a.orgId),
                  )
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.metadata.name}
                    </option>
                  ))}
              </NativeSelect>
              <Button
                disabled={bind.isPending || !selected[a.id]}
                onClick={() => {
                  const cluster = selected[a.id];
                  if (cluster && a.orgId) bind.mutate({ id: a.id, org: a.orgId, cluster });
                }}
              >
                {t("cp.modules.binding")}
              </Button>
            </>
          )}
        </div>
      ))}
      {bind.error && <p role="alert">{bind.error.message}</p>}
    </details>
  );
}
function Table({
  hasRecords = true,
  headers,
  children,
  empty,
}: {
  headers: string[];
  children: ReactNode;
  empty: boolean;
  hasRecords?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="overflow-x-auto">
      <UiTable className="kq-ops-table w-full min-w-[48rem] text-left text-sm tabular-nums [overflow-wrap:anywhere]">
        <TableHeader className="border-b border-border ">
          <TableRow>
            {headers.map((h) => (
              <TableHead key={h} className="whitespace-nowrap px-4 py-3 font-medium">
                {h}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody className="[&_td]:px-4 [&_td]:py-3 [&_tr]:border-b [&_tr]:border-border ">
          {children}
        </TableBody>
      </UiTable>
      {empty && (
        <p className="p-8 text-center text-muted-foreground">
          {t(hasRecords ? "interconnect.noMatches" : "common.empty")}
        </p>
      )}
    </div>
  );
}
function Distribution({
  title,
  items,
  onClick,
  format,
}: {
  title: string;
  items: { id: string; name: string; value: number; missing?: boolean }[];
  onClick: (id: string) => void;
  format?: (value: number) => string;
}) {
  const { t, i18n } = useTranslation();
  if (!items.length) return null;
  const maximum = items.reduce((max, item) => Math.max(max, item.value), 0);
  return (
    <section className="min-w-0">
      <h3 className="mb-2 font-semibold">{title}</h3>
      <div className="max-h-80 overflow-y-auto">
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            className="flex min-h-10 w-full cursor-pointer flex-wrap items-baseline justify-between gap-x-2 gap-y-1 py-1.5 text-left text-sm hover:bg-muted focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-brand"
            onClick={() => onClick(item.id)}
          >
            <span className="min-w-0 [overflow-wrap:anywhere]">{item.name}</span>
            <span className="ml-auto font-medium tabular-nums">
              {item.missing
                ? t("interconnect.missing")
                : format
                  ? format(item.value)
                  : item.value.toLocaleString(i18n.language)}
            </span>
            <span className="h-1 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
              <span
                className="block h-full rounded-full bg-brand"
                style={{ width: maximum ? `${(item.value / maximum) * 100}%` : 0 }}
              />
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

export function InterconnectDashboard({
  mode,
  organizationId,
  resource,
}: {
  mode: "provider" | "operator";
  organizationId?: string;
  resource?: InterconnectResource;
}) {
  const { t } = useTranslation();
  const orgId = useActiveOrganizationId();
  const access = usePlatformCapability(
    mode === "provider" ? "workspace.provider.view" : "workspace.platform.view",
  );
  if (!access.ready) return <p>{t("interconnect.loadingAccess")}</p>;
  if (access.error)
    return (
      <div role="alert">
        {t("interconnect.accessFailed")}{" "}
        <Button onClick={access.retry}>{t("interconnect.retry")}</Button>
      </div>
    );
  if (!access.allowed) return <p>{t("interconnect.denied")}</p>;
  return (
    <DashboardContent
      key={`${mode}:${orgId}:${organizationId}:${resource}:${getAuthState().revision}`}
      mode={mode}
      orgId={orgId}
      organizationId={organizationId}
      resource={resource}
    />
  );
}
function DashboardContent({
  mode,
  orgId,
  organizationId,
  resource,
}: {
  mode: "provider" | "operator";
  orgId: string | null;
  organizationId?: string;
  resource?: InterconnectResource;
}) {
  const { t, i18n } = useTranslation();
  const statusLabels = getStatusLabels(t);
  const formatCapacity = (bytes: number | null) =>
    bytes === null ? t("interconnect.missing") : formatBytes(bytes);
  const time = (value: string | null) =>
    value ? new Date(value).toLocaleString(i18n.language) : t("interconnect.missing");
  const status = (value: keyof typeof statusLabels) => (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span className="size-2 rounded-full" style={{ backgroundColor: STATUS_COLORS[value] }} />
      {statusLabels[value]}
    </span>
  );
  const queryClient = useQueryClient();
  const endpoint = `/interconnect/${mode}`;
  const readOnly = useMobileMutationBlocked(`${endpoint}/clusters`);
  const queryKey = ["interconnect", mode, orgId, getAuthState().revision];
  const query = useQuery({
    queryKey,
    queryFn: () => api.get<InterconnectSnapshot>(`${endpoint}/snapshot`),
    refetchInterval: 30_000,
  });
  const [view, setView] = useState<MapView>(DEFAULT_MAP_VIEW);
  const [viewLoaded, setViewLoaded] = useState(false);
  const [filter, updateFilter] = useState<ResourceFilter>({ kind: resource ?? "centers" });
  const [search, setSearch] = useState("");
  const [chosenOrganization, setFilterOrganization] = useState<string | null>(null);
  const [networkType, setNetworkType] = useState("");
  const [page, setPage] = useState(1);
  const setFilter = (value: ResourceFilter, pageNumber = 1) => {
    updateFilter(value);
    setPage(pageNumber);
  };
  const detailsRef = useRef<HTMLElement>(null);
  const [parentList, setParentList] = useState<{ filter: ResourceFilter; page: number } | null>(
    null,
  );
  const showDetails = (nextFilter: ResourceFilter) => {
    if (resource && !parentList && nextFilter.kind !== resource) {
      setParentList({ filter, page });
    }
    setFilter(nextFilter);
    requestAnimationFrame(() => {
      detailsRef.current?.focus({ preventScroll: true });
      detailsRef.current?.scrollIntoView({ block: "start" });
    });
  };
  const mapAction =
    !resource && mode === "operator" ? (
      <FunctionMaps ids={["D03", "G11"]} onOpen={(node) => node.route === "/interconnect"} />
    ) : undefined;
  const title = t(resource ? `interconnect.${resource}` : "workspace.nav.interconnect");
  const resourceHash = resource === "centers" ? "availability-zones" : resource;
  const [groupBy, setGroupBy] = useState<"center" | "cluster">("center");
  const [editor, setEditor] = useState<EditTarget | null>(null);
  const detailTrigger = useRef<HTMLButtonElement | null>(null);
  const [selection, setSelection] = useState<{ kind: "cluster" | "link"; id: string } | null>(null);
  useEffect(() => {
    if (readOnly || query.error || query.data?.canManage === false) setEditor(null);
  }, [query.error, query.data?.canManage, readOnly]);
  useEffect(() => {
    if (query.data && !viewLoaded) {
      setView(query.data.defaultView ?? DEFAULT_MAP_VIEW);
      setViewLoaded(true);
    }
  }, [query.data, viewLoaded]);
  const saveView = useMutation({
    mutationFn: () => api.put(`${endpoint}/default-view`, view),
    onSuccess: () => {
      toast.success(t("interconnect.viewSaved"));
    },
    onError: (e) => toast.error(toUserFacingError(e)),
  });
  if (query.isPending || query.error || !query.data) {
    const status = query.isPending ? (
      <p role="status">{t("interconnect.loadingResources")}</p>
    ) : (
      <div role="alert" className="flex flex-wrap items-center gap-3 py-4">
        {toUserFacingError(query.error, t("interconnect.loadFailed"))}{" "}
        <Button variant="outline" onClick={() => void query.refetch()}>
          {t("interconnect.retry")}
        </Button>
      </div>
    );
    return (
      <div className="space-y-5" data-testid="interconnect-dashboard">
        <PageHeader title={title} mapAction={mapAction} />
        {status}
      </div>
    );
  }
  const snapshot = readOnly ? { ...query.data, canManage: false } : query.data;
  const scopedCenters = snapshot.centers.filter((center) => center.orgId === organizationId);
  const centerIds = new Set(scopedCenters.map((center) => center.id));
  const data = organizationId
    ? {
        ...snapshot,
        organizations: snapshot.organizations.filter((org) => org.id === organizationId),
        centers: scopedCenters,
        clusters: snapshot.clusters.filter((cluster) => centerIds.has(cluster.centerId)),
        agents: snapshot.agents.filter((agent) => agent.orgId === organizationId),
        links: snapshot.links.filter(
          (link) => centerIds.has(link.fromCenterId) && centerIds.has(link.toCenterId),
        ),
      }
    : snapshot;
  const summary = summarizeInterconnect(data.centers, data.clusters);
  const centerName = (id: string) => data.centers.find((c) => c.id === id)?.metadata.name ?? id;
  const clusterName = (id: string) => data.clusters.find((c) => c.id === id)?.metadata.name ?? id;
  const organizationName = (id: string) =>
    data.organizations.find((org) => org.id === id)?.name ?? id;
  // A link or cluster can open a related list. Its parent search only applies on return.
  const viewingRelated = parentList !== null;
  const matchesSearch = (...values: string[]) =>
    viewingRelated ||
    values
      .join(" ")
      .toLocaleLowerCase(i18n.language)
      .includes(search.trim().toLocaleLowerCase(i18n.language));
  // Platform membership may be in a research organization that is not a
  // provider. Only inherit a sidebar selection that this snapshot can display.
  const filterOrganization =
    chosenOrganization ??
    (mode === "operator" &&
    resource &&
    !organizationId &&
    orgId &&
    data.organizations.some((org) => org.id === orgId)
      ? orgId
      : "");
  const availableCenters = data.centers.filter(
    (center) => viewingRelated || !filterOrganization || center.orgId === filterOrganization,
  );
  // A search can hide a resource, but only an explicit organization or
  // zone selection should narrow ownership choices for a new resource.
  const creationCenters = filter.centerId
    ? availableCenters.filter((center) => center.id === filter.centerId)
    : availableCenters;
  const creationScope = {
    ...data,
    organizations: data.organizations.filter(
      (org) => !filterOrganization || org.id === filterOrganization,
    ),
    centers: creationCenters,
  };
  const availableCenterIds = new Set(availableCenters.map((center) => center.id));
  const clusters = filterClusters(data.clusters, filter).filter(
    (cluster) =>
      availableCenterIds.has(cluster.centerId) &&
      matchesSearch(
        cluster.id,
        cluster.metadata.name,
        centerName(cluster.centerId),
        ...cluster.metadata.computeTypes,
      ),
  );
  const centers = availableCenters.filter(
    (c) =>
      (!filter.centerId || c.id === filter.centerId) &&
      (!filter.centerIds || filter.centerIds.includes(c.id)) &&
      (!filter.status || c.metadata.status === filter.status) &&
      matchesSearch(
        c.id,
        c.metadata.name,
        c.metadata.country,
        c.metadata.province,
        c.metadata.city,
        organizationName(c.orgId),
      ),
  );
  const links = data.links.filter(
    (link) =>
      (!filterOrganization ||
        availableCenterIds.has(link.fromCenterId) ||
        availableCenterIds.has(link.toCenterId)) &&
      (!filter.centerId ||
        link.fromCenterId === filter.centerId ||
        link.toCenterId === filter.centerId) &&
      (!filter.status ||
        (isObservationStale(link.metadata.observedAt) ? "unknown" : link.metadata.status) ===
          filter.status) &&
      (!networkType || (link.metadata.networkType ?? "standard") === networkType) &&
      matchesSearch(
        link.id,
        link.metadata.name,
        centerName(link.fromCenterId),
        centerName(link.toCenterId),
      ),
  );
  const applications = clusters.flatMap((c) =>
    c.software
      .filter((s) => !filter.application || s.name === filter.application)
      .map((software) => ({ cluster: c, software })),
  );
  const total =
    filter.kind === "applications"
      ? applications.length
      : filter.kind === "centers"
        ? centers.length
        : filter.kind === "links"
          ? links.length
          : clusters.length;
  const pageSize = 25;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const currentPage = Math.min(page, pages);
  const pageRows = <T,>(items: T[]): T[] =>
    resource ? items.slice((currentPage - 1) * pageSize, currentPage * pageSize) : items;
  const grouped =
    groupBy === "center"
      ? data.centers.map((c) => ({
          id: c.id,
          name: c.metadata.name,
          clusters: data.clusters.filter((r) => r.centerId === c.id),
        }))
      : data.clusters.map((c) => ({
          id: c.id,
          name: `${centerName(c.centerId)} / ${c.metadata.name}`,
          clusters: [c],
        }));
  const chooseGroup = (id: string, extra: Partial<ResourceFilter> = {}) =>
    showDetails({
      kind: "clusters",
      ...(groupBy === "center" ? { centerId: id } : { clusterId: id }),
      ...extra,
    });
  const typeRows = (kind: "computeTypes" | "storageTypes") =>
    [...new Set(data.clusters.flatMap((c) => c.metadata[kind]))].sort().map((name) => ({
      id: name,
      name: kind === "computeTypes" ? computeTypeLabel(name, t) : name,
      value: data.clusters.filter((c) => c.metadata[kind].some((t) => t === name)).length,
    }));
  const selectedCluster =
    selection?.kind === "cluster" ? data.clusters.find((c) => c.id === selection.id) : undefined;
  const selectedLink =
    selection?.kind === "link" ? data.links.find((l) => l.id === selection.id) : undefined;
  const selectedCenter = filter.centerId
    ? data.centers.find((c) => c.id === filter.centerId)
    : undefined;
  const terminals = summary.succeeded + summary.failed;
  const boundAgents = data.clusters.flatMap((c) => c.agents);
  const healthyAgents = boundAgents.filter(
    (a) => a.status === "online" && !isObservationStale(a.observedAt),
  ).length;
  const metrics: {
    label: string;
    value: number | string;
    state: string;
    filter: ResourceFilter;
  }[] = [
    {
      label: t("interconnect.centers"),
      value: summary.centers,
      state: t("interconnect.centerStates", {
        operational: summary.operational,
        other: summary.centers - summary.operational,
      }),
      filter: { kind: "centers" },
    },
    {
      label: t("interconnect.cpu"),
      value:
        data.clusters.length > summary.missingCpu
          ? summary.cpuCores.toLocaleString(i18n.language)
          : "—",
      state: t("interconnect.registeredClusters", {
        known: data.clusters.length - summary.missingCpu,
        total: data.clusters.length,
      }),
      filter: { kind: "clusters", metric: "cpu" },
    },
    {
      label: t("interconnect.computeTypes"),
      value: summary.computeTypes,
      state: t("interconnect.missingClusters", {
        total: data.clusters.filter((c) => c.metadata.computeTypes.length === 0).length,
      }),
      filter: { kind: "clusters" },
    },
    {
      label: t("interconnect.storage"),
      value:
        data.clusters.length > summary.missingStorage ? formatCapacity(summary.storageBytes) : "—",
      state: t("interconnect.registeredClusters", {
        known: data.clusters.length - summary.missingStorage,
        total: data.clusters.length,
      }),
      filter: { kind: "clusters", metric: "storage" },
    },
    {
      label: t("interconnect.storageTypes"),
      value: summary.storageTypes,
      state: t("interconnect.missingClusters", {
        total: data.clusters.filter((c) => c.metadata.storageTypes.length === 0).length,
      }),
      filter: { kind: "clusters" },
    },
    {
      label: t("interconnect.applications"),
      value: summary.applications,
      state: t("interconnect.inventoryClusters", {
        total: data.clusters.filter((c) => c.software.some((s) => s.source === "inventory")).length,
      }),
      filter: { kind: "applications" },
    },
    {
      label: t("interconnect.jobSuccess"),
      value: terminals ? `${((summary.succeeded / terminals) * 100).toFixed(1)}%` : "—",
      state: terminals
        ? t("interconnect.jobCounts", { succeeded: summary.succeeded, failed: summary.failed })
        : t("interconnect.noFinishedJobs"),
      filter: { kind: "clusters", metric: "jobs" },
    },
    {
      label: t("interconnect.agentHealth"),
      value: boundAgents.length
        ? `${((healthyAgents / boundAgents.length) * 100).toFixed(1)}%`
        : "—",
      state: boundAgents.length
        ? t("interconnect.heartbeatCounts", { healthy: healthyAgents, total: boundAgents.length })
        : t("interconnect.noAgents"),
      filter: { kind: "clusters", metric: "agents" },
    },
    {
      label: t("interconnect.links"),
      value: data.links.length,
      state: t("interconnect.staleLinks", {
        total: data.links.filter((link) => isObservationStale(link.metadata.observedAt)).length,
      }),
      filter: { kind: "links" },
    },
  ];
  const overview = (
    <div className="interconnect-overview space-y-6">
      <div className="interconnect-metrics">
        {metrics.map((metric) => (
          <button
            key={metric.label}
            type="button"
            onClick={() => showDetails(metric.filter)}
            className="min-w-0 cursor-pointer text-left tabular-nums transition-colors hover:text-brand focus-visible:outline-2 focus-visible:outline-brand"
          >
            <span className="text-sm font-medium">{metric.label}</span>
            <span className="text-2xl font-semibold">{metric.value}</span>
            <span className="text-xs text-muted-foreground">{metric.state}</span>
          </button>
        ))}
      </div>
      {viewLoaded && (
        <InterconnectMap
          snapshot={data}
          view={view}
          onView={setView}
          onSave={() => saveView.mutate()}
          saving={saveView.isPending}
          onCenters={(ids) => {
            if (ids.length === 1) showDetails({ kind: "clusters", centerId: ids[0] });
            else setFilter({ kind: "centers", centerIds: ids });
          }}
          onUnlocated={(ids) => showDetails({ kind: "centers", centerIds: ids })}
          onLink={(id) => setSelection({ kind: "link", id })}
        />
      )}
      <section className="space-y-3 border-t border-border pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="kq-section-title text-lg font-semibold">
            {t("interconnect.distributions")}
          </h2>
          {data.clusters.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ["center", t("interconnect.byCenter")],
                  ["cluster", t("interconnect.byCluster")],
                ] as const
              ).map(([value, label]) => (
                <Button
                  key={value}
                  aria-pressed={groupBy === value}
                  variant={groupBy === value ? "default" : "outline"}
                  size="sm"
                  onClick={() => setGroupBy(value)}
                >
                  {label}
                </Button>
              ))}
            </div>
          )}
        </div>
        {data.centers.length ? (
          <div className="grid gap-x-6 gap-y-4 md:grid-cols-2 xl:grid-cols-3">
            <Distribution
              title={t("interconnect.centerStatus")}
              items={Object.entries(statusLabels).map(([id, name]) => ({
                id,
                name,
                value: data.centers.filter((c) => c.metadata.status === id).length,
              }))}
              onClick={(status) => showDetails({ kind: "centers", status })}
            />
            <Distribution
              title={t("interconnect.cpuDistribution")}
              items={grouped.map((g) => ({
                id: g.id,
                name: g.name,
                value: g.clusters.reduce((n, c) => n + (c.metadata.cpuCores ?? 0), 0),
                missing: !g.clusters.some((c) => c.metadata.cpuCores !== null),
              }))}
              onClick={(id) => chooseGroup(id, { metric: "cpu" })}
            />
            <Distribution
              title={t("interconnect.storageDistribution")}
              items={grouped.map((g) => ({
                id: g.id,
                name: g.name,
                value: g.clusters.reduce((n, c) => n + (c.metadata.storageBytes ?? 0), 0),
                missing: !g.clusters.some((c) => c.metadata.storageBytes !== null),
              }))}
              format={formatCapacity}
              onClick={(id) => chooseGroup(id, { metric: "storage" })}
            />
            <Distribution
              title={t("interconnect.computeDistribution")}
              items={typeRows("computeTypes")}
              onClick={(computeType) => showDetails({ kind: "clusters", computeType })}
            />
            <Distribution
              title={t("interconnect.storageTypeDistribution")}
              items={typeRows("storageTypes")}
              onClick={(storageType) => showDetails({ kind: "clusters", storageType })}
            />
            <Distribution
              title={t("interconnect.applicationDistribution")}
              items={grouped.map((g) => ({
                id: g.id,
                name: g.name,
                value: new Set(g.clusters.flatMap((c) => c.software.map((s) => s.name))).size,
              }))}
              onClick={(id) => chooseGroup(id, { kind: "applications" })}
            />
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{t("interconnect.empty")}</p>
        )}
      </section>
    </div>
  );
  const scope = organizationId
    ? (data.organizations[0]?.name ?? organizationId)
    : filterOrganization && !viewingRelated
      ? organizationName(filterOrganization)
      : data.organizations.length === 1
        ? data.organizations[0]?.name
        : t("interconnect.platformScope");
  return (
    <div className="space-y-5" data-testid="interconnect-dashboard">
      <PageHeader
        flowTarget="d03.scope g11.scope d03.n1 g11.n2"
        title={viewingRelated ? t(`interconnect.${filter.kind}`) : title}
        mapAction={mapAction}
        breadcrumb={
          parentList && (
            <button
              type="button"
              className="mb-2 inline-flex cursor-pointer items-center gap-1.5 text-sm text-muted-foreground hover:text-brand"
              onClick={() => {
                setFilter(parentList.filter, parentList.page);
                setParentList(null);
                requestAnimationFrame(() => detailsRef.current?.focus({ preventScroll: true }));
              }}
            >
              <ArrowLeft className="size-4" aria-hidden />
              {title}
            </button>
          )
        }
        meta={
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground [overflow-wrap:anywhere]">
            <span>{scope}</span>
            {organizationId && (
              <a
                className="text-brand underline underline-offset-4"
                href={`${mode === "operator" ? "/interconnect" : "/cp/interconnect"}${resourceHash ? `#${resourceHash}` : ""}`}
              >
                {t(orgId ? "interconnect.backToActive" : "interconnect.allOrganizations")}
              </a>
            )}
            {readOnly && query.data.canManage && <span>{t("cp.common.desktopManage")}</span>}
          </div>
        }
        actions={
          <>
            <RefreshButton
              variant="outline"
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
              label={t("interconnect.refresh")}
            />
            {data.canManage &&
              !viewingRelated &&
              (
                [
                  ["centers", t("interconnect.addCenter")],
                  ["clusters", t("interconnect.addCluster")],
                  ["links", t("interconnect.addLink")],
                ] as const
              )
                .filter(([kind]) => !resource || kind === resource)
                .map(([kind, label]) => (
                  <Button
                    key={kind}
                    variant="outline"
                    disabled={
                      kind === "centers"
                        ? !creationScope.organizations.length
                        : kind === "clusters"
                          ? !creationCenters.length
                          : !availableCenters.length
                    }
                    onClick={() => setEditor({ kind })}
                  >
                    {label}
                  </Button>
                ))}
          </>
        }
      />
      {!resource && overview}
      <section
        ref={detailsRef}
        tabIndex={-1}
        className="scroll-mt-20 space-y-3 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand"
        aria-label={t("interconnect.details")}
      >
        {!resource && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
            <h2 className="kq-section-title text-lg font-semibold">{t("interconnect.details")}</h2>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ["centers", t("interconnect.centers")],
                  ["clusters", t("interconnect.clusters")],
                  ["applications", t("interconnect.applications")],
                  ["links", t("interconnect.link")],
                ] as const
              ).map(([kind, label]) => (
                <Button
                  key={kind}
                  size="sm"
                  aria-pressed={filter.kind === kind}
                  variant={filter.kind === kind ? "default" : "outline"}
                  onClick={() => setFilter({ kind })}
                >
                  {label}
                </Button>
              ))}
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {resource && !viewingRelated && (
            <>
              <Input
                type="search"
                className="w-full sm:w-48"
                aria-label={t("interconnect.searchResources")}
                placeholder={t("interconnect.searchResources")}
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setPage(1);
                }}
              />
              {!organizationId && data.organizations.length > 1 && (
                <ResourceSelectField
                  resourceType="organizations"
                  className="w-full sm:w-36"
                  aria-label={t("interconnect.organization")}
                  value={filterOrganization}
                  onChange={(event) => {
                    setFilterOrganization(event.target.value);
                    setFilter({ kind: filter.kind, status: filter.status });
                  }}
                >
                  <option value="">{t("interconnect.allOrganizations")}</option>
                  {data.organizations.map((org) => (
                    <option key={org.id} value={org.id}>
                      {org.name}
                    </option>
                  ))}
                </ResourceSelectField>
              )}
              <NativeSelect
                className="w-full sm:w-auto"
                aria-label={t("interconnect.statusLabel")}
                value={filter.status ?? ""}
                onChange={(event) =>
                  setFilter({ ...filter, status: event.target.value || undefined })
                }
              >
                <option value="">{t("interconnect.allStatuses")}</option>
                {Object.entries(statusLabels).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </NativeSelect>
              {resource === "links" && (
                <NativeSelect
                  className="w-full sm:w-auto"
                  aria-label={t("interconnect.connectionType")}
                  value={networkType}
                  onChange={(event) => {
                    setNetworkType(event.target.value);
                    setPage(1);
                  }}
                >
                  <option value="">{t("interconnect.allNetworkTypes")}</option>
                  <option value="standard">{t("interconnect.standard")}</option>
                  <option value="high-speed">{t("interconnect.highSpeed")}</option>
                  <option value="dedicated">{t("interconnect.dedicated")}</option>
                </NativeSelect>
              )}
            </>
          )}
          <ResourceSelectField
            resourceType="compute-centers"
            aria-label={t("interconnect.filterCenter")}
            className="min-w-0 max-w-full flex-[1_0_9rem] sm:w-44 sm:flex-none"
            value={filter.centerId ?? ""}
            onChange={(e) =>
              setFilter({
                ...filter,
                centerId: e.target.value || undefined,
                centerIds: undefined,
                clusterId: undefined,
              })
            }
          >
            <option value="">{t("interconnect.allCenters")}</option>
            {availableCenters.map((c) => (
              <option key={c.id} value={c.id}>
                {c.metadata.name}
              </option>
            ))}
          </ResourceSelectField>
          {[
            filter.clusterId ? clusterName(filter.clusterId) : null,
            filter.centerIds
              ? t("interconnect.mapNodes", { total: filter.centerIds.length })
              : null,
            filter.computeType ? computeTypeLabel(filter.computeType, t) : null,
            filter.storageType,
            filter.application,
            !resource && filter.status
              ? statusLabels[filter.status as keyof typeof statusLabels]
              : null,
            filter.metric
              ? {
                  cpu: t("interconnect.cpu"),
                  storage: t("interconnect.storageCapacity"),
                  jobs: t("interconnect.jobSuccess"),
                  agents: t("interconnect.agentHealth"),
                }[filter.metric]
              : null,
          ]
            .filter(Boolean)
            .map((label) => (
              <span key={label} className="rounded bg-muted px-2 py-1 [overflow-wrap:anywhere]">
                {label}
              </span>
            ))}
          <Button
            variant="ghost"
            onClick={() => {
              setFilter({ kind: filter.kind });
              if (!viewingRelated) {
                setSearch("");
                setFilterOrganization(null);
                setNetworkType("");
              }
            }}
          >
            {t("interconnect.clearFilters")}
          </Button>
        </div>
        {mode === "provider" && filter.kind === "clusters" && (
          <UnboundAgents
            data={data}
            onSave={() => {
              void query.refetch();
            }}
          />
        )}
        {selectedCenter && (
          <div className="flex flex-wrap items-center gap-3 border-b border-border pb-3 text-sm [overflow-wrap:anywhere]">
            <strong>{selectedCenter.metadata.name}</strong>
            {status(selectedCenter.metadata.status)}
            <span>
              {[
                selectedCenter.metadata.country,
                selectedCenter.metadata.province,
                selectedCenter.metadata.city,
              ]
                .filter(Boolean)
                .join(" / ")}
            </span>
            <span className="text-muted-foreground">{selectedCenter.id}</span>
            <span>
              {t("interconnect.clusterCount", {
                total: data.clusters.filter((c) => c.centerId === selectedCenter.id).length,
              })}
            </span>
            {data.canManage && filter.kind === "centers" && creationCenters.length === 1 && (
              <Button size="sm" variant="outline" onClick={() => setEditor({ kind: "clusters" })}>
                {t("interconnect.addCluster")}
              </Button>
            )}
            {data.canManage && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setEditor({ kind: "centers", id: selectedCenter.id })}
              >
                {t("interconnect.editCenter")}
              </Button>
            )}
          </div>
        )}
        {filter.kind === "centers" && (
          <Table
            headers={[
              t("interconnect.centers"),
              t("interconnect.organization"),
              t("interconnect.location"),
              t("interconnect.statusLabel"),
              t("interconnect.clusters"),
              t("interconnect.cpu"),
              t("interconnect.storageShort"),
              ...(data.canManage ? [t("interconnect.actions")] : []),
            ]}
            hasRecords={data.centers.length > 0}
            empty={!centers.length}
          >
            {pageRows(centers).map((c) => {
              const children = data.clusters.filter((x) => x.centerId === c.id);
              return (
                <TableRow key={c.id}>
                  <TableCell data-label={t("interconnect.centers")}>
                    <button
                      className="text-balance text-left text-brand underline-offset-4 hover:underline [overflow-wrap:anywhere]"
                      type="button"
                      onClick={() =>
                        resource
                          ? setFilter({ kind: "centers", centerId: c.id })
                          : setFilter({ kind: "clusters", centerId: c.id })
                      }
                    >
                      {c.metadata.name}
                    </button>
                  </TableCell>
                  <TableCell data-label={t("interconnect.organization")}>
                    {organizationName(c.orgId)}
                  </TableCell>
                  <TableCell data-label={t("interconnect.location")}>
                    {[c.metadata.country, c.metadata.province, c.metadata.city]
                      .filter(Boolean)
                      .join(" / ")}
                  </TableCell>
                  <TableCell data-label={t("interconnect.statusLabel")}>
                    {status(c.metadata.status)}
                  </TableCell>
                  <TableCell data-label={t("interconnect.clusters")}>{children.length}</TableCell>
                  <TableCell data-label={t("interconnect.cpu")}>
                    {children.some((r) => r.metadata.cpuCores !== null)
                      ? children
                          .reduce((n, r) => n + (r.metadata.cpuCores ?? 0), 0)
                          .toLocaleString(i18n.language)
                      : t("interconnect.missing")}
                  </TableCell>
                  <TableCell data-label={t("interconnect.storageShort")}>
                    {formatCapacity(
                      children.some((r) => r.metadata.storageBytes !== null)
                        ? children.reduce((n, r) => n + (r.metadata.storageBytes ?? 0), 0)
                        : null,
                    )}
                  </TableCell>
                  {data.canManage && (
                    <TableCell
                      data-label={t("interconnect.actions")}
                      className="lg:[&>button]:-ml-3"
                    >
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setEditor({ kind: "centers", id: c.id })}
                      >
                        {t("interconnect.edit")}
                      </Button>
                    </TableCell>
                  )}
                </TableRow>
              );
            })}
          </Table>
        )}
        {filter.kind === "clusters" && (
          <Table
            headers={[
              t("interconnect.clusters"),
              t("interconnect.centers"),
              t("interconnect.clusterStatus"),
              t("interconnect.cpu"),
              t("interconnect.computeTypes"),
              t("interconnect.storageCapacity"),
              t("interconnect.storageTypes"),
              t("interconnect.software"),
              ...(filter.metric === "jobs"
                ? [t("interconnect.jobs24h")]
                : filter.metric === "agents"
                  ? [t("interconnect.agentsHealthy")]
                  : []),
              t("interconnect.updatedAt"),
              ...(data.canManage ? [t("interconnect.actions")] : []),
            ]}
            hasRecords={data.clusters.length > 0}
            empty={!clusters.length}
          >
            {pageRows(clusters).map((c) => (
              <TableRow key={c.id}>
                <TableCell data-label={t("interconnect.clusters")} className="min-w-40">
                  <button
                    type="button"
                    className="text-balance text-left text-brand hover:underline [overflow-wrap:anywhere]"
                    onClick={() => setSelection({ kind: "cluster", id: c.id })}
                  >
                    {c.metadata.name}
                  </button>
                </TableCell>
                <TableCell data-label={t("interconnect.centers")} className="min-w-28 text-balance">
                  {centerName(c.centerId)}
                </TableCell>
                <TableCell data-label={t("interconnect.clusterStatus")}>
                  {status(c.metadata.status)}
                </TableCell>
                <TableCell data-label={t("interconnect.cpu")}>
                  {c.metadata.cpuCores?.toLocaleString(i18n.language) ?? t("interconnect.missing")}
                </TableCell>
                <TableCell data-label={t("interconnect.computeTypes")}>
                  {c.metadata.computeTypes.map((type) => computeTypeLabel(type, t)).join(", ") ||
                    t("interconnect.missing")}
                </TableCell>
                <TableCell data-label={t("interconnect.storageCapacity")}>
                  {formatCapacity(c.metadata.storageBytes)}
                </TableCell>
                <TableCell data-label={t("interconnect.storageTypes")} className="min-w-24">
                  {c.metadata.storageTypes.join(", ") || t("interconnect.missing")}
                </TableCell>
                <TableCell data-label={t("interconnect.software")}>
                  <button
                    type="button"
                    className="text-balance text-left text-brand hover:underline [overflow-wrap:anywhere]"
                    onClick={() =>
                      resource
                        ? setSelection({ kind: "cluster", id: c.id })
                        : setFilter({ ...filter, kind: "applications", clusterId: c.id })
                    }
                  >
                    <span className="block">
                      {c.moduleCount != null
                        ? t("cp.modules.count", {
                            count: c.moduleCount,
                            external: c.externalCount ?? 0,
                          })
                        : t("cp.modules.uncollected")}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {t("cp.modules.discovered")} {c.discoveredCount ?? "—"} ·{" "}
                      {t("cp.modules.verifiedProfiles")} {c.verifiedCount ?? "—"}
                    </span>
                  </button>
                </TableCell>
                {filter.metric === "jobs" && (
                  <TableCell data-label={t("interconnect.jobs24h")}>
                    {c.jobs24h.succeeded} / {c.jobs24h.failed}
                  </TableCell>
                )}
                {filter.metric === "agents" && (
                  <TableCell data-label={t("interconnect.agentsHealthy")}>
                    {
                      c.agents.filter(
                        (a) => a.status === "online" && !isObservationStale(a.observedAt),
                      ).length
                    }{" "}
                    / {c.agents.length}
                  </TableCell>
                )}
                <TableCell
                  data-label={t("interconnect.updatedAt")}
                  className="whitespace-nowrap text-xs"
                >
                  {time(c.updatedAt)}
                </TableCell>
                {data.canManage && (
                  <TableCell data-label={t("interconnect.actions")} className="lg:[&>button]:-ml-3">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setEditor({ kind: "clusters", id: c.id })}
                    >
                      {t("interconnect.edit")}
                    </Button>
                  </TableCell>
                )}
              </TableRow>
            ))}
          </Table>
        )}
        {filter.kind === "applications" && (
          <>
            <p className="px-4 py-2 text-xs text-muted-foreground">
              {t("interconnect.applicationCounts", {
                software: new Set(applications.map((r) => r.software.name)).size,
                associations: applications.length,
              })}
            </p>
            <Table
              headers={[
                t("interconnect.applications"),
                t("interconnect.centers"),
                t("interconnect.clusters"),
                t("interconnect.source"),
                t("interconnect.reportedAt"),
              ]}
              empty={!applications.length}
            >
              {pageRows(applications).map(({ cluster: c, software: s }) => (
                <TableRow key={`${c.id}:${s.name}`}>
                  <TableCell data-label={t("interconnect.applications")}>
                    <button
                      type="button"
                      className="text-balance text-left text-brand hover:underline [overflow-wrap:anywhere]"
                      onClick={() => setFilter({ ...filter, application: s.name })}
                    >
                      {s.name}
                    </button>
                  </TableCell>
                  <TableCell data-label={t("interconnect.centers")}>
                    {centerName(c.centerId)}
                  </TableCell>
                  <TableCell data-label={t("interconnect.clusters")}>
                    <button
                      type="button"
                      className="text-balance text-left text-brand hover:underline [overflow-wrap:anywhere]"
                      onClick={() => setSelection({ kind: "cluster", id: c.id })}
                    >
                      {c.metadata.name}
                    </button>
                  </TableCell>
                  <TableCell data-label={t("interconnect.source")}>
                    {s.source === "inventory"
                      ? t("interconnect.inventory")
                      : t("interconnect.declared")}
                  </TableCell>
                  <TableCell data-label={t("interconnect.reportedAt")}>
                    {s.source === "declared"
                      ? t("interconnect.unverified")
                      : `${isObservationStale(s.observedAt) ? t("interconnect.reportStalePrefix") : t("interconnect.installedPrefix")}${time(s.observedAt)}`}
                  </TableCell>
                </TableRow>
              ))}
            </Table>
          </>
        )}
        {filter.kind === "links" && (
          <Table
            headers={[
              t("interconnect.link"),
              t("interconnect.from"),
              t("interconnect.to"),
              t("interconnect.statusLabel"),
              t("interconnect.observedAt"),
              ...(data.canManage ? [t("interconnect.actions")] : []),
            ]}
            hasRecords={data.links.length > 0}
            empty={!links.length}
          >
            {pageRows(links).map((l) => (
              <TableRow key={l.id}>
                <TableCell data-label={t("interconnect.link")}>
                  <button
                    type="button"
                    className="text-balance text-left text-brand hover:underline [overflow-wrap:anywhere]"
                    onClick={() => setSelection({ kind: "link", id: l.id })}
                  >
                    {l.metadata.name}
                  </button>
                  <p className="text-xs text-muted-foreground">
                    {t(
                      l.metadata.networkType === "high-speed"
                        ? "interconnect.highSpeed"
                        : l.metadata.networkType === "dedicated"
                          ? "interconnect.dedicated"
                          : "interconnect.standard",
                    )}
                  </p>
                  {l.metadata.configuredBandwidthMbps != null && (
                    <p className="text-xs text-muted-foreground">
                      {t("interconnect.configuredBandwidth")}: {l.metadata.configuredBandwidthMbps}
                    </p>
                  )}
                </TableCell>
                <TableCell data-label={t("interconnect.from")}>
                  {centerName(l.fromCenterId)}
                  {l.metadata.fromClusterId ? ` / ${clusterName(l.metadata.fromClusterId)}` : ""}
                </TableCell>
                <TableCell data-label={t("interconnect.to")}>
                  {centerName(l.toCenterId)}
                  {l.metadata.toClusterId ? ` / ${clusterName(l.metadata.toClusterId)}` : ""}
                </TableCell>
                <TableCell data-label={t("interconnect.statusLabel")}>
                  {status(
                    isObservationStale(l.metadata.observedAt) ? "unknown" : l.metadata.status,
                  )}
                  {isObservationStale(l.metadata.observedAt) && (
                    <span className="ml-2 text-xs text-muted-foreground">
                      {t("interconnect.stale")}
                    </span>
                  )}
                </TableCell>
                <TableCell data-label={t("interconnect.observedAt")}>
                  {time(l.metadata.observedAt)}
                </TableCell>
                {data.canManage && (
                  <TableCell data-label={t("interconnect.actions")} className="lg:[&>button]:-ml-3">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setEditor({ kind: "links", id: l.id })}
                    >
                      {t("interconnect.edit")}
                    </Button>
                  </TableCell>
                )}
              </TableRow>
            ))}
          </Table>
        )}
        {resource && (
          <PaginationControls
            className="justify-end border-t border-border py-3 [&>button]:flex-none [&>span]:mr-auto"
            previous={{ disabled: currentPage <= 1, onClick: () => setPage(currentPage - 1) }}
            next={{ disabled: currentPage >= pages, onClick: () => setPage(currentPage + 1) }}
          >
            <span>{t("interconnect.pageSummary", { total, page: currentPage, pages })}</span>
          </PaginationControls>
        )}
      </section>
      {!resource && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">{t("interconnect.counting")}</summary>
          <p className="kq-prose mt-2 whitespace-pre-line leading-6">
            {t("interconnect.countingRules")}
          </p>
        </details>
      )}
      {selection && (selectedCluster || selectedLink) && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setSelection(null);
          }}
        >
          <DialogContent
            aria-describedby={undefined}
            onOpenAutoFocus={() => {
              const active = document.activeElement;
              detailTrigger.current = active instanceof HTMLButtonElement ? active : null;
            }}
          >
            <DialogHeader>
              <DialogTitle>
                {selectedCluster?.metadata.name ?? selectedLink?.metadata.name}
              </DialogTitle>
            </DialogHeader>
            <DialogBody className="space-y-4 text-sm [overflow-wrap:anywhere]">
              {selectedCluster && (
                <>
                  <p>
                    {centerName(selectedCluster.centerId)}
                    {" · "}
                    {status(selectedCluster.metadata.status)}
                  </p>
                  <p className="text-muted-foreground">{t("interconnect.clusterStatusHint")}</p>
                  <dl className="grid grid-cols-2 gap-3">
                    <dt>{t("interconnect.cpu")}</dt>
                    <dd>{selectedCluster.metadata.cpuCores ?? t("interconnect.missing")}</dd>
                    <dt>{t("interconnect.computeTypes")}</dt>
                    <dd>
                      {selectedCluster.metadata.computeTypes
                        .map((type) => computeTypeLabel(type, t))
                        .join(", ") || t("interconnect.missing")}
                    </dd>
                    <dt>{t("interconnect.storageCapacity")}</dt>
                    <dd>{formatCapacity(selectedCluster.metadata.storageBytes)}</dd>
                    <dt>{t("interconnect.storageTypes")}</dt>
                    <dd>
                      {selectedCluster.metadata.storageTypes.join(", ") ||
                        t("interconnect.missing")}
                    </dd>
                    <dt>{t("interconnect.recordUpdatedAt")}</dt>
                    <dd>{time(selectedCluster.updatedAt)}</dd>
                  </dl>
                  {mode === "provider" && data.canManage && (
                    <a
                      className="text-balance text-left text-brand hover:underline [overflow-wrap:anywhere]"
                      href={`/cp/agent-registration?organizationId=${data.centers.find((c) => c.id === selectedCluster.centerId)?.orgId}&resourceClusterId=${selectedCluster.id}`}
                    >
                      {t("cp.agentRegistration.form.enroll")}
                    </a>
                  )}
                  {selectedCluster.pendingAgentIds?.map((id) => (
                    <p key={id}>
                      {id} · {t("cp.agentRegistration.form.pending")}
                    </p>
                  ))}
                  {!!selectedCluster.queueIds?.length && (
                    <p>
                      {t("cp.queues.title")} · {selectedCluster.queueIds.join(", ")}
                    </p>
                  )}
                  <h3 className="font-semibold">{t("dashboard.agents")}</h3>
                  {selectedCluster.agents.length ? (
                    selectedCluster.agents.map((a) => (
                      <div key={a.id} className="break-words border-border">
                        {a.id} · {a.schedulerType} · {a.queueIds?.join(", ")} ·{" "}
                        {isObservationStale(a.observedAt)
                          ? t("interconnect.staleHeartbeat")
                          : a.status}
                        <p className="text-xs text-muted-foreground">
                          {time(a.observedAt)} · {t("cp.modules.scan")} {time(a.lastScan ?? null)}
                        </p>
                        {mode === "provider" && (
                          <ClusterSoftware agentId={a.id} canManage={data.canManage} />
                        )}
                      </div>
                    ))
                  ) : (
                    <p>{t("interconnect.noAgents")}</p>
                  )}
                </>
              )}
              {selectedLink && (
                <>
                  <p>
                    <button
                      type="button"
                      className="text-balance text-left text-brand hover:underline [overflow-wrap:anywhere]"
                      onClick={() => {
                        showDetails({ kind: "clusters", centerId: selectedLink.fromCenterId });
                        setSelection(null);
                      }}
                    >
                      {centerName(selectedLink.fromCenterId)}
                    </button>{" "}
                    ↔{" "}
                    <button
                      type="button"
                      className="text-balance text-left text-brand hover:underline [overflow-wrap:anywhere]"
                      onClick={() => {
                        showDetails({ kind: "clusters", centerId: selectedLink.toCenterId });
                        setSelection(null);
                      }}
                    >
                      {centerName(selectedLink.toCenterId)}
                    </button>
                  </p>
                  <p>
                    {status(
                      isObservationStale(selectedLink.metadata.observedAt)
                        ? "unknown"
                        : selectedLink.metadata.status,
                    )}
                    {selectedLink.metadata.observedAt &&
                      selectedLink.metadata.status !== "unknown" &&
                      isObservationStale(selectedLink.metadata.observedAt) &&
                      t("interconnect.lastStatus", {
                        status: statusLabels[selectedLink.metadata.status],
                      })}
                  </p>
                  <dl className="grid grid-cols-2 gap-3">
                    <dt>{t("interconnect.connectionType")}</dt>
                    <dd>
                      {t(
                        selectedLink.metadata.networkType === "high-speed"
                          ? "interconnect.highSpeed"
                          : selectedLink.metadata.networkType === "dedicated"
                            ? "interconnect.dedicated"
                            : "interconnect.standard",
                      )}
                    </dd>
                    <dt>{t("interconnect.configuredBandwidth")}</dt>
                    <dd>
                      {selectedLink.metadata.configuredBandwidthMbps ?? t("interconnect.missing")}
                    </dd>
                    <dt>{t("interconnect.fromCluster")}</dt>
                    <dd>
                      {selectedLink.metadata.fromClusterId
                        ? clusterName(selectedLink.metadata.fromClusterId)
                        : t("interconnect.allZoneClusters")}
                    </dd>
                    <dt>{t("interconnect.toCluster")}</dt>
                    <dd>
                      {selectedLink.metadata.toClusterId
                        ? clusterName(selectedLink.metadata.toClusterId)
                        : t("interconnect.allZoneClusters")}
                    </dd>
                    {(
                      [
                        ["bandwidthMbps", t("interconnect.bandwidth"), "Mbps"],
                        ["throughputMbps", t("interconnect.throughput"), "Mbps"],
                        ["latencyMs", t("interconnect.latency"), "ms"],
                        ["packetLossPercent", t("interconnect.packetLoss"), "%"],
                      ] as const
                    ).map(([key, label, unit]) => (
                      <div key={key} className="contents">
                        <dt>{label}</dt>
                        <dd>
                          {selectedLink.metadata[key] === null
                            ? t("interconnect.notMeasured")
                            : `${selectedLink.metadata[key]} ${unit}`}
                        </dd>
                      </div>
                    ))}
                    <dt>{t("interconnect.observedAt")}</dt>
                    <dd>{time(selectedLink.metadata.observedAt)}</dd>
                    <dt>{t("interconnect.source")}</dt>
                    <dd>{selectedLink.metadata.source || t("interconnect.missing")}</dd>
                  </dl>
                </>
              )}
              <p className="select-all font-mono text-xs text-muted-foreground [text-wrap:balance]">
                ID · {selection.id}
              </p>
            </DialogBody>
            {(selectedCluster || data.canManage) && (
              <DialogFooter className="gap-2">
                {selectedCluster && (
                  <Button
                    variant="outline"
                    onClick={() => {
                      showDetails({
                        kind: "applications",
                        centerId: selectedCluster.centerId,
                        clusterId: selectedCluster.id,
                      });
                      setSelection(null);
                    }}
                  >
                    {t("interconnect.viewSoftware", { total: selectedCluster.software.length })}
                  </Button>
                )}
                {data.canManage && (
                  <Button
                    onClick={() => {
                      setEditor({
                        kind: selection.kind === "cluster" ? "clusters" : "links",
                        id: selection.id,
                        returnFocusTo: detailTrigger.current,
                      });
                      setSelection(null);
                    }}
                  >
                    {t("interconnect.editRecord")}
                  </Button>
                )}
              </DialogFooter>
            )}
          </DialogContent>
        </Dialog>
      )}
      {editor && data.canManage && (
        <MetadataEditor
          target={editor}
          snapshot={editor.id || editor.kind === "links" ? data : creationScope}
          onClose={() => setEditor(null)}
          onSave={async (body) => {
            if (editor.id) await api.put(`${endpoint}/${editor.kind}/${editor.id}`, body);
            else await api.post(`${endpoint}/${editor.kind}`, body);
            await queryClient.invalidateQueries({ queryKey: ["interconnect"] });
            toast.success(t("interconnect.saved"));
          }}
          onDelete={async () => {
            await api.delete(`${endpoint}/${editor.kind}/${editor.id}`);
            const removedId = editor.id;
            function removeDeletedFilter(current: ResourceFilter) {
              if (editor?.kind === "centers") {
                if (current.centerId === removedId && removedId) {
                  return { ...current, centerId: undefined };
                }
                if (removedId && current.centerIds?.includes(removedId)) {
                  const remaining = current.centerIds.filter((id) => id !== removedId);
                  return { ...current, centerIds: remaining.length ? remaining : undefined };
                }
              }
              if (editor?.kind === "clusters" && current.clusterId === removedId) {
                return { ...current, clusterId: undefined };
              }
              return current;
            }
            updateFilter(removeDeletedFilter);
            setParentList(
              (parent) => parent && { ...parent, filter: removeDeletedFilter(parent.filter) },
            );
            setSelection((current) => (current?.id === removedId ? null : current));
            await queryClient.invalidateQueries({ queryKey: ["interconnect"] });
            toast.success(t("interconnect.deleted"));
          }}
        />
      )}
    </div>
  );
}

function ClusterSoftware({ agentId, canManage }: { agentId: string; canManage: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{t("cp.modules.manage")}</summary>
      {open && (
        <>
          <Link to="/cp/software" search={{ agentId }} className="underline">
            {t("cp.modules.siteSpack")}
          </Link>
          <ModuleInventoryPanel agentId={agentId} canManage={canManage} />
        </>
      )}
    </details>
  );
}
