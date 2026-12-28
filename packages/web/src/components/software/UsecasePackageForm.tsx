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
import { Button } from "../ui/button";
import { FormField } from "../ui/form-field";
import { Input } from "../ui/input";
import { CatalogPackagePickerField, SpackCatalogPickerDialog } from "./SpackCatalogPicker";
import { SpackSpecPickerField } from "./SpackSpecPicker";
import { optionalText } from "./software-fields";
import { catalogPackageKey } from "./spack-catalog";
import { emptySpackSpec, makeUsecaseSpec } from "./spack-spec";

export function UsecasePackageForm({
  catalog,
  catalogError = null,
  catalogSearch,
  catalogSource,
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
  const [inputDescriptor, setInputDescriptor] = useState("script");
  const [argumentFormat, setArgumentFormat] = useState("{}");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [selectedPackage, setSelectedPackage] = useState<SpackCatalogPackage | null>(null);
  const [spec, setSpec] = useState(emptySpackSpec);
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
        if (catalogUnavailable || !selectedPackage || isPending || requiresActiveOrganization)
          return;
        setAttempted(true);
        const missingField = Object.entries({ name, version, commandFile }).find(
          ([, value]) => !value.trim(),
        );
        if (missingField) {
          document.getElementById(`${id}-${missingField[0]}`)?.focus();
          return;
        }
        onSubmit({
          name: name.trim(),
          version: version.trim(),
          description: optionalText(description),
          spec: makeUsecaseSpec(
            commandFile.trim(),
            inputDescriptor.trim(),
            argumentFormat,
            selectedPackage,
            spec,
          ),
        });
      }}
    >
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
      {requiresActiveOrganization ? (
        <div className="text-xs text-status-failed">
          {t("software.manage.activeOrganizationRequired")}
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
      <FormField id={`${id}-description`} label={t("software.manage.description")}>
        {(field) => (
          <Input {...field} value={description} onChange={(e) => setDescription(e.target.value)} />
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
      <div className="kq-field-grid md:grid-cols-2">
        <FormField id={`${id}-inputDescriptor`} label={t("software.manage.inputDescriptor")}>
          {(field) => (
            <Input
              {...field}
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
      <div className="flex justify-end border-t border-border pt-4">
        <Button
          type="submit"
          className="w-full sm:w-auto"
          disabled={
            catalogUnavailable || !selectedPackage || isPending || requiresActiveOrganization
          }
        >
          <PackagePlus />
          {t("software.manage.create")}
        </Button>
      </div>
    </form>
  );
}
