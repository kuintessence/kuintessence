import {
  CenterInputSchema,
  ClusterInputSchema,
  type InterconnectSnapshot,
  LinkInputSchema,
  type ResourceStatus,
} from "@kuintessence/shared/browser";
import { cloneElement, type ReactElement, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { toUserFacingError } from "../../lib/user-facing-error";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { FormField } from "../ui/form-field";
import { Input } from "../ui/input";
import { NativeSelect } from "../ui/native-select";
import { ResourceSelectField } from "../ui/resource-select-field";
import { computeTypeLabel, getStatusLabels } from "./model";

export type EditTarget = {
  kind: "centers" | "clusters" | "links";
  id?: string;
  returnFocusTo?: HTMLButtonElement | null;
};
function Field({
  label,
  children,
  description,
  error,
}: {
  label: string;
  children: ReactElement<{ id?: string }>;
  description?: string;
  error?: string;
}) {
  const id = useId();
  useEffect(() => {
    if (error) document.getElementById(id)?.focus();
  }, [error, id]);
  return (
    <FormField id={id} label={label} description={description} error={error}>
      {(control) => cloneElement(children, control)}
    </FormField>
  );
}

export function MetadataEditor({
  target,
  snapshot,
  onClose,
  onSave,
  onDelete,
}: {
  target: EditTarget;
  snapshot: InterconnectSnapshot;
  onClose: () => void;
  onSave: (body: unknown) => Promise<void> | Promise<"continue" | undefined>;
  onDelete: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const statusLabels = getStatusLabels(t);
  const center = snapshot.centers.find((c) => c.id === target.id);
  const cluster = snapshot.clusters.find((c) => c.id === target.id);
  const link = snapshot.links.find((c) => c.id === target.id);
  const [centerId, setCenterId] = useState(
    cluster?.centerId ??
      (snapshot.centers.length === 1 ? snapshot.centers[0]?.id : undefined) ??
      "",
  );
  const selectedCenter = snapshot.centers.find((c) => c.id === centerId);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  function requestClose() {
    if (busy) return;
    if (!dirty || window.confirm(t("common.discardConfirm"))) onClose();
  }
  const [confirmDelete, setConfirmDelete] = useState(false);

  function describeConnections() {
    const names = [
      ...snapshot.clusters.filter((item) => center && item.centerId === center.id),
      ...snapshot.links.filter(
        (item) =>
          (center && (item.fromCenterId === center.id || item.toCenterId === center.id)) ||
          (cluster &&
            (item.metadata.fromClusterId === cluster.id ||
              item.metadata.toClusterId === cluster.id)),
      ),
    ].map((item) => item.metadata.name);
    return [t("interconnect.connectionsRequired"), ...names].join(" · ");
  }
  const metadata = center?.metadata ?? cluster?.metadata ?? link?.metadata;
  const kindName = {
    centers: t("interconnect.centerRecord"),
    clusters: t("interconnect.clusterRecord"),
    links: t("interconnect.linkRecord"),
  }[target.kind];
  const defaults = link?.metadata;
  const [networkType, setNetworkType] = useState(defaults?.networkType ?? "standard");
  const [fromCenterId, setFromCenterId] = useState(link?.fromCenterId ?? "");
  const [toCenterId, setToCenterId] = useState(link?.toCenterId ?? "");
  const sameZone = !!fromCenterId && fromCenterId === toCenterId;
  const selectedNetwork = sameZone && networkType === "standard" ? "high-speed" : networkType;
  const [fromClusterId, setFromClusterId] = useState(defaults?.fromClusterId ?? "");
  const [toClusterId, setToClusterId] = useState(defaults?.toClusterId ?? "");
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) requestClose();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        onCloseAutoFocus={() => target.returnFocusTo?.focus({ preventScroll: true })}
        dismissible={!busy}
        dirty={dirty}
        outsideDismissPolicy="never"
      >
        <DialogHeader>
          <DialogTitle>
            {t(target.id ? "interconnect.editTitle" : "interconnect.createTitle", {
              kind: kindName,
            })}
          </DialogTitle>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-col overflow-hidden"
          onChange={() => {
            if (Object.keys(fieldErrors).length) setFieldErrors({});
          }}
          onChangeCapture={() => setDirty(true)}
          onSubmit={async (event) => {
            event.preventDefault();
            if (busy) return;
            setError("");
            const form = new FormData(event.currentTarget);
            const text = (name: string) => String(form.get(name) ?? "").trim();
            const number = (name: string) => (text(name) === "" ? null : Number(text(name)));
            const list = (name: string) => [
              ...new Set(
                text(name)
                  .split(/[,，\n]/)
                  .map((s) => s.trim())
                  .filter(Boolean),
              ),
            ];
            const common = { name: text("name"), status: text("status") as ResourceStatus };
            const body =
              target.kind === "centers"
                ? CenterInputSchema.safeParse({
                    orgId: text("orgId"),
                    metadata: {
                      ...common,
                      country: text("country"),
                      province: text("province"),
                      city: text("city"),
                      longitude: number("longitude"),
                      latitude: number("latitude"),
                    },
                  })
                : target.kind === "clusters"
                  ? ClusterInputSchema.safeParse({
                      centerId,
                      agentIds: form.getAll("agentIds"),
                      metadata: {
                        ...common,
                        cpuCores: number("cpuCores"),
                        storageBytes:
                          number("storageGiB") === null
                            ? null
                            : Math.round((number("storageGiB") ?? 0) * 1024 ** 3),
                        computeTypes: form.getAll("computeTypes"),
                        storageTypes: list("storageTypes"),
                        applications: list("applications"),
                      },
                    })
                  : LinkInputSchema.safeParse({
                      fromCenterId,
                      toCenterId,
                      metadata: {
                        ...common,
                        networkType: selectedNetwork,
                        fromClusterId: fromClusterId || null,
                        toClusterId: toClusterId || null,
                        configuredBandwidthMbps: number("configuredBandwidthMbps"),
                        bandwidthMbps: number("bandwidthMbps"),
                        throughputMbps: number("throughputMbps"),
                        latencyMs: number("latencyMs"),
                        packetLossPercent: number("packetLossPercent"),
                        observedAt: text("observedAt")
                          ? new Date(text("observedAt")).toISOString()
                          : null,
                        source: text("source"),
                      },
                    });
            if (!body.success) {
              const firstIssue = body.error.issues[0];
              if (firstIssue?.code === "custom") {
                const constraints: Record<string, [string, string]> = {
                  经纬度须同时填写或同时留空: [
                    text("longitude") ? "latitude" : "longitude",
                    t("interconnect.coordinatePair"),
                  ],
                  链路状态和指标须提供观测时间及来源: [
                    text("observedAt") ? "source" : "observedAt",
                    t("interconnect.observationRequired"),
                  ],
                  观测时间不能在未来: ["observedAt", t("interconnect.futureObservation")],
                  链路两端必须不同: ["to", t("interconnect.differentEndpoints")],
                };
                const constraint = constraints[firstIssue.message];
                if (constraint) {
                  const [field, message] = constraint;
                  setFieldErrors({ [field]: message });
                  return;
                }
              }
              setError(
                t("interconnect.invalidFields", {
                  fields: [
                    ...new Set(
                      body.error.issues.map((issue) => {
                        const fields: Record<string, string> = {
                          name: t("interconnect.name"),
                          status: t("interconnect.runningStatus"),
                          orgId: t("interconnect.organization"),
                          country: t("interconnect.country"),
                          province: t("interconnect.state"),
                          city: t("interconnect.city"),
                          longitude: t("interconnect.longitude"),
                          latitude: t("interconnect.latitude"),
                          centerId: t("interconnect.parentCenter"),
                          agentIds: t("interconnect.linkedAgents"),
                          cpuCores: t("interconnect.cpuTotal"),
                          storageBytes: t("interconnect.storageGiB"),
                          computeTypes: t("interconnect.computeTypes"),
                          storageTypes: t("interconnect.storageTypesField"),
                          applications: t("interconnect.applicationsField"),
                          fromCenterId: t("interconnect.from"),
                          toCenterId: t("interconnect.to"),
                          configuredBandwidthMbps: t("interconnect.configuredBandwidth"),
                          fromClusterId: t("interconnect.fromCluster"),
                          toClusterId: t("interconnect.toCluster"),
                          bandwidthMbps: t("interconnect.bandwidthMbps"),
                          throughputMbps: t("interconnect.throughputMbps"),
                          latencyMs: t("interconnect.latencyMs"),
                          packetLossPercent: t("interconnect.packetLossPercent"),
                          observedAt: t("interconnect.localObservationTime"),
                          source: t("interconnect.observationSource"),
                        };
                        return (
                          issue.path
                            .map(String)
                            .map((part) => fields[part])
                            .find(Boolean) ?? kindName
                        );
                      }),
                    ),
                  ].join(", "),
                }),
              );
              return;
            }
            setBusy(true);
            try {
              if (target.kind === "clusters" && !selectedCenter) {
                setError(t("interconnect.chooseZoneAgain"));
                return;
              }
              if ((await onSave(body.data)) !== "continue") onClose();
            } catch (e) {
              setError(toUserFacingError(e, t("interconnect.saveFailed")));
            } finally {
              setBusy(false);
            }
          }}
        >
          <DialogBody className="space-y-4">
            <Field label={t("interconnect.name")}>
              <Input name="name" required maxLength={120} defaultValue={metadata?.name ?? ""} />
            </Field>
            <div className={target.kind === "links" ? "kq-field-grid sm:grid-cols-2" : undefined}>
              <Field label={t("interconnect.runningStatus")}>
                <NativeSelect
                  name="status"
                  className="w-full"
                  defaultValue={metadata?.status ?? "unknown"}
                >
                  {Object.entries(statusLabels).map(([s, label]) => (
                    <option key={s} value={s}>
                      {label}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              {target.kind === "links" && (
                <Field
                  label={t("interconnect.connectionType")}
                  description={t("interconnect.networkHint")}
                >
                  <NativeSelect
                    value={selectedNetwork}
                    onChange={(event) => setNetworkType(event.target.value as typeof networkType)}
                  >
                    {!sameZone && <option value="standard">{t("interconnect.standard")}</option>}
                    <option value="high-speed">{t("interconnect.highSpeed")}</option>
                    <option value="dedicated">{t("interconnect.dedicated")}</option>
                  </NativeSelect>
                </Field>
              )}
            </div>
            {target.kind === "centers" && (
              <>
                <Field label={t("interconnect.organization")}>
                  <ResourceSelectField
                    wrapLabel
                    resourceType="organizations"
                    name="orgId"
                    className="w-full"
                    defaultValue={
                      center?.orgId ??
                      (snapshot.organizations.length === 1 ? snapshot.organizations[0]?.id : "")
                    }
                    required
                  >
                    {!center && snapshot.organizations.length !== 1 && (
                      <option value="">{t("interconnect.chooseOrg")}</option>
                    )}
                    {snapshot.organizations
                      .filter((o) => !center || o.id === center.orgId)
                      .map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.name}
                        </option>
                      ))}
                  </ResourceSelectField>
                </Field>
                <div className="kq-field-grid sm:grid-cols-3">
                  <Field label={t("interconnect.country")}>
                    <Input
                      name="country"
                      required
                      defaultValue={center?.metadata.country ?? "中国"}
                    />
                  </Field>
                  <Field label={t("interconnect.state")}>
                    <Input
                      name="province"
                      defaultValue={center?.metadata.province ?? ""}
                      placeholder={t("interconnect.provinceExample")}
                    />
                  </Field>
                  <Field label={t("interconnect.city")}>
                    <Input name="city" defaultValue={center?.metadata.city ?? ""} />
                  </Field>
                </div>
                <div className="kq-field-grid grid-cols-2">
                  <Field label={t("interconnect.longitude")} error={fieldErrors.longitude}>
                    <Input
                      name="longitude"
                      type="number"
                      step="any"
                      min={-180}
                      max={180}
                      defaultValue={center?.metadata.longitude ?? ""}
                    />
                  </Field>
                  <Field label={t("interconnect.latitude")} error={fieldErrors.latitude}>
                    <Input
                      name="latitude"
                      type="number"
                      step="any"
                      min={-90}
                      max={90}
                      defaultValue={center?.metadata.latitude ?? ""}
                    />
                  </Field>
                </div>
              </>
            )}
            {target.kind === "clusters" && (
              <>
                <Field label={t("interconnect.parentCenter")}>
                  <ResourceSelectField
                    wrapLabel
                    resourceType="compute-centers"
                    className="w-full"
                    value={centerId}
                    onChange={(e) => setCenterId(e.target.value)}
                    required
                  >
                    {!cluster && snapshot.centers.length !== 1 && (
                      <option value="">{t("interconnect.chooseCenter")}</option>
                    )}
                    {snapshot.centers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {snapshot.organizations.find((org) => org.id === c.orgId)?.name ?? c.orgId}{" "}
                        · {c.metadata.name}
                      </option>
                    ))}
                  </ResourceSelectField>
                </Field>
                <fieldset className="min-w-0">
                  <legend className="mb-1.5 text-sm font-medium leading-5">
                    {t("interconnect.computeTypes")}
                  </legend>
                  <div className="flex flex-wrap gap-4">
                    {["CPU", "国产 CPU", "GPU", "其他"].map((type) => (
                      <label key={type} className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          name="computeTypes"
                          value={computeTypeLabel(type, t)}
                          defaultChecked={cluster?.metadata.computeTypes.some((t) => t === type)}
                        />
                        {computeTypeLabel(type, t)}
                      </label>
                    ))}
                  </div>
                </fieldset>
                <div className="kq-field-grid sm:grid-cols-2">
                  <Field label={t("interconnect.cpuTotal")}>
                    <Input
                      name="cpuCores"
                      type="number"
                      min={0}
                      step={1}
                      defaultValue={cluster?.metadata.cpuCores ?? ""}
                      placeholder={t("interconnect.unknownBlank")}
                    />
                  </Field>
                  <Field label={t("interconnect.storageGiB")}>
                    <Input
                      name="storageGiB"
                      type="number"
                      min={0}
                      step="any"
                      defaultValue={
                        cluster?.metadata.storageBytes === null || !cluster
                          ? ""
                          : cluster.metadata.storageBytes / 1024 ** 3
                      }
                      placeholder={t("interconnect.unknownBlank")}
                    />
                  </Field>
                </div>
                <Field label={t("interconnect.storageTypesField")}>
                  <Input
                    name="storageTypes"
                    defaultValue={cluster?.metadata.storageTypes.join(", ") ?? ""}
                    placeholder="NFS, Ceph, Lustre"
                  />
                </Field>
                <Field label={t("interconnect.applicationsField")}>
                  <Input
                    name="applications"
                    defaultValue={cluster?.metadata.applications.join(", ") ?? ""}
                    placeholder={t("interconnect.applicationsHint")}
                  />
                </Field>
                <fieldset className="min-w-0">
                  <legend className="mb-1.5 text-sm font-medium leading-5">
                    {t("interconnect.linkedAgents")}
                  </legend>
                  <div className="max-h-40 space-y-2 overflow-y-auto [overflow-wrap:anywhere]">
                    {snapshot.agents
                      .filter(
                        (a) =>
                          a.orgId === selectedCenter?.orgId &&
                          (!a.clusterId || a.clusterId === target.id),
                      )
                      .map((a) => (
                        <label key={a.id} className="flex flex-wrap items-center gap-2 text-sm">
                          <input
                            name="agentIds"
                            value={a.id}
                            type="checkbox"
                            defaultChecked={cluster?.agentIds.includes(a.id)}
                          />
                          {a.name} <span className="text-muted-foreground">{a.id}</span>
                        </label>
                      ))}
                    {!snapshot.agents.some(
                      (a) =>
                        a.orgId === selectedCenter?.orgId &&
                        (!a.clusterId || a.clusterId === target.id),
                    ) && (
                      <p className="text-sm text-muted-foreground">
                        {t("interconnect.noAvailableAgents")}
                      </p>
                    )}
                  </div>
                </fieldset>
              </>
            )}
            {target.kind === "links" && (
              <>
                <div className="kq-field-grid sm:grid-cols-2">
                  {(["from", "to"] as const).map((side) => {
                    const zoneId = side === "from" ? fromCenterId : toCenterId;
                    return (
                      <div
                        key={side}
                        className="grid min-w-0 content-start gap-y-3 sm:row-span-2 sm:grid-rows-subgrid sm:self-stretch"
                      >
                        <Field label={t(`interconnect.${side}`)} error={fieldErrors[side]}>
                          <ResourceSelectField
                            wrapLabel
                            resourceType="compute-centers"
                            value={zoneId}
                            required
                            onInvalid={() =>
                              setFieldErrors({
                                [fromCenterId ? "to" : "from"]: t("interconnect.chooseCenter"),
                              })
                            }
                            onChange={(event) => {
                              if (side === "from") {
                                setFromCenterId(event.target.value);
                                setFromClusterId("");
                              } else {
                                setToCenterId(event.target.value);
                                setToClusterId("");
                              }
                            }}
                          >
                            <option value="">{t("interconnect.chooseCenter")}</option>
                            {snapshot.centers.map((zone) => (
                              <option key={zone.id} value={zone.id}>
                                {snapshot.organizations.find((org) => org.id === zone.orgId)?.name}{" "}
                                / {zone.metadata.name}
                              </option>
                            ))}
                          </ResourceSelectField>
                        </Field>
                        <Field label={t(`interconnect.${side}Cluster`)}>
                          <ResourceSelectField
                            wrapLabel
                            resourceType="clusters"
                            disabled={!zoneId}
                            value={side === "from" ? fromClusterId : toClusterId}
                            onChange={(event) =>
                              (side === "from" ? setFromClusterId : setToClusterId)(
                                event.target.value,
                              )
                            }
                          >
                            <option value="">{t("interconnect.allZoneClusters")}</option>
                            {snapshot.clusters
                              .filter((cluster) => cluster.centerId === zoneId)
                              .map((cluster) => (
                                <option key={cluster.id} value={cluster.id}>
                                  {cluster.metadata.name}
                                </option>
                              ))}
                          </ResourceSelectField>
                        </Field>
                      </div>
                    );
                  })}
                </div>
                {sameZone && (!fromClusterId || !toClusterId) && (
                  <p className="text-sm text-muted-foreground">{t("interconnect.withinZone")}</p>
                )}
                <Field label={t("interconnect.configuredBandwidth")}>
                  <Input
                    name="configuredBandwidthMbps"
                    type="number"
                    min={0}
                    step="any"
                    defaultValue={defaults?.configuredBandwidthMbps ?? ""}
                  />
                </Field>
                <div className="kq-field-grid sm:grid-cols-2">
                  {(
                    [
                      ["bandwidthMbps", t("interconnect.bandwidthMbps")],
                      ["throughputMbps", t("interconnect.throughputMbps")],
                      ["latencyMs", t("interconnect.latencyMs")],
                      ["packetLossPercent", t("interconnect.packetLossPercent")],
                    ] as const
                  ).map(([name, label]) => (
                    <Field key={name} label={label}>
                      <Input
                        name={name}
                        type="number"
                        step="any"
                        min={0}
                        max={name === "packetLossPercent" ? 100 : undefined}
                        defaultValue={defaults?.[name] ?? ""}
                        placeholder={t("interconnect.notMeasuredBlank")}
                      />
                    </Field>
                  ))}
                </div>
                <div className="kq-field-grid sm:grid-cols-2">
                  <Field
                    label={t("interconnect.localObservationTime")}
                    error={fieldErrors.observedAt}
                  >
                    <Input
                      name="observedAt"
                      type="datetime-local"
                      defaultValue={
                        defaults?.observedAt
                          ? new Date(
                              Date.parse(defaults.observedAt) -
                                new Date().getTimezoneOffset() * 60_000,
                            )
                              .toISOString()
                              .slice(0, 16)
                          : ""
                      }
                    />
                  </Field>
                  <Field label={t("interconnect.observationSource")} error={fieldErrors.source}>
                    <Input
                      name="source"
                      maxLength={240}
                      defaultValue={defaults?.source ?? ""}
                      placeholder={t("interconnect.sourceHint")}
                    />
                  </Field>
                </div>
              </>
            )}
          </DialogBody>
          <DialogFooter>
            {error && (
              <p
                role="alert"
                className="w-full text-sm text-status-failed [overflow-wrap:anywhere]"
              >
                {error}
              </p>
            )}
            {target.id && (
              <Button
                type="button"
                variant="destructive"
                disabled={busy}
                onClick={async () => {
                  if (!confirmDelete) {
                    setConfirmDelete(true);
                    return;
                  }
                  setBusy(true);
                  setError("");
                  try {
                    await onDelete();
                    onClose();
                  } catch (e) {
                    setError(
                      e && typeof e === "object" && "status" in e && e.status === 409
                        ? describeConnections()
                        : toUserFacingError(e, t("interconnect.deleteFailed")),
                    );
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {confirmDelete ? t("interconnect.deleteConfirm") : t("interconnect.delete")}
              </Button>
            )}
            <Button
              type="button"
              className="ml-auto"
              variant="outline"
              disabled={busy}
              onClick={requestClose}
            >
              {t("interconnect.cancel")}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? t("interconnect.saving") : t("interconnect.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
