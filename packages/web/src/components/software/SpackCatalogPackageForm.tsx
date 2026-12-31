import { PackagePlus } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  parseSpackPackageFile,
  type SpackCatalogPackageCreate,
  type SpackPackageMetadata,
} from "../../lib/software-client";
import { toUserFacingError } from "../../lib/user-facing-error";
import { ProviderOrganizationSelector } from "../cp/ProviderOrganizationSelector";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { FormField } from "../ui/form-field";
import { Input } from "../ui/input";
import { NativeSelect } from "../ui/native-select";
import { UnsavedChangesDialog } from "../ui/unsaved-changes-dialog";
import { SpackSourceEditor } from "./SpackSourceEditor";
import { optionalText, parseTagInput, sourceLabel } from "./software-fields";

export function SpackCatalogPackageForm({
  published,
  isPending = false,
  vendorOnly = false,
  organizationId,
  onOrganizationChange,
  onSubmit,
}: {
  published: { readonly current: boolean };
  isPending?: boolean;
  vendorOnly?: boolean;
  organizationId: string | null;
  onOrganizationChange: (organizationId: string | null) => void;
  onSubmit: (payload: SpackCatalogPackageCreate) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [name, setName] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [source, setSource] = useState<SpackCatalogPackageCreate["source"]>(
    vendorOnly ? "vendor" : "official",
  );
  const missingOrganization = source === "vendor" && !organizationId;
  const [description, setDescription] = useState("");
  const [tags, setTags] = useState("");
  const [packageFile, setPackageFile] = useState("");
  const [metadata, setMetadata] = useState<SpackPackageMetadata | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const currentParse = useRef<{
    nameEdited: boolean;
    descriptionEdited: boolean;
    tagsEdited: boolean;
  } | null>(null);
  useLayoutEffect(
    () => () => {
      currentParse.current = null;
    },
    [],
  );
  const parsePackage = async () => {
    const request = { nameEdited: false, descriptionEdited: false, tagsEdited: false };
    currentParse.current = request;
    setParseError(null);
    try {
      const parsed = await parseSpackPackageFile(packageFile);
      if (currentParse.current !== request) return;
      if (
        !parsed.name &&
        !parsed.versions.length &&
        !parsed.variants.length &&
        !parsed.provides.length &&
        !parsed.licenses.length &&
        !parsed.homepage
      ) {
        setMetadata(null);
        setParseError(t("software.manage.noPackageMetadata"));
        return;
      }
      setMetadata(parsed);
      if (parsed.name && !request.nameEdited) setName(parsed.name);
      if (parsed.homepage && !request.descriptionEdited && !description.trim()) {
        setDescription(parsed.homepage);
      }
      const metadataTags = [
        ...parsed.provides.map((item) => `provides:${item}`),
        ...parsed.licenses.map((item) => `license:${item}`),
      ];
      if (metadataTags.length > 0 && !request.tagsEdited) {
        const merged = new Set([...parseTagInput(tags), ...metadataTags]);
        setTags([...merged].join(","));
      }
    } catch (err) {
      if (currentParse.current === request) {
        setParseError(toUserFacingError(err, t("software.unreachable")));
      }
    }
  };
  return (
    <form
      noValidate
      className="kq-field-grid grid-cols-1"
      data-testid="software-spack-catalog-create-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (isPending || missingOrganization) return;
        setAttempted(true);
        if (!name.trim()) {
          document.getElementById(`${id}-name`)?.focus();
          return;
        }
        onSubmit({
          name: name.trim(),
          source,
          description: optionalText(description),
          tags: parseTagInput(tags),
          packageFile: packageFile.trim() ? packageFile : undefined,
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
                tags ||
                packageFile ||
                source !== (vendorOnly ? "vendor" : "official"),
            ))
        }
      />
      <div className="kq-field-grid md:grid-cols-[minmax(0,1fr)_10rem]">
        <FormField
          id={`${id}-name`}
          error={attempted && !name.trim() && t("software.manage.requiredField")}
          label={t("software.manage.catalogPackageName")}
        >
          {(field) => (
            <Input
              {...field}
              required
              value={name}
              onChange={(e) => {
                if (currentParse.current) currentParse.current.nameEdited = true;
                setName(e.target.value);
              }}
            />
          )}
        </FormField>
        <FormField id={`${id}-source`} label={t("software.manage.catalogPackageSource")}>
          {(field) => (
            <NativeSelect
              {...field}
              value={source}
              disabled={vendorOnly || isPending}
              onChange={(e) => setSource(e.target.value as SpackCatalogPackageCreate["source"])}
            >
              {!vendorOnly && <option value="official">{sourceLabel(t, "official")}</option>}
              <option value="vendor">{sourceLabel(t, "vendor")}</option>
            </NativeSelect>
          )}
        </FormField>
      </div>
      {source === "vendor" && (
        <div className="max-w-md">
          <ProviderOrganizationSelector
            publication={{ organizationId, onChange: onOrganizationChange }}
            disabled={isPending}
          />
        </div>
      )}
      <FormField id={`${id}-description`} label={t("software.manage.catalogPackageDescription")}>
        {(field) => (
          <Input
            {...field}
            value={description}
            onChange={(e) => {
              if (currentParse.current) currentParse.current.descriptionEdited = true;
              setDescription(e.target.value);
            }}
          />
        )}
      </FormField>
      <div className="grid min-w-0 gap-2">
        <SpackSourceEditor
          value={packageFile}
          onChange={(value) => {
            currentParse.current = null;
            setPackageFile(value);
            setMetadata(null);
            setParseError(null);
          }}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={parsePackage}
            disabled={!packageFile.trim()}
            data-testid="software-spack-parse-package-file"
          >
            {t("software.manage.parsePackageFile")}
          </Button>
          {parseError ? (
            <span role="alert" className="text-xs text-status-failed [overflow-wrap:anywhere]">
              {parseError}
            </span>
          ) : null}
        </div>
        {metadata ? <SpackPackageMetadataSummary metadata={metadata} /> : null}
      </div>
      <FormField id={`${id}-tags`} label={t("software.manage.catalogPackageTags")}>
        {(field) => (
          <Input
            {...field}
            value={tags}
            onChange={(e) => {
              if (currentParse.current) currentParse.current.tagsEdited = true;
              setTags(e.target.value);
            }}
          />
        )}
      </FormField>
      <div className="space-y-1 text-sm text-muted-foreground" role="status">
        <p>
          {t(
            source === "official"
              ? "software.manage.catalogOfficialScope"
              : "software.manage.catalogVendorScope",
          )}
        </p>
        {!packageFile.trim() && <p>{t("software.manage.catalogMetadataHint")}</p>}
      </div>
      <div className="flex justify-end border-t border-border pt-4">
        <Button
          type="submit"
          className="w-full sm:w-auto"
          disabled={isPending || missingOrganization}
        >
          <PackagePlus />
          {t("software.manage.createCatalogPackage")}
        </Button>
      </div>
    </form>
  );
}

function SpackPackageMetadataSummary({ metadata }: { metadata: SpackPackageMetadata }) {
  const { t } = useTranslation();
  return (
    <div
      className="grid min-w-0 gap-2 text-xs [overflow-wrap:anywhere]"
      data-testid="software-spack-package-metadata"
    >
      <div className="font-medium text-foreground">{t("software.manage.packageMetadata")}</div>
      <div className="flex flex-wrap gap-1">
        <Badge variant="outline">{metadata.name ?? "package.py"}</Badge>
        <Badge variant="outline">
          {t("software.manage.versionCount", { count: metadata.versions.length })}
        </Badge>
        <Badge variant="outline">
          {t("software.manage.variantCount", { count: metadata.variants.length })}
        </Badge>
        {metadata.licenses.map((license) => (
          <Badge key={license} variant="outline">
            license:{license}
          </Badge>
        ))}
      </div>
      {metadata.variants.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {metadata.variants.slice(0, 12).map((variant) => (
            <Badge key={variant.name} variant="outline">
              {variant.name}
              {variant.values.length > 0 ? `=${variant.values.join("|")}` : ""}
            </Badge>
          ))}
        </div>
      ) : null}
    </div>
  );
}
