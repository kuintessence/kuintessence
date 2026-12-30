import { CircleAlert, PackagePlus } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  SpackCatalog,
  SpackCatalogPackage,
  SpackCatalogSourceFilter,
  UsecasePackageCreate,
} from "../../lib/software-client";
import { toUserFacingError } from "../../lib/user-facing-error";
import { isScriptDescriptor } from "../jobs/job-usecase-inputs";
import { Button } from "../ui/button";
import { FormField } from "../ui/form-field";
import { Input } from "../ui/input";
import { NativeSelect } from "../ui/native-select";
import { UnsavedChangesDialog } from "../ui/unsaved-changes-dialog";
import { CatalogPackagePickerField, SpackCatalogPickerDialog } from "./SpackCatalogPicker";
import { SpackSpecPickerField } from "./SpackSpecPicker";
import { optionalText } from "./software-fields";
import { catalogPackageKey } from "./spack-catalog";
import {
  emptySpackSpec,
  makeGovernedUsecaseSpec,
  makeUsecaseSpec,
  publishedSpackAsset,
} from "./spack-spec";

export function UsecasePackageForm({
  catalog,
  catalogError = null,
  catalogSearch,
  catalogSource,
  published,
  isPending = false,
  requiresActiveOrganization = false,
  onSubmit,
  setCatalogPage,
  setCatalogSearch,
  setCatalogSource,
}: {
  catalog: SpackCatalog | null;
  catalogError?: Error | null;
  catalogSearch: string;
  catalogSource: SpackCatalogSourceFilter;
  published: { readonly current: boolean };
  isPending?: boolean;
  requiresActiveOrganization?: boolean;
  onSubmit: (payload: UsecasePackageCreate) => void;
  setCatalogPage: (value: number) => void;
  setCatalogSearch: (value: string) => void;
  setCatalogSource: (value: SpackCatalogSourceFilter) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [name, setName] = useState("");
  const [attempted, setAttempted] = useState(false);
  const requiredMessage = t("software.manage.requiredField");
  const [version, setVersion] = useState("0.1.0");
  const [description, setDescription] = useState("");
  const [commandFile, setCommandFile] = useState("");
  const [dataset, setDataset] = useState(false);
  const [domain, setDomain] = useState("");
  const [datasetName, setDatasetName] = useState("dataset");
  const [inputDescriptor, setInputDescriptor] = useState("input");
  const [argumentFormat, setArgumentFormat] = useState("{}");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [selectedPackage, setSelectedPackage] = useState<SpackCatalogPackage | null>(null);
  const [spec, setSpec] = useState(emptySpackSpec);
  const asset = publishedSpackAsset(selectedPackage);
  const needsAsset = dataset && !asset;
  const catalogUnavailable = Boolean(catalogError);
  useEffect(() => {
    if (!catalogUnavailable) return;
    setSelectedPackage(null);
    setPickerOpen(false);
    setSpec(emptySpackSpec);
  }, [catalogUnavailable]);
  return (
    <form
      noValidate
      className="kq-field-grid grid-cols-1"
      data-testid="software-usecase-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (
          catalogUnavailable ||
          !selectedPackage ||
          needsAsset ||
          isPending ||
          requiresActiveOrganization
        )
          return;
        setAttempted(true);
        const missingField = Object.entries({
          name,
          version,
          ...(dataset ? { description } : {}),
          commandFile,
          ...(dataset ? { datasetName, domain } : {}),
        }).find(([, value]) => !value.trim());
        if (missingField) {
          document.getElementById(`${id}-${missingField[0]}`)?.focus();
          return;
        }
        if (!dataset && isScriptDescriptor(inputDescriptor)) {
          document.getElementById(`${id}-inputDescriptor`)?.focus();
          return;
        }
        const binding =
          dataset || (asset && selectedPackage.licensePolicy?.identifiers.length)
            ? makeGovernedUsecaseSpec(selectedPackage, spec, {
                commandFile,
                description: description.trim() || name.trim(),
                domain: dataset ? domain : "HPC",
                slot: dataset
                  ? { type: "Dataset", descriptor: datasetName }
                  : { type: "String", descriptor: inputDescriptor, argumentFormat },
              })
            : makeUsecaseSpec(
                commandFile.trim(),
                inputDescriptor.trim(),
                argumentFormat,
                selectedPackage,
                spec,
              );
        if (!binding) return;
        onSubmit({
          name: name.trim(),
          version: version.trim(),
          description: optionalText(description),
          spec: binding,
        });
      }}
    >
      <UnsavedChangesDialog
        title={t("software.manage.unsavedPublication")}
        saving={isPending}
        changed={() =>
          !published.current &&
          (isPending ||
            Boolean(
              name ||
                description ||
                commandFile ||
                selectedPackage ||
                dataset ||
                domain ||
                datasetName !== "dataset" ||
                inputDescriptor !== "input" ||
                argumentFormat !== "{}" ||
                version !== "0.1.0",
            ))
        }
      />
      {catalogError ? (
        <div
          role="alert"
          className="flex min-w-0 items-start gap-2 text-sm text-status-failed"
          data-testid="software-usecase-catalog-error"
        >
          <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="min-w-0">
            <div className="font-medium">{t("common.error")}</div>
            <div className="break-words text-xs">
              {toUserFacingError(catalogError, t("software.unreachable"))}
            </div>
          </div>
        </div>
      ) : null}
      <div className="kq-field-grid md:grid-cols-[minmax(0,1fr)_10rem]">
        <FormField
          id={`${id}-name`}
          error={attempted && !name.trim() && requiredMessage}
          label={t("software.manage.usecaseName")}
        >
          {(field) => (
            <Input {...field} required value={name} onChange={(e) => setName(e.target.value)} />
          )}
        </FormField>
        <FormField
          id={`${id}-version`}
          error={attempted && !version.trim() && requiredMessage}
          label={t("software.manage.version")}
        >
          {(field) => (
            <Input
              {...field}
              required
              value={version}
              onChange={(e) => setVersion(e.target.value)}
            />
          )}
        </FormField>
      </div>
      <FormField
        id={`${id}-description`}
        error={dataset && attempted && !description.trim() && requiredMessage}
        label={t("software.manage.description")}
      >
        {(field) => (
          <Input
            {...field}
            required={dataset}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        )}
      </FormField>
      <FormField
        id={`${id}-commandFile`}
        error={attempted && !commandFile.trim() && requiredMessage}
        label={t("software.manage.commandFile")}
      >
        {(field) => (
          <Input
            {...field}
            required
            value={commandFile}
            onChange={(e) => setCommandFile(e.target.value)}
          />
        )}
      </FormField>
      <CatalogPackagePickerField
        disabled={catalogUnavailable}
        selected={selectedPackage}
        onOpen={() => {
          if (!catalogUnavailable) setPickerOpen(true);
        }}
      />
      {!catalogUnavailable && !selectedPackage && (
        <p className="text-xs text-muted-foreground">{t("software.manage.packageRequired")}</p>
      )}
      {selectedPackage &&
        (!asset || !selectedPackage.licensePolicy?.identifiers.length) &&
        !needsAsset && (
          <p role="status" className="text-xs text-muted-foreground">
            {t("software.manage.policyMissing")}
          </p>
        )}
      <SpackCatalogPickerDialog
        catalog={catalog}
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        onSelect={(nextPackage) => {
          if (
            !selectedPackage ||
            catalogPackageKey(selectedPackage) !== catalogPackageKey(nextPackage)
          ) {
            setSpec(emptySpackSpec);
          }
          setSelectedPackage(nextPackage);
        }}
        search={catalogSearch}
        selected={selectedPackage}
        setPage={setCatalogPage}
        setSearch={setCatalogSearch}
        setSource={setCatalogSource}
        source={catalogSource}
      />
      <SpackSpecPickerField selected={selectedPackage} config={spec} onApply={setSpec} />
      <FormField
        id={`${id}-inputType`}
        label={t("software.manage.inputType")}
        description={dataset ? t("software.manage.datasetHint") : undefined}
        error={needsAsset && t("software.manage.datasetPackageRequired")}
      >
        {(field) => (
          <NativeSelect
            {...field}
            value={dataset ? "Dataset" : "Text"}
            onChange={(e) => setDataset(e.target.value === "Dataset")}
          >
            <option value="Text">{t("jobs.usecase.textInputs")}</option>
            <option value="Dataset">{t("jobs.usecase.datasetInputs")}</option>
          </NativeSelect>
        )}
      </FormField>
      {dataset ? (
        <>
          {asset && (
            <p className="text-sm [overflow-wrap:anywhere]">
              {t("software.manage.boundSoftware")} · {asset.name} @ {asset.version}
            </p>
          )}
          <div className="kq-field-grid md:grid-cols-2">
            <FormField
              id={`${id}-datasetName`}
              label={t("software.manage.inputDescriptor")}
              error={attempted && !datasetName.trim() && requiredMessage}
            >
              {(field) => (
                <Input
                  {...field}
                  required
                  value={datasetName}
                  onChange={(e) => setDatasetName(e.target.value)}
                />
              )}
            </FormField>
            <FormField
              id={`${id}-domain`}
              label={t("software.manage.datasetDomain")}
              error={attempted && !domain.trim() && requiredMessage}
            >
              {(field) => (
                <Input
                  {...field}
                  required
                  value={domain}
                  onChange={(e) => setDomain(e.target.value)}
                />
              )}
            </FormField>
          </div>
        </>
      ) : (
        <div className="kq-field-grid md:grid-cols-2">
          <p id={`${id}-inputKind`} className="text-xs text-muted-foreground md:col-span-2">
            {t("software.manage.textSlotHint")}
          </p>
          <FormField
            id={`${id}-inputDescriptor`}
            label={t("software.manage.inputDescriptor")}
            error={isScriptDescriptor(inputDescriptor) && t("software.manage.reservedInput")}
          >
            {(field) => (
              <Input
                {...field}
                aria-describedby={`${id}-inputKind`}
                value={inputDescriptor}
                onChange={(e) => setInputDescriptor(e.target.value)}
              />
            )}
          </FormField>
          <FormField id={`${id}-argumentFormat`} label={t("software.manage.argumentFormat")}>
            {(field) => (
              <Input
                {...field}
                value={argumentFormat}
                onChange={(e) => setArgumentFormat(e.target.value)}
              />
            )}
          </FormField>
        </div>
      )}
      <div className="flex justify-end border-t border-border pt-4">
        <Button
          type="submit"
          className="w-full sm:w-auto"
          disabled={
            catalogUnavailable ||
            !selectedPackage ||
            needsAsset ||
            isPending ||
            requiresActiveOrganization
          }
        >
          <PackagePlus />
          {t("software.manage.create")}
        </Button>
      </div>
    </form>
  );
}
