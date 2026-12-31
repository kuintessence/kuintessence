import {
  type FederationAgreementApproval,
  FederationAgreementApprovalSchema,
  type FederationInputSelection,
  type FederationMode,
  type FederationSubmission,
  FederationSubmissionSchema,
} from "@kuintessence/shared/federation";
import { FederationMaterialOptionSchema } from "@kuintessence/shared/federation/outbound-views";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { type ApiOrganizationScope, api } from "../../lib/api-client";
import { PathPickerField } from "../files/PathPickerSheet";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { RefreshButton } from "../ui/refresh-button";
import { useFederationDraft } from "./FederationDraftGuard";

export function FederationTaskCreate({
  scope,
  localSiteId,
  supportedModes,
  disabled,
  onReview,
  onCancel,
}: {
  scope: ApiOrganizationScope;
  localSiteId: string;
  supportedModes: readonly FederationMode[];
  disabled: boolean;
  onReview: (request: FederationSubmission) => void;
  onCancel: () => void;
}) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const [agreementPage, setAgreementPage] = useState(0);
  const [materialPage, setMaterialPage] = useState(0);
  const [selected, setSelected] = useState<FederationAgreementApproval | null>(null);
  const [template, setTemplate] = useState(0);
  const [inputs, setInputs] = useState("");
  const [environment, setEnvironment] = useState("");
  const [resources, setResources] = useState({ cpus: 1, memoryMb: 128, gpus: 0, wallTimeSec: 60 });
  const [amount, setAmount] = useState("0");
  const [groups, setGroups] = useState<(FederationInputSelection[number] & { key: string })[]>([]);
  const [error, setError] = useState(false);
  const key = ["federation", "task-options", scope.organizationId, scope.authRevision];
  const agreements = useQuery({
    queryKey: [...key, "agreements", agreementPage],
    queryFn: async () => {
      const rows = z
        .array(FederationAgreementApprovalSchema)
        .parse(
          (
            await api.get<{ data: unknown }>(
              `/federation/agreements?limit=20&offset=${agreementPage * 20}`,
              scope,
            )
          ).data,
        );
      if (
        rows.some(
          (row) => row.localOrgId !== scope.organizationId || row.localSiteId !== localSiteId,
        )
      )
        throw new Error("Agreement scope mismatch");
      return rows;
    },
  });
  const materials = useQuery({
    queryKey: [...key, "materials", materialPage],
    queryFn: async () => {
      const value = z
        .object({ data: z.array(FederationMaterialOptionSchema), hasMore: z.boolean() })
        .parse(
          (
            await api.get<{ data: unknown }>(
              `/federation/assets/materials?limit=20&offset=${materialPage * 20}`,
              scope,
            )
          ).data,
        );
      if (value.data.some((row) => row.localOrgId !== scope.organizationId))
        throw new Error("Material scope mismatch");
      return value;
    },
  });
  const available =
    agreements.data?.filter(
      (row) =>
        supportedModes.includes(row.terms.mode) &&
        row.state === "active" &&
        row.counterpartyApprovalJws &&
        row.terms.sourceSiteId === localSiteId &&
        Date.parse(row.terms.validFrom) <= Date.now() &&
        Date.parse(row.terms.validUntil) > Date.now(),
    ) ?? [];
  const options = materials.data?.data.filter((row) => row.originSiteId === localSiteId) ?? [];
  const terms = selected?.terms;
  function agreementLabel(agreement: FederationAgreementApproval) {
    const source = agreement.sourceName || agreement.terms.sourceSiteId.slice(0, 8);
    const target = agreement.targetName || agreement.terms.targetSiteId.slice(0, 8);
    const created = new Date(agreement.createdAt).toLocaleString(i18n.language);
    return `${source} → ${target} · ${created} · ${agreement.revisionId.slice(0, 8)}`;
  }
  const busy = disabled || agreements.isFetching || materials.isFetching;
  const selectClass =
    "h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm";
  useFederationDraft(!!selected);
  return (
    <form
      className="max-w-3xl space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        setError(false);
        if (busy || agreements.isError || materials.isError || !terms) return;
        const now = Date.now();
        const request = FederationSubmissionSchema.safeParse({
          protocolVersion: 1,
          kind: "delegation",
          operationId: crypto.randomUUID(),
          taskId: crypto.randomUUID(),
          attempt: 1,
          senderSiteId: localSiteId,
          recipientSiteId: terms.targetSiteId,
          agreementRevisionId: terms.agreementRevisionId,
          mode: terms.mode,
          budgetDomainId: terms.budgetDomainId,
          epoch: terms.epoch,
          issuedAt: new Date(now).toISOString(),
          expiresAt: new Date(Math.min(now + 900000, Date.parse(terms.validUntil))).toISOString(),
          executionExpiresAt: new Date(
            Math.min(now + (resources.wallTimeSec + 3600) * 1000, Date.parse(terms.validUntil)),
          ).toISOString(),
          template: terms.templates[template],
          inputManifestDigest: inputs,
          ...(groups.length
            ? {
                localInputFiles: groups.map(({ descriptor, type, files }) => ({
                  descriptor,
                  type,
                  files,
                })),
              }
            : {}),
          environmentLockDigest: environment,
          resources,
          maxAmount: amount,
          unit: terms.unit,
        });
        if (
          !request.success ||
          groups.some(
            (group) =>
              !group.files.length ||
              new Set(group.files.map((f) => f.path)).size !== group.files.length,
          ) ||
          new Set(groups.map((g) => g.descriptor)).size !== groups.length ||
          groups.reduce((total, g) => total + g.files.length, 0) >
            (terms.inputPolicy?.maxFiles ?? 0) ||
          BigInt(request.data.maxAmount) > BigInt(terms.maxTaskAmount) ||
          Object.entries(resources).some(
            ([field, value]) => value > terms.resourceLimit[field as keyof typeof resources],
          )
        ) {
          setError(true);
          return;
        }
        onReview(request.data);
      }}
    >
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-semibold">{t("federation.tasks.new")}</h3>
        <Button type="button" variant="ghost" disabled={disabled} onClick={onCancel}>
          {t("federation.cancel")}
        </Button>
      </div>
      {agreements.isError || materials.isError ? (
        <div role="alert" className="space-y-2 text-sm">
          <p>{t("federation.tasks.optionsFailed")}</p>
          <RefreshButton
            type="button"
            variant="outline"
            onClick={() => {
              void agreements.refetch();
              void materials.refetch();
            }}
            label={t("federation.refresh")}
          ></RefreshButton>
        </div>
      ) : null}
      <fieldset disabled={busy} className="space-y-5">
        <label className="kq-form-field" htmlFor={`${id}-agreement`}>
          <span>{t("federation.tasks.agreement")}</span>
          <select
            id={`${id}-agreement`}
            className={selectClass}
            required
            value={selected?.revisionId ?? ""}
            onChange={(event) => {
              const row = available.find((value) => value.revisionId === event.target.value);
              if (!row) return;
              setSelected(row);
              setTemplate(0);
              setGroups([]);
              setAmount("0");
              setResources({
                cpus: 1,
                memoryMb: Math.min(128, row.terms.resourceLimit.memoryMb),
                gpus: 0,
                wallTimeSec: Math.min(60, row.terms.resourceLimit.wallTimeSec),
              });
            }}
          >
            <option value="" disabled>
              {t("federation.tasks.chooseAgreement")}
            </option>
            {selected && !available.some((row) => row.revisionId === selected.revisionId) ? (
              <option value={selected.revisionId}>{agreementLabel(selected)}</option>
            ) : null}
            {available.map((row) => (
              <option key={row.revisionId} value={row.revisionId}>
                {agreementLabel(row)}
              </option>
            ))}
          </select>
        </label>
        {agreements.isSuccess && !agreements.isFetching && !available.length && !selected && (
          <p role="status" className="text-sm text-muted-foreground">
            {t("federation.tasks.noActiveAgreement")}
          </p>
        )}
        {agreementPage > 0 || agreements.data?.length === 20 ? (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="ghost"
              disabled={agreementPage === 0 || busy}
              onClick={() => setAgreementPage((v) => v - 1)}
            >
              {t("federation.previous")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={busy || agreements.isError || agreements.data?.length !== 20}
              onClick={() => setAgreementPage((v) => v + 1)}
            >
              {t("federation.next")}
            </Button>
          </div>
        ) : null}
        {terms ? (
          <>
            <label className="kq-form-field" htmlFor={`${id}-template`}>
              <span>{t("federation.tasks.template")}</span>
              <select
                id={`${id}-template`}
                className={selectClass}
                value={template}
                onChange={(event) => setTemplate(Number(event.target.value))}
              >
                {terms.templates.map((ref, index) => (
                  <option key={`${ref.kind}:${ref.id}:${ref.revision}`} value={index}>
                    {t(`federation.tasks.kinds.${ref.kind}`)}, {ref.id}, {ref.revision}
                  </option>
                ))}
              </select>
            </label>
            <div className="grid min-w-0 gap-4 sm:grid-cols-2">
              {(["inputs", "environment-lock"] as const).map((kind) => {
                const value = kind === "inputs" ? inputs : environment;
                const list = options.filter((row) => row.kind === kind);
                return (
                  <label key={kind} className="kq-form-field min-w-0" htmlFor={`${id}-${kind}`}>
                    <span>
                      {t(
                        kind === "inputs"
                          ? "federation.tasks.inputs"
                          : "federation.tasks.environment",
                      )}
                    </span>
                    <select
                      id={`${id}-${kind}`}
                      className={selectClass}
                      value={value}
                      required
                      onChange={(event) =>
                        (kind === "inputs" ? setInputs : setEnvironment)(event.target.value)
                      }
                    >
                      <option value="" disabled>
                        {t("federation.tasks.chooseSnapshot")}
                      </option>
                      {value && !list.some((row) => row.digest === value) ? (
                        <option value={value}>{value.slice(7, 19)}</option>
                      ) : null}
                      {list.map((row) => (
                        <option key={row.digest} value={row.digest}>
                          {new Date(row.createdAt).toLocaleString(i18n.language)},{" "}
                          {row.digest.slice(7, 19)}
                        </option>
                      ))}
                    </select>
                  </label>
                );
              })}
            </div>
            {terms.inputPolicy && (
              <div className="space-y-3">
                {groups.map((group) => {
                  const update = (patch: Partial<FederationInputSelection[number]>) =>
                    setGroups((rows) =>
                      rows.map((row) => (row.key === group.key ? { ...row, ...patch } : row)),
                    );
                  return (
                    <fieldset key={group.key} className="space-y-2 rounded-md border p-3">
                      <label className="kq-form-field">
                        {t("federation.tasks.inputDescriptor")}
                        <Input
                          required
                          value={group.descriptor}
                          onChange={(e) => update({ descriptor: e.target.value })}
                        />
                      </label>
                      <select
                        className={selectClass}
                        aria-label={t("federation.tasks.inputType")}
                        value={group.type}
                        onChange={(e) =>
                          update({
                            type: e.target.value === "FileBatch" ? "FileBatch" : "File",
                            files: [],
                          })
                        }
                      >
                        <option value="File">File</option>
                        <option value="FileBatch">FileBatch</option>
                      </select>
                      <ul className="space-y-1">
                        {group.files.map((file) => (
                          <li className="flex items-center gap-2" key={file.fileId}>
                            <Input
                              aria-label={t("federation.tasks.inputPath")}
                              value={file.path}
                              required
                              onChange={(e) =>
                                update({
                                  files: group.files.map((f) =>
                                    f.fileId === file.fileId ? { ...f, path: e.target.value } : f,
                                  ),
                                })
                              }
                            />
                            <Button
                              type="button"
                              variant="ghost"
                              onClick={() =>
                                update({
                                  files: group.files.filter((f) => f.fileId !== file.fileId),
                                })
                              }
                            >
                              {t("federation.tasks.removeInput")}
                            </Button>
                          </li>
                        ))}
                      </ul>
                      <PathPickerField
                        value=""
                        testId={`task-input-${group.key}`}
                        mode="file"
                        locations={["cloud"]}
                        title={t("federation.tasks.selectFile")}
                        description={t("federation.tasks.selectFileHelp")}
                        onSelect={(file) => {
                          if (!file.id || file.location !== "cloud") return;
                          const selected = {
                            fileId: file.id,
                            path: file.name ?? file.path.split("/").pop() ?? "",
                          };
                          if (group.type === "File") update({ files: [selected] });
                          else if (!group.files.some((f) => f.fileId === file.id))
                            update({ files: [...group.files, selected] });
                        }}
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() =>
                          setGroups((rows) => rows.filter((row) => row.key !== group.key))
                        }
                      >
                        {t("federation.tasks.removeGroup")}
                      </Button>
                    </fieldset>
                  );
                })}
                <Button
                  type="button"
                  variant="outline"
                  disabled={groups.length >= terms.inputPolicy.maxFiles}
                  onClick={() =>
                    setGroups((rows) => [
                      ...rows,
                      { key: crypto.randomUUID(), descriptor: "", type: "File", files: [] },
                    ])
                  }
                >
                  {t("federation.tasks.addInput")}
                </Button>
              </div>
            )}
            {materialPage > 0 || materials.data?.hasMore ? (
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  disabled={materialPage === 0 || busy}
                  onClick={() => setMaterialPage((v) => v - 1)}
                >
                  {t("federation.previous")}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={busy || materials.isError || !materials.data?.hasMore}
                  onClick={() => setMaterialPage((v) => v + 1)}
                >
                  {t("federation.next")}
                </Button>
              </div>
            ) : null}
            <div className="grid gap-4 sm:grid-cols-2">
              {(["cpus", "memoryMb", "gpus", "wallTimeSec"] as const).map((field) => (
                <label key={field} className="kq-form-field" htmlFor={`${id}-${field}`}>
                  <span>{t(`federation.tasks.${field}`)}</span>
                  <Input
                    id={`${id}-${field}`}
                    type="number"
                    min={field === "gpus" ? 0 : 1}
                    max={terms.resourceLimit[field]}
                    step={1}
                    required
                    value={Number.isFinite(resources[field]) ? resources[field] : ""}
                    onChange={(event) =>
                      setResources((value) => ({ ...value, [field]: event.target.valueAsNumber }))
                    }
                  />
                </label>
              ))}
            </div>
            <label className="kq-form-field" htmlFor={`${id}-amount`}>
              <span>
                {t("federation.tasks.maxAmount")} ({terms.unit})
              </span>
              <Input
                id={`${id}-amount`}
                inputMode="numeric"
                pattern="(0|[1-9][0-9]{0,37})"
                required
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
              />
            </label>
          </>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-status-failed">
            {t("federation.tasks.invalid")}
          </p>
        ) : null}
        <Button
          disabled={
            busy || agreements.isError || materials.isError || !selected || !inputs || !environment
          }
        >
          {t("federation.tasks.review")}
        </Button>
      </fieldset>
    </form>
  );
}
